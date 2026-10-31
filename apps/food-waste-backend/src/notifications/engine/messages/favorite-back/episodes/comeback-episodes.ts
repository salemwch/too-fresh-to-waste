import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../../../../../app-config/feature-flags';
import { isRecord } from '../../../../../common/utils/is-record.util';
import { isDuplicateKeyError } from '../../../../../common/utils/mongo.utils';
import { Offer, OfferDocument } from '../../../../../offers/schemas/offer.schema';
import { COMEBACK_REASONS, type ComebackReason } from '../../../../../offers/utils/orderable.util';
import {
  NotificationEngineState,
  NotificationEngineStateDocument,
} from '../../../../schemas/notification-engine-state.schema';
import {
  ComebackEpisode,
  ComebackEpisodeDocument,
} from '../../../../schemas/offer-comeback.schema';
import { EngineSettingsService } from '../../../settings/engine-settings.service';
import { favoriteBackMessage } from '../favorite-back.message';

import { type TickSettings, tickSettings } from './tick-settings';

/** How far back a committed stamp is still recovered (spec "Comeback definition", "Recovery"). */
const COMEBACK_LOOKBACK_MS = 24 * 3_600_000;

/**
 * The last tick that saw the favourite-back flag off, or null if none has.
 * Discovery recovers nothing stamped before it, so an episode whose comeback
 * is older than it was open while the flag was off: the planner ends it.
 */
export async function flagOffSeenAtOf(
  stateModel: Model<NotificationEngineStateDocument>,
): Promise<Date | null> {
  const state = await stateModel
    .findById(favoriteBackMessage.type)
    .select('flagOffSeenAt')
    .lean<{ flagOffSeenAt?: unknown }>()
    .exec();
  const seen = state?.flagOffSeenAt;
  return seen instanceof Date && !Number.isNaN(seen.getTime()) ? seen : null;
}

/** The offers whose last comeback was stamped at or after `floor`; served by `offers_comeback_at`. */
export const recentComebacksFilter = (floor: Date): Record<string, unknown> => ({
  'comeback.at': { $gte: floor },
});

interface Stamp {
  offerId: Types.ObjectId;
  seq: number;
  at: Date;
  reason: ComebackReason;
}

const isComebackReason = (value: unknown): value is ComebackReason =>
  COMEBACK_REASONS.some(known => known === value);

/** An offer's `comeback` as a lean read gives it; a malformed one is no stamp. */
function stampOf(offer: { _id: unknown; comeback?: unknown }): Stamp | null {
  const { comeback } = offer;
  if (!(offer._id instanceof Types.ObjectId) || !isRecord(comeback)) {
    return null;
  }
  const { seq, at, reason } = comeback;
  if (
    typeof seq !== 'number' ||
    !Number.isInteger(seq) ||
    seq < 1 ||
    !(at instanceof Date) ||
    Number.isNaN(at.getTime()) ||
    !isComebackReason(reason)
  ) {
    return null;
  }
  return { offerId: offer._id, seq, at, reason };
}

/**
 * Committed comeback stamps become `offer_comebacks` episodes: the stamp is
 * the outbox, so a stamp whose transaction aborted is never read, and every
 * instance may run this at once. One episode per `<offerId>:<seq>` (the
 * unique `episode_key`; E11000 is the losing instance's normal path), only
 * for an offer's latest seq, and an offer's older open episode closes as
 * `superseded`. Nothing is recovered from before the last tick that saw the
 * feature flag off, so turning it on never announces what came back while
 * it was off.
 */
@Injectable()
export class ComebackEpisodes {
  constructor(
    @InjectModel(Offer.name) private readonly offerModel: Model<OfferDocument>,
    @InjectModel(ComebackEpisode.name)
    private readonly episodeModel: Model<ComebackEpisodeDocument>,
    @InjectModel(NotificationEngineState.name)
    private readonly stateModel: Model<NotificationEngineStateDocument>,
    private readonly engineSettings: EngineSettingsService,
    private readonly config: ConfigService,
  ) {}

  /**
   * Throws when the settings or a read fail: nothing is created, the next
   * tick tries again. `settings` is the tick's one read (`tickSettings`),
   * asked for only with the flag on; alone, a call reads its own.
   */
  async discover(
    now: Date,
    settings: TickSettings = tickSettings(this.engineSettings),
  ): Promise<{ created: number; superseded: number }> {
    const type = favoriteBackMessage.type;
    if (!isFeatureEnabled(this.config, FeatureFlag.FAVORITE_BACK)) {
      await this.stateModel
        .updateOne({ _id: type }, { $set: { flagOffSeenAt: now } }, { upsert: true })
        .exec();
      return { created: 0, superseded: 0 };
    }
    const { settleMinutes } = await settings();
    const offSeen = (await flagOffSeenAtOf(this.stateModel))?.getTime() ?? 0;
    const floor = new Date(Math.max(now.getTime() - COMEBACK_LOOKBACK_MS, offSeen));

    const offers = await this.offerModel
      .find(recentComebacksFilter(floor))
      .select('_id comeback')
      .lean<{ _id: unknown; comeback?: unknown }[]>()
      .exec();
    const stamps = offers.map(stampOf).filter((stamp): stamp is Stamp => stamp !== null);
    if (stamps.length === 0) {
      return { created: 0, superseded: 0 };
    }
    // One read for every offer's episodes (episode_key's prefix), not one per offer.
    const existing = await this.episodeModel
      .find({ offerId: { $in: stamps.map(stamp => stamp.offerId) } })
      .select('offerId seq status')
      .lean<{ offerId: Types.ObjectId; seq: number; status: string }[]>()
      .exec();

    let created = 0;
    let superseded = 0;
    for (const stamp of stamps) {
      const mine = existing.filter(episode => episode.offerId.equals(stamp.offerId));
      if (!mine.some(episode => episode.seq === stamp.seq)) {
        created += await this.open(stamp, settleMinutes);
      }
      // Also after a crash between the open and this close: the next tick still closes it.
      if (mine.some(episode => episode.status === 'open' && episode.seq < stamp.seq)) {
        const closed = await this.episodeModel
          .updateMany(
            { offerId: stamp.offerId, status: 'open', seq: { $lt: stamp.seq } },
            { $set: { status: 'done', stopReason: 'superseded', doneAt: now } },
          )
          .exec();
        superseded += closed.modifiedCount;
      }
    }
    return { created, superseded };
  }

  /** 1 when this call created the episode, 0 when another instance already had. */
  private async open(stamp: Stamp, settleMinutes: number): Promise<number> {
    try {
      const result = await this.episodeModel
        .updateOne(
          { offerId: stamp.offerId, seq: stamp.seq },
          {
            $setOnInsert: {
              offerId: stamp.offerId,
              seq: stamp.seq,
              reason: stamp.reason,
              comebackAt: stamp.at,
              status: 'open',
              wave: 0,
              nextWaveAt: new Date(stamp.at.getTime() + settleMinutes * 60_000),
            },
          },
          { upsert: true },
        )
        .exec();
      return result.upsertedCount;
    } catch (error) {
      if (isDuplicateKeyError(error)) {
        return 0;
      }
      throw error;
    }
  }
}
