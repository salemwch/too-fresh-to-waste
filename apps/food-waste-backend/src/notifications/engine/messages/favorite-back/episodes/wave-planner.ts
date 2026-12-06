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
import { isOrderableNow } from '../../../../../offers/utils/orderable.util';
import { Order, OrderDocument } from '../../../../../orders/schemas/order.schema';
import { User, UserDocument } from '../../../../../users/schemas/user.schema';
import {
  NotificationEngineState,
  NotificationEngineStateDocument,
} from '../../../../schemas/notification-engine-state.schema';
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
  MAX_WAVE_RUNS,
} from '../../../../schemas/offer-comeback.schema';
import { type SendStatus, tunisDayOf } from '../../../ledger/send-ledger';
import { NotificationEngine } from '../../../notification-engine.service';
import { capFullOn } from '../../../promotional-cap.service';
import { quietHoursRelease } from '../../../quiet-hours';
import type { EngineSettings } from '../../../settings/engine-settings';
import { EngineSettingsService } from '../../../settings/engine-settings.service';
import { FavoriteBackFactsLoader } from '../favorite-back-facts.loader';
import { type FactsReason, readFavoriteBackFacts } from '../favorite-back.facts';
import { favoriteBackMessage } from '../favorite-back.message';
import { pickupEndsTooSoon } from '../favorite-back.offer-check';
import {
  liveFavouriteOf,
  openOrderOn,
  preferenceBlockOf,
  PUSH_PREFERENCE_FIELDS,
  type PushPreferences,
  RECIPIENT_ACCOUNT,
  targetsOf,
} from '../favorite-back-recipient.check';

import { flagOffSeenAtOf } from './comeback-episodes';
import { type TickSettings, tickSettings } from './tick-settings';
import { orderCandidates, type WaveCandidate, waveSize } from './wave-order';

/** How long a claim or a renewal holds an episode for this planner. */
const WAVE_LEASE_MS = 2 * 60_000;
/** Episodes one tick plans at most; the rest wait for the next tick, most overdue first. */
const WAVE_EPISODES_PER_TICK = 20;

export interface RunDueResult {
  claimed: number;
  planned: number;
  stopped: number;
}

/** What a tick knows before it claims anything. With the flag off, nothing else is read. */
type WaveContext =
  { featureOn: false } | { featureOn: true; settings: EngineSettings; flagOffSeenAt: Date | null };

/** A claimed episode and the lease this planner holds on it: the fencing token of every write. */
interface Claim {
  episode: EpisodeDoc;
  lease: Date;
}

type Step =
  | { kind: 'stopped' }
  | { kind: 'deferred' }
  | { kind: 'planned'; planned: number }
  | { kind: 'lost'; planned: number };

/** Each facts refusal as the stop it is. `offer_gone` and `not_orderable` are met first, as `not_orderable`. */
const STOP_OF_FACTS: Readonly<Record<FactsReason, EpisodeStopReason>> = {
  offer_gone: 'not_orderable',
  not_orderable: 'not_orderable',
  shop_inactive: 'shop_inactive',
  invalid_facts: 'invalid_facts',
};

const UNKNOWN: SendStatus = 'unknown';

/**
 * A person's favourite-back pushes that may have shown: what "last told"
 * reads. A `sent` row (`send_user_sent`), and an `unknown` one, which FCM may
 * have shown (`send_user_offer`, by person), at its dispatch.
 */
export const lastToldMatch = (userIds: readonly Types.ObjectId[]): Record<string, unknown> => {
  const people = { userId: { $in: [...userIds] }, type: favoriteBackMessage.type };
  return {
    $or: [
      { ...people, sentAt: { $exists: true } },
      { ...people, status: UNKNOWN },
    ],
  };
};

