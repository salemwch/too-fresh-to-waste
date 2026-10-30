import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../../app-config/feature-flags';
import { CONSENT_HISTORY_MAX } from '../../common/constants/document-limits.constant';
import {
  CONSENT_SNOOZE_MS,
  type ConsentReadable,
  favoriteBackConsentOf,
  promptEligibleOf,
} from '../consent/favorite-back-consent';
import type { ConsentsResponseDto, UpdateFavoriteBackConsentDto } from '../dto/consent.dto';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../schemas/notification-preference.schema';
import { NotificationChannel } from '../types/notification.types';

import { NotificationPreferencesService } from './notification-preferences.service';

const OFFERS_PUSH = `channels.${NotificationChannel.OFFERS}.push`;

/**
 * The explicit consent to favourite-back pushes (Apple 4.5.4): what the app
 * reads before asking, and what each answer stores. A "yes" or "no" also sets
 * the offers category in the same write, so the Settings switch and the
 * category never disagree. Every decision is kept with the text version the
 * app showed (CONSENT_HISTORY_MAX, newest last).
 */
@Injectable()
export class NotificationConsentService {
  constructor(
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
    private readonly preferences: NotificationPreferencesService,
    private readonly config: ConfigService,
  ) {}

  /** A read only: a user with no document gets the defaults and none is created. */
  async read(userId: string, now: Date = new Date()): Promise<ConsentsResponseDto> {
    const stored = await this.preferencesModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .select('consents channels')
      .lean<ConsentReadable>()
      .exec();
    const consent = favoriteBackConsentOf(stored);
    const view: ConsentsResponseDto = {
      favoriteBack: {
        status: consent.status,
        promptEligible:
          isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK) &&
          promptEligibleOf(consent, now),
      },
    };
    return view;
  }

  /**
   * "granted" / "revoked" replace the consent and set the offers category.
   * "not_now" only applies while nothing was answered (no consent, or one still
   * unknown, and the old offers switch not off): it never undoes a "yes" or a
   * "no", and a filtered-out "not now" writes nothing, history included.
   */
  async decideFavoriteBack(
    userId: string,
    dto: UpdateFavoriteBackConsentDto,
    now: Date = new Date(),
  ): Promise<ConsentsResponseDto> {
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
            { 'consents.favoriteBack.status': 'unknown' },
            { 'consents.favoriteBack': { $exists: false }, [OFFERS_PUSH]: { $ne: false } },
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
      await this.preferencesModel.updateOne(filter, {
        $set: {
          'consents.favoriteBack': { status: dto.decision, ...evidence, updatedAt: now },
          [OFFERS_PUSH]: dto.decision === 'granted',
        },
        $push: history,
      });
    }
    const view = await this.read(userId, now);
    return view;
  }
}
