import { UserRole } from '@foodwaste/shared';
import { ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../../app-config/feature-flags';
import { CONSENT_HISTORY_MAX } from '../../common/constants/document-limits.constant';
import { appError } from '../../common/errors';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import {
  CONSENT_SNOOZE_MS,
  PUSH_CONSENT_STATUSES,
  type ConsentReadable,
  favoriteBackConsentOf,
  masterPushOn,
  promptEligibleOf,
} from '../consent/favorite-back-consent';
import type { ConsentsResponseDto, UpdateFavoriteBackConsentDto } from '../dto/consent.dto';
import { announceTurnedOff, CONSENT_REVOKED_EVENT } from '../outcomes/outcome-events';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';
import { NotificationChannel } from '../types/notification.types';

import { NotificationPreferencesService } from './notification-preferences.service';

const OFFERS_PUSH = `channels.${NotificationChannel.OFFERS}.push`;
const FAVORITE_BACK_STATUS = 'consents.favoriteBack.status';

/**
 * The explicit consent to favourite-back pushes (Apple 4.5.4): what the app
 * reads before asking, and what each answer stores. A "yes" or "no" also sets
 * the offers category in the same write, so the Settings switch and the
 * category never disagree. Every decision is kept with the text version the
 * app showed (CONSENT_HISTORY_MAX, newest last). Only a customer is ever
 * sent these (the recipient check ends any other role's send
 * `user_ineligible`): no other role is invited, and its answer is refused.
 */
@Injectable()
export class NotificationConsentService {
  private readonly logger = new Logger(NotificationConsentService.name);

  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
    private readonly preferences: NotificationPreferencesService,
    private readonly config: ConfigService,
    private readonly eventBus: EventBusService,
  ) {}

  /**
   * A read only: a user with no document gets the defaults and none is
   * created. The app may ask a customer, with the feature on, who has not
   * answered and is not inside a "not now", and whose master push switch is on
   * (`masterPushOn`, the engine's rule): otherwise a "yes" would promise a push
   * that never comes. No document at all may be asked, as the first write
   * (`ensurePreferences`) creates it with push on; that write leaves a stored
   * document alone, so one without the switch is not asked.
   */
  async read(userId: string, role: string, now: Date = new Date()): Promise<ConsentsResponseDto> {
    const stored = await this.preferencesModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .select('consents channels globalPushEnabled')
      .lean<ConsentReadable>()
      .exec();
    const consent = favoriteBackConsentOf(stored);
    const view: ConsentsResponseDto = {
      favoriteBack: {
        status: consent.status,
        promptEligible:
          role === UserRole.CONSUMER &&
          isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK) &&
          (stored === null || masterPushOn(stored)) &&
          promptEligibleOf(consent, now),
      },
    };
    return view;
  }

  /**
   * "granted" / "revoked" replace the consent and set the offers category.
   * "not_now" only applies while nothing was answered, exactly as
   * `favoriteBackConsentOf` reads it: a stored "unknown", or anything that is
   * not a known status (none, null, malformed) while the old offers switch is
   * not off. It never undoes a "yes" or a "no", and a filtered-out "not now"
   * writes nothing, history included. A role other than customer is refused
   * (403) before anything is written.
   */
  async decideFavoriteBack(
    userId: string,
    role: string,
    dto: UpdateFavoriteBackConsentDto,
    now: Date = new Date(),
  ): Promise<ConsentsResponseDto> {
    if (role !== UserRole.CONSUMER) {
      throw new ForbiddenException(appError('NOTIFICATION_CONSENT_CONSUMERS_ONLY'));
    }
    await this.preferences.ensurePreferences(userId);
    const filter = { userId: new Types.ObjectId(userId) };
    const evidence = { source: dto.source, textVersion: dto.textVersion };
    const history = {
      consentHistory: {
        $each: [{ consent: 'favoriteBack', decision: dto.decision, ...evidence, at: now }],
        $slice: -CONSENT_HISTORY_MAX,
      },
    };
    if (dto.decision === 'not_now') {
      await this.preferencesModel.updateOne(
        {
          ...filter,
          $or: [
            { [FAVORITE_BACK_STATUS]: 'unknown' },
            {
              [FAVORITE_BACK_STATUS]: { $nin: [...PUSH_CONSENT_STATUSES] },
              [OFFERS_PUSH]: { $ne: false },
            },
          ],
        },
        {
          $set: {
            'consents.favoriteBack': {
              status: 'unknown',
              ...evidence,
              updatedAt: now,
              snoozedUntil: new Date(now.getTime() + CONSENT_SNOOZE_MS),
            },
          },
          $push: history,
        },
      );
    } else {
      // The document as it was, so a revoke is told apart from a repeat.
      const before = await this.preferencesModel
        .findOneAndUpdate(
          filter,
          {
            $set: {
              'consents.favoriteBack': { status: dto.decision, ...evidence, updatedAt: now },
              [OFFERS_PUSH]: dto.decision === 'granted',
            },
            $push: history,
          },
          { new: false, projection: { consents: 1, channels: 1 } },
        )
        .lean<ConsentReadable>()
        .exec();
      if (dto.decision === 'revoked' && favoriteBackConsentOf(before).status === 'granted') {
        await this.announceRevoked(userId, now);
      }
    }
    const view = await this.read(userId, role, now);
    return view;
  }

  private async announceRevoked(userId: string, at: Date): Promise<void> {
    await announceTurnedOff(this.eventBus, this.logger, CONSENT_REVOKED_EVENT, { userId, at });
  }
}
