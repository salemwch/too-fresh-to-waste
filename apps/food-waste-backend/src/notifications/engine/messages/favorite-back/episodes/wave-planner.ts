import { UserRole, UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../../../../../app-config/feature-flags';
import { SentryService } from '../../../../../common/services/sentry.service';
import {
  Favorite,
  FavoriteDocument,
  FavoriteType,
} from '../../../../../favorites/schemas/favorite.schema';
import { availableBags, isOrderableNow } from '../../../../../offers/utils/orderable.util';
import { User, UserDocument } from '../../../../../users/schemas/user.schema';
import {
  type ConsentReadable,
  favoriteBackConsentOf,
} from '../../../../consent/favorite-back-consent';
import {
  NotificationPreference,
  NotificationPreferenceDocument,
} from '../../../../schemas/notification-preference.schema';
import {
  NotificationSend,
  NotificationSendDocument,
} from '../../../../schemas/notification-send.schema';
import {
  ComebackEpisode,
  ComebackEpisodeDocument,
  type EpisodeDoc,
  type EpisodeStopReason,
} from '../../../../schemas/offer-comeback.schema';
import { NotificationEngine } from '../../../notification-engine.service';
import type { EngineSettings } from '../../../settings/engine-settings';
import { EngineSettingsService } from '../../../settings/engine-settings.service';
import { FavoriteBackFactsLoader } from '../favorite-back-facts.loader';
import { isShopActive, ownerIdsOf } from '../favorite-back.facts';
import { favoriteBackMessage } from '../favorite-back.message';
import { pickupEndsTooSoon } from '../favorite-back.offer-check';

import { type TickSettings, tickSettings } from './tick-settings';
import { orderCandidates, type WaveCandidate, waveSize } from './wave-order';

/** How long a claimed episode is this planner's. */
export const WAVE_LEASE_MS = 2 * 60_000;
/** Episodes one tick plans at most; the rest wait for the next tick, most overdue first. */
export const WAVE_EPISODES_PER_TICK = 20;

export interface RunDueResult {
  claimed: number;
  planned: number;
  stopped: number;
}

type Step = { kind: 'stopped' } | { kind: 'planned'; planned: number };

/** A person's favourite-back pushes that were sent: what "last told" reads (`send_user_sent`). */
export const lastToldMatch = (userIds: readonly Types.ObjectId[]): Record<string, unknown> => ({
  userId: { $in: [...userIds] },
  type: favoriteBackMessage.type,
  sentAt: { $exists: true },
});

const errorOf = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/**
 * Due episodes plan their next favourite-back wave (spec "Waves"). Each is
 * claimed under a lease, one at a time, at most WAVE_EPISODES_PER_TICK a
 * tick. The first stop rule that applies ends it; otherwise the wave tells
 * `ceil(bags x peoplePerBag)` of its candidates, fairly ordered, through
 * `NotificationEngine.plan`, which re-checks everything at dispatch: the
 * filters here only keep a wave's places for people who can receive it. The
 * send key, not the episode, stops a second push to a person the same day.
 * Every write after the claim is lease-checked, so a planner that lost the
 * episode writes nothing to it.
 */
@Injectable()
export class WavePlanner {
  private readonly logger = new Logger(WavePlanner.name);

  constructor(
    @InjectModel(ComebackEpisode.name)
    private readonly episodeModel: Model<ComebackEpisodeDocument>,
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(NotificationSend.name)
    private readonly sendModel: Model<NotificationSendDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    @InjectModel(NotificationPreference.name)
    private readonly preferencesModel: Model<NotificationPreferenceDocument>,
    private readonly facts: FavoriteBackFactsLoader,
    private readonly engine: NotificationEngine,
    private readonly engineSettings: EngineSettingsService,
    private readonly config: ConfigService,
    private readonly sentry: SentryService,
  ) {}

  /**
   * Throws when the settings cannot be read: nothing is claimed or planned
   * that tick (fail closed). A failure inside one episode is reported and
   * leaves it leased; the lease runs out and a later tick takes it again.
   * `settings` is the tick's one read (`tickSettings`); alone, a call reads its own.
   */
  async runDue(
    now: Date,
    read: TickSettings = tickSettings(this.engineSettings),
  ): Promise<RunDueResult> {
    const settings = await read();
    const featureOn = isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK);
    const result: RunDueResult = { claimed: 0, planned: 0, stopped: 0 };
    while (result.claimed < WAVE_EPISODES_PER_TICK) {
      const episode = await this.claim(now);
      if (episode === null) {
        break;
      }
      result.claimed += 1;
      try {
        const step = await this.runWave(episode, settings, featureOn, now);
        if (step.kind === 'stopped') {
          result.stopped += 1;
        } else {
          result.planned += step.planned;
        }
      } catch (error) {
        const id = episode._id.toHexString();
        this.logger.error(`Comeback episode ${id}: wave not planned: ${errorOf(error).message}`);
        this.sentry.captureException(errorOf(error), { favoriteBackWave: { episodeId: id } });
      }
    }
    return result;
  }

  /** The most overdue open episode no live lease holds, now leased to this call; null when none is due. */
  private async claim(now: Date): Promise<EpisodeDoc | null> {
    const episode = await this.episodeModel
      .findOneAndUpdate(
        {
          status: 'open',
          nextWaveAt: { $lte: now },
          $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lt: now } }],
        },
        { $set: { leaseUntil: new Date(now.getTime() + WAVE_LEASE_MS) } },
        { new: true, sort: { nextWaveAt: 1, _id: 1 } },
      )
      .lean<EpisodeDoc>()
      .exec();
    return episode;
  }

  /**
   * The first stop rule that applies, in the plan's order, or what the wave
   * needs: the bags left (re-read for every wave) and the offer's owners.
   * Shared with dispatch: `isOrderableNow`, `pickupEndsTooSoon`,
   * `isShopActive`, `ownerIdsOf`.
   */
  private async check(
    episode: EpisodeDoc,
    settings: EngineSettings,
    featureOn: boolean,
    now: Date,
  ): Promise<{ stop: EpisodeStopReason } | { bags: number; ownerIds: string[] }> {
    if (!featureOn) {
      return { stop: 'flag_off' };
    }
    if (!settings.types.favorite_back.enabled) {
      return { stop: 'type_disabled' };
    }
    const { offer, establishment } = await this.facts.source(episode.offerId.toHexString());
    if (offer === null || offer['isDeleted'] === true || !isOrderableNow(offer, now)) {
      return { stop: 'not_orderable' };
    }
    // isOrderableNow read a valid end; a lean read gives it as a Date.
    const until = offer['availableUntil'];
    if (until instanceof Date && pickupEndsTooSoon(until, now, settings)) {
      return { stop: 'pickup_ending' };
    }
    if (!isShopActive(establishment)) {
      return { stop: 'shop_inactive' };
    }
    if (episode.wave >= settings.maxWaves) {
      return { stop: 'max_waves' };
    }
    return { bags: availableBags(offer), ownerIds: ownerIdsOf(offer, establishment) };
  }

  private async runWave(
    episode: EpisodeDoc,
    settings: EngineSettings,
    featureOn: boolean,
    now: Date,
  ): Promise<Step> {
    const check = await this.check(episode, settings, featureOn, now);
    if ('stop' in check) {
      await this.stop(episode, check.stop, now);
      return { kind: 'stopped' };
    }
    const wave = episode.wave + 1;
    const { candidates, plannedThisWave } = await this.candidates(episode, wave, check.ownerIds);
    if (candidates.length === 0) {
      await this.stop(episode, 'nobody_left', now);
      return { kind: 'stopped' };
    }
    // A wave a crashed planner began keeps the places it already planned.
    const size = waveSize(check.bags, settings.peoplePerBag) - plannedThisWave;
    const lastTold = await this.lastToldAt(candidates.map(c => new Types.ObjectId(c.userId)));
    let planned = 0;
    for (const candidate of orderCandidates(candidates, lastTold)) {
      if (planned >= size) {
        break;
      }
      const result = await this.engine.plan(
        {
          userId: candidate.userId,
          offerId: episode.offerId.toHexString(),
          dueAt: now,
          episodeId: episode._id.toHexString(),
          wave,
        },
        now,
      );
      // A refused key (told today already) does not take a place: the next one does.
      if (result.planned) {
        planned += 1;
      }
    }
    await this.episodeModel
      .updateOne(
        { _id: episode._id, status: 'open', leaseUntil: episode.leaseUntil },
        {
          $set: {
            wave,
            nextWaveAt: new Date(now.getTime() + settings.waveIntervalMinutes * 60_000),
          },
          $unset: { leaseUntil: '' },
        },
      )
      .exec();
    return { kind: 'planned', planned };
  }

  /** Ends the episode, if this call still holds it. */
  private async stop(episode: EpisodeDoc, stopReason: EpisodeStopReason, now: Date): Promise<void> {
    await this.episodeModel
      .updateOne(
        { _id: episode._id, status: 'open', leaseUntil: episode.leaseUntil },
        { $set: { status: 'done', stopReason, doneAt: now }, $unset: { leaseUntil: '' } },
      )
      .exec();
  }

  /**
   * The people this wave may tell: active offer favourites of the offer with
   * its pushes on (`idx_favorites_itemId_isActive`), minus anyone this
   * episode already planned, the shop's owners, anyone who is not an ACTIVE
   * consumer and anyone whose favourite-back consent is not granted. One
   * `$in` read per rule, never one per person. `plannedThisWave` counts the
   * rows a crashed run of this same wave left.
   */
  private async candidates(
    episode: EpisodeDoc,
    wave: number,
    ownerIds: readonly string[],
  ): Promise<{ candidates: WaveCandidate[]; plannedThisWave: number }> {
    const favourites = await this.favoriteModel
      .find({
        itemId: episode.offerId,
        isActive: true,
        type: FavoriteType.OFFER,
        'preferences.pushNotifications': { $ne: false },
      })
      .select('userId addedAt')
      .lean<{ userId: Types.ObjectId; addedAt?: unknown }[]>()
      .exec();
    const savers = favourites.filter(f => !ownerIds.includes(f.userId.toHexString()));
    if (savers.length === 0) {
      return { candidates: [], plannedThisWave: 0 };
    }
    const ids = savers.map(f => f.userId);
    const [rows, users, preferences] = await Promise.all([
      this.sendModel
        .find({ userId: { $in: ids }, offerId: episode.offerId, episodeId: episode._id })
        .select('userId wave')
        .lean<{ userId: Types.ObjectId; wave?: unknown }[]>()
        .exec(),
      this.userModel
        .find({ _id: { $in: ids }, status: UserStatus.ACTIVE, role: UserRole.CONSUMER })
        .select('_id')
        .lean<{ _id: Types.ObjectId }[]>()
        .exec(),
      this.preferencesModel
        .find({ userId: { $in: ids } })
        .select('userId consents channels')
        .lean<(ConsentReadable & { userId: Types.ObjectId })[]>()
        .exec(),
    ]);
    const planned = new Set(rows.map(row => row.userId.toHexString()));
    const eligible = new Set(users.map(user => user._id.toHexString()));
    const granted = new Set(
      preferences
        .filter(prefs => favoriteBackConsentOf(prefs).status === 'granted')
        .map(prefs => prefs.userId.toHexString()),
    );
    const candidates = savers
      .map(f => ({
        userId: f.userId.toHexString(),
        addedAt: f.addedAt instanceof Date ? f.addedAt : null,
      }))
      .filter(c => !planned.has(c.userId) && eligible.has(c.userId) && granted.has(c.userId));
    return { candidates, plannedThisWave: rows.filter(row => row.wave === wave).length };
  }

  /** Each person's latest favourite-back `sentAt`, about any offer; absent when never told. */
  private async lastToldAt(userIds: readonly Types.ObjectId[]): Promise<Map<string, Date>> {
    const last = await this.sendModel
      .aggregate<{ _id: Types.ObjectId; at: Date }>([
        { $match: lastToldMatch(userIds) },
        { $group: { _id: '$userId', at: { $max: '$sentAt' } } },
      ])
      .exec();
    return new Map(last.map(entry => [entry._id.toHexString(), entry.at]));
  }
}