const errorOf = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/**
 * Due episodes plan their next favourite-back wave (spec "Waves"). Each is
 * claimed under a lease, one at a time, at most WAVE_EPISODES_PER_TICK a
 * tick. The first stop rule that applies ends it; inside quiet hours the
 * wave waits for their end; otherwise it tells `ceil(bags x peoplePerBag)`
 * of its candidates, fairly ordered, through `NotificationEngine.plan`.
 * Candidates are filtered by the rules dispatch applies to a person
 * (`favorite-back-recipient.check`, the cap's `capFullOn`), so a wave's
 * places go to people who can receive it; dispatch still re-checks all of
 * it. The send key, not the episode, stops a second push to a person the
 * same day. The lease is renewed before each plan, and every write after the
 * claim is fenced by it: a planner that lost the episode plans no one more
 * and writes nothing to it.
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
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(NotificationEngineState.name)
    private readonly stateModel: Model<NotificationEngineStateDocument>,
    private readonly facts: FavoriteBackFactsLoader,
    private readonly engine: NotificationEngine,
    private readonly engineSettings: EngineSettingsService,
    private readonly config: ConfigService,
    private readonly sentry: SentryService,
  ) {}

  /**
   * With the flag on, throws when the settings cannot be read: nothing is
   * claimed or planned that tick (fail closed). With it off, the settings
   * are not read and every due episode ends `flag_off`. A failure inside one
   * episode is reported and leaves it leased, so a later tick takes it again
   * once the lease runs out; MAX_WAVE_RUNS failures in a row end it
   * `wave_failed`. `read` is the tick's one settings read (`tickSettings`);
   * alone, a call reads its own.
   */
  async runDue(
    now: Date,
    read: TickSettings = tickSettings(this.engineSettings),
  ): Promise<RunDueResult> {
    const context = await this.contextOf(read);
    const started = Date.now();
    // `now` moved on by the time a wave has run: leases are renewed from it.
    const clock = () => new Date(now.getTime() + Math.max(0, Date.now() - started));
    const result: RunDueResult = { claimed: 0, planned: 0, stopped: 0 };
    while (result.claimed < WAVE_EPISODES_PER_TICK) {
      const claim = await this.claim(now);
      if (claim === null) {
        break;
      }
      result.claimed += 1;
      try {
        const step = await this.runWave(claim, context, now, clock);
        if (step.kind === 'stopped') {
          result.stopped += 1;
        } else if (step.kind !== 'deferred') {
          result.planned += step.planned;
        }
      } catch (error) {
        const id = claim.episode._id.toHexString();
        this.logger.error(`Comeback episode ${id}: wave not planned: ${errorOf(error).message}`);
        this.sentry.captureException(errorOf(error), { favoriteBackWave: { episodeId: id } });
        if (await this.recordFailure(claim, now)) {
          result.stopped += 1;
        }
      }
    }
    return result;
  }

  private async contextOf(read: TickSettings): Promise<WaveContext> {
    if (!isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK)) {
      return { featureOn: false };
    }
    const settings = await read();
    const flagOffSeenAt = await flagOffSeenAtOf(this.stateModel);
    return { featureOn: true, settings, flagOffSeenAt };
  }

  /** The most overdue open episode no live lease holds, now leased to this call; null when none is due. */
  private async claim(now: Date): Promise<Claim | null> {
    const lease = new Date(now.getTime() + WAVE_LEASE_MS);
    const episode = await this.episodeModel
      .findOneAndUpdate(
        {
          status: 'open',
          nextWaveAt: { $lte: now },
          $or: [{ leaseUntil: { $exists: false } }, { leaseUntil: { $lt: now } }],
        },
        { $set: { leaseUntil: lease } },
        { new: true, sort: { nextWaveAt: 1, _id: 1 } },
      )
      .lean<EpisodeDoc>()
      .exec();
    return episode === null ? null : { episode, lease };
  }

  /**
   * The first stop rule that applies, in the plan's order, or what the wave
   * needs: the bags left (re-read for every wave) and the offer's owners.
   * Shared with dispatch: `isOrderableNow`, `pickupEndsTooSoon` and
   * `readFavoriteBackFacts` (the shop, and facts a push could print).
   */
  private async check(
    episode: EpisodeDoc,
    context: Extract<WaveContext, { featureOn: true }>,
    now: Date,
  ): Promise<{ stop: EpisodeStopReason } | { bags: number; ownerIds: readonly string[] }> {
    const { settings, flagOffSeenAt } = context;
    // Open while the flag was seen off: the off ended it, even if the flag is back on.
    if (flagOffSeenAt !== null && episode.comebackAt.getTime() < flagOffSeenAt.getTime()) {
      return { stop: 'flag_off' };
    }
    if (!settings.types.favorite_back.enabled) {
      return { stop: 'type_disabled' };
    }
    const source = await this.facts.source(episode.offerId.toHexString());
    const { offer } = source;
    if (offer === null || offer['isDeleted'] === true || !isOrderableNow(offer, now)) {
      return { stop: 'not_orderable' };
    }
    // isOrderableNow read a valid end; a lean read gives it as a Date.
    const until = offer['availableUntil'];
    if (until instanceof Date && pickupEndsTooSoon(until, now, settings)) {
      return { stop: 'pickup_ending' };
    }
    const read = readFavoriteBackFacts(source);
    if (!read.ok) {
      return { stop: STOP_OF_FACTS[read.reason] };
    }
    if (episode.wave >= settings.maxWaves) {
      return { stop: 'max_waves' };
    }
    return { bags: read.facts.bagsLeft, ownerIds: read.facts.ownerIds };
  }

  private async runWave(
    claim: Claim,
    context: WaveContext,
    now: Date,
    clock: () => Date,
  ): Promise<Step> {
    const { episode } = claim;
    if (!context.featureOn) {
      await this.stop(claim, 'flag_off', now);
      return { kind: 'stopped' };
    }
    const check = await this.check(episode, context, now);
    if ('stop' in check) {
      await this.stop(claim, check.stop, now);
      return { kind: 'stopped' };
    }
    const { settings } = context;
    // Never inside quiet hours: the wave waits for their end, and the next keeps its spacing from there.
    const release = quietHoursRelease(now, settings.quietHours);
    if (release !== null) {
      await this.close(claim, { nextWaveAt: release });
      return { kind: 'deferred' };
    }
    const wave = episode.wave + 1;
    const { candidates, plannedThisWave } = await this.candidates(
      episode,
      wave,
      check.ownerIds,
      settings,
      now,
    );
    if (candidates.length === 0) {
      await this.stop(claim, 'nobody_left', now);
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
      if (!(await this.renew(claim, clock))) {
        return { kind: 'lost', planned };
      }
      const result = await this.engine.plan(
        {
          type: favoriteBackMessage.type,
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
    await this.close(claim, {
      wave,
      nextWaveAt: new Date(now.getTime() + settings.waveIntervalMinutes * 60_000),
    });
    return { kind: 'planned', planned };
  }

  /** Extends the lease from `clock`, if this call still holds it; false when another planner took it. */
  private async renew(claim: Claim, clock: () => Date): Promise<boolean> {
    const lease = new Date(clock().getTime() + WAVE_LEASE_MS);
    const result = await this.episodeModel
      .updateOne(
        { _id: claim.episode._id, status: 'open', leaseUntil: claim.lease },
        { $set: { leaseUntil: lease } },
      )
      .exec();
    if (result.matchedCount !== 1) {
      return false;
    }
    claim.lease = lease;
    return true;
  }

  /** Ends this wave's claim (planned, or waiting out quiet hours), if this call still holds it. */
  private async close(claim: Claim, set: { wave?: number; nextWaveAt: Date }): Promise<void> {
    await this.episodeModel
      .updateOne(
        { _id: claim.episode._id, status: 'open', leaseUntil: claim.lease },
        { $set: set, $unset: { leaseUntil: '', failedRuns: '' } },
      )
      .exec();
  }

  /** Ends the episode, if this call still holds it; true when this call ended it. */
  private async stop(claim: Claim, stopReason: EpisodeStopReason, now: Date): Promise<boolean> {
    const result = await this.episodeModel
      .updateOne(
        { _id: claim.episode._id, status: 'open', leaseUntil: claim.lease },
        { $set: { status: 'done', stopReason, doneAt: now }, $unset: { leaseUntil: '' } },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  /**
   * Counts a wave that threw, if this call still holds the episode, keeping
   * the lease so the next try waits for it to run out; the MAX_WAVE_RUNS-th
   * in a row ends it `wave_failed`. True when it ended. A write that fails
   * here is logged: the lease still runs out and the episode is tried again.
   */
  private async recordFailure(claim: Claim, now: Date): Promise<boolean> {
    try {
      const counted = await this.episodeModel
        .findOneAndUpdate(
          { _id: claim.episode._id, status: 'open', leaseUntil: claim.lease },
          { $inc: { failedRuns: 1 } },
          { new: true },
        )
        .select('failedRuns')
        .lean<{ failedRuns?: number }>()
        .exec();
      if (counted === null || (counted.failedRuns ?? 0) < MAX_WAVE_RUNS) {
        return false;
      }
      const ended = await this.stop(claim, 'wave_failed', now);
      return ended;
    } catch (error) {
      this.logger.error(
        `Comeback episode ${claim.episode._id.toHexString()}: failure not counted: ${errorOf(error).message}`,
      );
      return false;
    }
  }

  /**
   * The people this wave may tell: the offer's live favourites
   * (`liveFavouriteOf`, `idx_favorites_itemId_isActive`) minus anyone this
   * episode already planned, the shop's owners, and anyone dispatch would
   * refuse: not a `RECIPIENT_ACCOUNT`, blocked by their own switches
   * (`preferenceBlockOf`), no device that may show it (`targetsOf`), an open
   * order on the offer (`openOrderOn`), or today's cap full (`capFullOn`).
   * One `$in` read per rule, never one per person. `plannedThisWave` counts
   * every row a crashed run of this wave left, read over everyone who ever
   * saved the offer (a favourite is never deleted, only turned off), so a
   * person who has since left the candidates still holds their place.
   */
  private async candidates(
    episode: EpisodeDoc,
    wave: number,
    ownerIds: readonly string[],
    settings: EngineSettings,
    now: Date,
  ): Promise<{ candidates: WaveCandidate[]; plannedThisWave: number }> {
    const offerId = episode.offerId;
    const [everSaved, live] = await Promise.all([
      this.favoriteModel
        .find({ itemId: offerId, type: FavoriteType.OFFER })
        .select('userId')
        .lean<{ userId: Types.ObjectId }[]>()
        .exec(),
      this.favoriteModel
        .find(liveFavouriteOf(offerId))
        .select('userId addedAt')
        .lean<{ userId: Types.ObjectId; addedAt?: unknown }[]>()
        .exec(),
    ]);
    const savers = live.filter(f => !ownerIds.includes(f.userId.toHexString()));
    if (savers.length === 0) {
      return { candidates: [], plannedThisWave: 0 };
    }
    const ids = savers.map(f => f.userId);
    const [rows, users, preferences, capped, ordered] = await Promise.all([
      this.sendModel
        .find({
          userId: { $in: everSaved.map(f => f.userId) },
          offerId,
          episodeId: episode._id,
        })
        .select('userId wave')
        .lean<{ userId: Types.ObjectId; wave?: unknown }[]>()
        .exec(),
      this.userModel
        .find({ _id: { $in: ids }, ...RECIPIENT_ACCOUNT })
        .select('_id')
        .lean<{ _id: Types.ObjectId }[]>()
        .exec(),
      this.preferencesModel
        .find({ userId: { $in: ids } })
        .select(`userId ${PUSH_PREFERENCE_FIELDS}`)
        .lean<(PushPreferences & { userId: Types.ObjectId })[]>()
        .exec(),
      this.preferencesModel
        .find({
          userId: { $in: ids },
          ...capFullOn(tunisDayOf(now), settings.maxPromotionalPerDay),
        })
        .select('userId')
        .lean<{ userId: Types.ObjectId }[]>()
        .exec(),
      this.orderModel
        .find({ customerId: { $in: ids }, ...openOrderOn(offerId) })
        .select('customerId')
        .lean<{ customerId: Types.ObjectId }[]>()
        .exec(),
    ]);
    const hexes = (list: readonly Types.ObjectId[]) => new Set(list.map(id => id.toHexString()));
    const planned = hexes(rows.map(row => row.userId));
    const eligible = hexes(users.map(user => user._id));
    const reachable = hexes(
      preferences
        .filter(prefs => preferenceBlockOf(prefs) === null && targetsOf(prefs, now).kind === 'ok')
        .map(prefs => prefs.userId),
    );
    const refused = hexes([
      ...capped.map(prefs => prefs.userId),
      ...ordered.map(order => order.customerId),
    ]);
    const candidates = savers
      .map(f => ({
        userId: f.userId.toHexString(),
        addedAt: f.addedAt instanceof Date ? f.addedAt : null,
      }))
      .filter(
        c =>
          !planned.has(c.userId) &&
          eligible.has(c.userId) &&
          reachable.has(c.userId) &&
          !refused.has(c.userId),
      );
    return { candidates, plannedThisWave: rows.filter(row => row.wave === wave).length };
  }

  /**
   * Each person's latest favourite-back push that may have shown, about any
   * offer: a `sent` row at `sentAt`, an `unknown` one at its dispatch (the
   * epoch when it has no date). Absent when never told.
   */
  private async lastToldAt(userIds: readonly Types.ObjectId[]): Promise<Map<string, Date>> {
    const last = await this.sendModel
      .aggregate<{ _id: Types.ObjectId; at: unknown }>([
        { $match: lastToldMatch(userIds) },
        { $group: { _id: '$userId', at: { $max: { $ifNull: ['$sentAt', '$dispatchedAt'] } } } },
      ])
      .exec();
    return new Map(
      last.map(entry => [
        entry._id.toHexString(),
        entry.at instanceof Date ? entry.at : new Date(0),
      ]),
    );
  }
}
