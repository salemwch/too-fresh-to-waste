import { randomUUID } from 'crypto';

import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type AnyBulkWriteOperation, type FilterQuery, Model, Types } from 'mongoose';

import {
  LEADERBOARD_SORT,
  outranking,
  PRIZE_RANKING_FILTER,
} from '../../loyalty/constants/leaderboard-ranking';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import {
  SEASON_STANDING_DRAFT_TTL_SECONDS,
  SeasonStandingDraft,
  type SeasonStandingDraftDocument,
} from '../schemas/season-standing-draft.schema';
import { SeasonStanding, type SeasonStandingDocument } from '../schemas/season-standing.schema';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';
import { type BagSeason, grandPrizeBagBar, seasonBagsExpr } from '../utils/season-bags.util';

export interface VotingWinnerRow {
  userId: string;
  rank: number;
  pointsSnapshot: number;
}

/** One account's frozen place in a closed season. */
export interface SeasonStandingRow {
  rank: number;
  totalPoints: number;
  totalBagsSaved: number;
}

/** What deciding a season's winners needs to know about it. */
export interface RankedSeason extends BagSeason {
  _id: unknown;
  recipientCount: number;
  standingsFrozenAt?: Date | null | undefined;
}

/**
 * One close of a season: the status it closes from, what must still hold, and
 * what the close writes. See `SeasonStandingsService.closeSeason`.
 */
export interface SeasonClose {
  cycleId: string;
  /** ACTIVE (an expiry) or TALLYING (a tally). */
  from: string;
  /** Further conditions the season must still meet, at the start and at the close. */
  still?: FilterQuery<VotingCycleDocument>;
  /** The close itself: the status and whatever the close records with it. */
  set: Record<string, unknown>;
  /** The vote elected a prize: the close decides its winners, and they are owed the winner push. */
  prizeElected: boolean;
}

/**
 * Accounts per batch while reading the leaderboard. A batch is one read of the
 * accounts, one of their users and one bulk write; a 500,000-account season is
 * five hundred of them.
 */
export const FREEZE_BATCH_SIZE = 1000;

/**
 * A freeze whose holder has written nothing for this long has died (a crash,
 * a deploy): another run takes it over and resumes it. Each batch writes; the
 * ranking that follows the last batch is the longest silence, one aggregation:
 * 62 s for 500,000 accounts on the local single-node replica set (the whole
 * close took 3 min 5 s there), well inside.
 */
export const FREEZE_LEASE_MS = 10 * 60 * 1000;

/**
 * How often a run renews its lease while its one ranking aggregation runs, so
 * a ranking that outlasts FREEZE_LEASE_MS is never taken over while its run is
 * alive (L2). A run that died stops renewing; MongoDB ends the aggregation of
 * a client that disconnected.
 */
export const RANK_HEARTBEAT_MS = FREEZE_LEASE_MS / 5;

/**
 * A dead freeze started longer ago than this is started over, not resumed:
 * the drafts it read first may already be gone to their TTL (L5). A day short
 * of the TTL, so a resumed freeze always finishes before its oldest draft
 * expires.
 */
export const FREEZE_RESUMABLE_MS = SEASON_STANDING_DRAFT_TTL_SECONDS * 1000 - 24 * 60 * 60 * 1000;

/**
 * Up to when a closed season's bags count toward its winners: its close, or
 * its end date when the close ran after it. Voting stays open until the end,
 * so the close runs just after it, once the next half-year has begun (its
 * season record is created after this close, by auto mode or the admin); a
 * bag saved in between counts for the next season only, through that
 * season's starting progress and its own bag count.
 */
export const bagsCountedUntil = (season: Pick<BagSeason, 'cycleEndDate'>, closedAt: Date): Date =>
  season.cycleEndDate < closedAt ? season.cycleEndDate : closedAt;

/** Was this season's leaderboard frozen when it closed? */
export const hasFrozenStandings = (season: Pick<RankedSeason, 'standingsFrozenAt'>): boolean =>
  season.standingsFrozenAt !== null && season.standingsFrozenAt !== undefined;

/**
 * How many of a just-closed season's ranks are owed the winner push: its
 * prize winners when the vote chose a prize, nobody otherwise (an expired
 * season, a season nobody voted in). The rule the push followed when it was
 * sent straight after the close.
 */
export const winnerNoticeRanks = (
  closed: Pick<VotingCycleDocument, 'winnerPrizeId' | 'recipientCount'>,
): number => (closed.winnerPrizeId ? Math.max(0, closed.recipientCount) : 0);

const toObjectId = (id: unknown): Types.ObjectId =>
  id instanceof Types.ObjectId ? id : new Types.ObjectId(String(id));

/** Long ago: a released lease, free to take at once. */
const RELEASED = new Date(0);

/** The fields of a season that deciding its winners reads. */
const WINNER_FIELDS = {
  recipientCount: 1,
  cycleStartDate: 1,
  cycleEndDate: 1,
  minimumBags: 1,
} as const;

type LeasedSeason = Partial<Omit<RankedSeason, '_id' | 'standingsFrozenAt'>> &
  Pick<RankedSeason, 'cycleStartDate' | 'cycleEndDate'>;

const leasedSeason = (read: LeasedSeason): Lease['season'] => ({
  recipientCount: read.recipientCount ?? 0,
  cycleStartDate: read.cycleStartDate,
  cycleEndDate: read.cycleEndDate,
  minimumBags: read.minimumBags ?? null,
});

interface Lease {
  /** The season as the lease read it: what deciding its winners needs. */
  season: Omit<RankedSeason, '_id' | 'standingsFrozenAt'>;
  lastAccountId: Types.ObjectId | null;
  /** Clear what an earlier freeze left before staging: nothing of this one is read yet. */
  clear: boolean;
}

interface AccountRead {
  _id: Types.ObjectId;
  userId: Types.ObjectId;
  totalPoints?: number;
  totalBagsSaved?: number;
}

/**
 * The leaderboard of a closed season, frozen at its close.
 *
 * Who won a season, and the rank its discount is claimed at, must not move
 * once the season is over. `LoyaltyAccount.totalPoints` is never reset per
 * season and keeps moving, so ranking a closed season live meant a user
 * notified as a winner could later be refused, and one who was not could
 * claim. The close freezes the ranking into `SeasonStanding`, and every reader
 * of a closed season reads that. The season in play stays live.
 */
@Injectable()
export class SeasonStandingsService {
  private readonly logger = new Logger(SeasonStandingsService.name);

  /** RANK_HEARTBEAT_MS; a field so a test can shorten it. */
  private readonly rankHeartbeatMs: number = RANK_HEARTBEAT_MS;

  constructor(
    @InjectModel(SeasonStanding.name)
    private readonly standingModel: Model<SeasonStandingDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(VotingCycle.name)
    private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(User.name)
    private readonly userModel: Model<UserDocument>,
    @InjectModel(SeasonStandingDraft.name)
    private readonly draftModel: Model<SeasonStandingDraftDocument>,
  ) {}

  /**
   * Freezes a season's leaderboard, then closes it. Returns the closed season,
   * or null when this run did not close it.
   *
   * It used to be one transaction over a cursor of every account. Past
   * MongoDB's transaction lifetime (60 s) that aborts, and the season never
   * closes (L1-8). Now, outside any transaction:
   *
   * 1. It takes the season's freeze (`VotingCycle.standingsFreeze`), only
   *    while the season is still `from` and meets `still`. A freeze another
   *    run holds is left to it (null), unless that run has been silent past
   *    FREEZE_LEASE_MS: it died, and this run takes over where it stopped.
   * 2. It reads every loyalty account in `_id` order, in batches, and drafts
   *    each one that can be ranked, recording after each batch the last
   *    account read. A run that stops part way is resumed from there, and
   *    what it already read is kept (unique `(cycleId, userId)`,
   *    `$setOnInsert`).
   * 3. It checks it still holds the lease, then one aggregation ranks the
   *    whole draft set into `SeasonStanding` from scratch, renewing the lease
   *    while it runs. A takeover may have drafted accounts an earlier ranking
   *    did not have, so no row of an earlier ranking is ever kept (L1, F-4).
   * 4. One write, guarded on the lease, closes the season (`set`,
   *    `standingsFrozenAt`) and removes the freeze. Until then the season is
   *    still `from`, so no reader ever takes a half-written ranking for a
   *    final one. When the season no longer matches (`still` turned false,
   *    the status moved), the run clears its ranking and its freeze (L7).
   *
   * On a failure the freeze is released, so the next run resumes it at once.
   *
   * The grand prize winners (`winners`, decided once, here) are stored on the
   * season and marked owed the "you won" push on their rows, before the close.
   * They are owed only once the season reads as closed, and for the window
   * after `standingsFrozenAt`: SeasonWinnerNotifier checks both.
   */
  async closeSeason(close: SeasonClose): Promise<VotingCycleDocument | null> {
    const cycleId = toObjectId(close.cycleId);
    const runId = randomUUID();
    const lease = await this.takeFreeze(cycleId, close, runId);
    if (lease === null) {
      return null;
    }
    try {
      if (lease.clear) {
        await this.clearRanking(cycleId);
      }
      const staged = await this.stage(cycleId, runId, lease.lastAccountId);
      if (!staged || !(await this.renewLease(cycleId, runId))) {
        return null;
      }
      // One instant for the ranking and the bags its winners are counted
      // to, stored as the close's `standingsFrozenAt`.
      const frozenAt = new Date();
      const winnerIds = await this.whileRenewingLease(cycleId, runId, async () => {
        await this.rank(cycleId);
        const ids = close.prizeElected
          ? await this.markWinners(cycleId, lease.season, frozenAt)
          : [];
        return ids;
      });
      const closed = await this.cycleModel.findOneAndUpdate(
        {
          _id: cycleId,
          status: close.from,
          ...close.still,
          'standingsFreeze.runId': runId,
        },
        {
          $set: { ...close.set, standingsFrozenAt: frozenAt, grandPrizeWinnerIds: winnerIds },
          $unset: { standingsFreeze: 1 },
        },
        { new: true },
      );
      if (closed === null) {
        await this.abandon(cycleId, runId);
        return null;
      }
      await this.dropDrafts(cycleId);
      return closed;
    } catch (error) {
      await this.releaseFreeze(cycleId, runId);
      throw error;
    }
  }

  /**
   * Takes the season's freeze for this run: a new one, or one whose holder
   * died. Null when the season is not in the state the close expects, or
   * another run is freezing it.
   */
  private async takeFreeze(
    cycleId: Types.ObjectId,
    close: SeasonClose,
    runId: string,
  ): Promise<Lease | null> {
    const now = new Date();
    const season = { _id: cycleId, status: close.from, ...close.still };
    const leaseExpired = {
      'standingsFreeze.heartbeatAt': { $lte: new Date(now.getTime() - FREEZE_LEASE_MS) },
    };

    // A new freeze when there is none for this close: none at all, one
    // started for another close (an expiry overtaken by the goal being met),
    // or a dead one too old to resume (L5). One run wins this write.
    const fresh = await this.cycleModel
      .findOneAndUpdate(
        {
          ...season,
          $or: [
            { 'standingsFreeze.from': { $ne: close.from } },
            {
              ...leaseExpired,
              'standingsFreeze.startedAt': {
                $lte: new Date(now.getTime() - FREEZE_RESUMABLE_MS),
              },
            },
          ],
        },
        {
          $set: {
            standingsFreeze: {
              from: close.from,
              runId,
              startedAt: now,
              heartbeatAt: now,
              lastAccountId: null,
            },
          },
        },
        { new: true, projection: WINNER_FIELDS },
      )
      .lean<LeasedSeason>();
    if (fresh !== null) {
      // The season is not closed, so nothing an earlier freeze wrote is
      // final: closeSeason clears it, inside its `try` (L6).
      return { season: leasedSeason(fresh), lastAccountId: null, clear: true };
    }

    const takenOver = await this.cycleModel
      .findOneAndUpdate(
        { ...season, 'standingsFreeze.from': close.from, ...leaseExpired },
        { $set: { 'standingsFreeze.runId': runId, 'standingsFreeze.heartbeatAt': now } },
        { new: true, projection: { ...WINNER_FIELDS, standingsFreeze: 1 } },
      )
      .lean<LeasedSeason & { standingsFreeze?: { lastAccountId?: Types.ObjectId | null } }>();
    if (takenOver === null) {
      return null;
    }
    const lastAccountId = takenOver.standingsFreeze?.lastAccountId ?? null;
    this.logger.warn(
      `Season ${cycleId.toHexString()}: resuming its standings freeze after ${
        lastAccountId ? lastAccountId.toHexString() : 'the start'
      }`,
    );
    // Nothing recorded as read: the dead run may have died before or during
    // its cleanup, so this one does it again.
    return {
      season: leasedSeason(takenOver),
      lastAccountId,
      clear: lastAccountId === null,
    };
  }

  /** What a freeze of this season wrote, none of it final while the season is open. */
  private async clearRanking(cycleId: Types.ObjectId): Promise<void> {
    await Promise.all([
      this.draftModel.deleteMany({ cycleId }),
      this.standingModel.deleteMany({ cycleId }),
    ]);
  }

  /**
   * Renews this run's lease. False when another run took the freeze over, or
   * the freeze is gone: this run then writes nothing more.
   */
  private async renewLease(cycleId: Types.ObjectId, runId: string): Promise<boolean> {
    const held = await this.cycleModel.updateOne(
      { _id: cycleId, 'standingsFreeze.runId': runId },
      { $set: { 'standingsFreeze.heartbeatAt': new Date() } },
      { timestamps: false },
    );
    return held.matchedCount > 0;
  }

  /**
   * Runs `task` (one aggregation, no batches to write a heartbeat from) while
   * renewing the lease every `rankHeartbeatMs`. A renewal still in flight is
   * awaited, so it never lands after a release that follows a failure.
   */
  private async whileRenewingLease<T>(
    cycleId: Types.ObjectId,
    runId: string,
    task: () => Promise<T>,
  ): Promise<T> {
    let beat: Promise<unknown> = Promise.resolve();
    const timer = setInterval(() => {
      beat = this.renewLease(cycleId, runId).catch((error: unknown) => {
        this.logger.warn(
          `Season ${cycleId.toHexString()}: lease not renewed while ranking: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      });
    }, this.rankHeartbeatMs);
    timer.unref();
    try {
      const result = await task();
      return result;
    } finally {
      clearInterval(timer);
      await beat;
    }
  }

  /**
   * The close matched nothing. When this run still holds the freeze, the
   * season no longer meets the close (the goal met during an expiry, the end
   * date moved): its ranking and freeze go, so nothing is left on a season
   * that goes on (L7, F-6). When another run took the freeze over, all of it
   * is that run's.
   */
  private async abandon(cycleId: Types.ObjectId, runId: string): Promise<void> {
    if (!(await this.renewLease(cycleId, runId))) {
      return;
    }
    try {
      await this.clearRanking(cycleId);
    } catch (error) {
      // Not read while the season is open; the drafts' TTL and the next
      // fresh freeze clear them.
      this.logger.warn(
        `Season ${cycleId.toHexString()}: ranking of a close that no longer applies left: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
    await this.cycleModel.updateOne(
      { _id: cycleId, 'standingsFreeze.runId': runId },
      { $unset: { standingsFreeze: 1 } },
      { timestamps: false },
    );
  }

  /**
   * Drafts every account that can be ranked, after `from` in `_id` order.
   * False when the freeze was taken over meanwhile: the other run finishes.
   *
   * Drafted: an active loyalty account with points (`PRIZE_RANKING_FILTER`:
   * an account with 0 points earns nothing) whose user is ACTIVE when its
   * batch is read; the ranking checks the user again (see `rank`). `_id`
   * order never moves, so no account is skipped or read twice while points
   * change. Points are read per batch, not at one instant (D-4, a recorded
   * trade-off).
   */
  private async stage(
    cycleId: Types.ObjectId,
    runId: string,
    from: Types.ObjectId | null,
  ): Promise<boolean> {
    let last = from;
    for (;;) {
      const accounts = await this.loyaltyModel
        .find({ ...PRIZE_RANKING_FILTER, ...(last === null ? {} : { _id: { $gt: last } }) })
        .sort({ _id: 1 })
        // Walk `_id`: the ranking index would sort every match for each batch.
        .hint({ _id: 1 })
        .limit(FREEZE_BATCH_SIZE)
        .select('_id userId totalPoints totalBagsSaved')
        .lean<AccountRead[]>();
      if (accounts.length === 0) {
        return true;
      }

      const active = await this.userModel
        .find({ _id: { $in: accounts.map(a => a.userId) }, status: UserStatus.ACTIVE })
        .select('_id')
        .lean<{ _id: Types.ObjectId }[]>();
      const activeIds = new Set(active.map(user => user._id.toHexString()));
      const now = new Date();
      const drafts: AnyBulkWriteOperation<SeasonStandingDraftDocument>[] = accounts
        .filter(account => activeIds.has(account.userId.toHexString()))
        .map(account => ({
          updateOne: {
            filter: { cycleId, userId: account.userId },
            update: {
              $setOnInsert: {
                cycleId,
                userId: account.userId,
                accountId: account._id,
                totalPoints: account.totalPoints ?? 0,
                totalBagsSaved: account.totalBagsSaved ?? 0,
                createdAt: now,
              },
            },
            upsert: true,
          },
        }));
      if (drafts.length > 0) {
        await this.draftModel.bulkWrite(drafts, { ordered: false });
      }

      last = (accounts[accounts.length - 1] as AccountRead)._id;
      const held = await this.cycleModel.updateOne(
        { _id: cycleId, 'standingsFreeze.runId': runId },
        {
          $set: { 'standingsFreeze.lastAccountId': last, 'standingsFreeze.heartbeatAt': now },
        },
        { timestamps: false },
      );
      if (held.matchedCount === 0) {
        return false;
      }
      if (accounts.length < FREEZE_BATCH_SIZE) {
        return true;
      }
    }
  }

  /**
   * Ranks the whole draft set into `SeasonStanding`, on the server, from
   * scratch: `LEADERBOARD_SORT` (points, then the older account), 1-based.
   * No row is owed the winner push yet: `markWinners` marks the winners.
   *
   * Every row an earlier ranking wrote is removed first: a takeover may have
   * drafted accounts that ranking did not have, and a kept row would hold a
   * rank the new ranking gives someone else (L1, D-3, F-4). Only the lease
   * holder ranks, and it renews the lease while it does, so no other ranking
   * writes meanwhile; a row that is there anyway fails the merge instead of
   * mixing two rankings.
   *
   * A user no longer ACTIVE now takes no rank, whenever their batch was read,
   * so the ranks below move up (L1-7, F-5).
   */
  private async rank(cycleId: Types.ObjectId): Promise<void> {
    await this.standingModel.deleteMany({ cycleId });
    await this.draftModel
      .aggregate([
        { $match: { cycleId } },
        {
          $lookup: {
            from: this.userModel.collection.collectionName,
            localField: 'userId',
            foreignField: '_id',
            pipeline: [{ $match: { status: UserStatus.ACTIVE } }, { $project: { _id: 1 } }],
            as: 'activeUser',
          },
        },
        { $match: { 'activeUser.0': { $exists: true } } },
        // A window numbers rows on one sort key only, so the two keys of
        // LEADERBOARD_SORT take one window each: where the points place the
        // row (1 + the drafts with more points), then its place among the
        // drafts with the same points, the older account first.
        {
          $setWindowFields: {
            sortBy: { totalPoints: LEADERBOARD_SORT.totalPoints },
            output: { pointsRank: { $rank: {} } },
          },
        },
        {
          $setWindowFields: {
            partitionBy: '$totalPoints',
            sortBy: { accountId: LEADERBOARD_SORT._id },
            output: { tieIndex: { $documentNumber: {} } },
          },
        },
        { $set: { rank: { $add: ['$pointsRank', '$tieIndex', -1] } } },
        {
          $project: {
            _id: 0,
            cycleId: 1,
            userId: 1,
            rank: 1,
            totalPoints: 1,
            totalBagsSaved: 1,
            winnerNoticePending: { $literal: false },
            winnerNotifiedAt: { $literal: null },
            winnerNoticeOutcome: { $literal: null },
            createdAt: '$$NOW',
          },
        },
        {
          $merge: {
            into: this.standingModel.collection.collectionName,
            on: ['cycleId', 'userId'],
            whenMatched: 'fail',
            whenNotMatched: 'insert',
          },
        },
      ])
      .allowDiskUse(true)
      .exec();
  }

  /** Lets the next run take the freeze at once. Never throws over the original error. */
  private async releaseFreeze(cycleId: Types.ObjectId, runId: string): Promise<void> {
    try {
      await this.cycleModel.updateOne(
        { _id: cycleId, 'standingsFreeze.runId': runId },
        { $set: { 'standingsFreeze.heartbeatAt': RELEASED } },
        { timestamps: false },
      );
    } catch (error) {
      this.logger.error(
        `Season ${cycleId.toHexString()}: freeze not released, resumable after the lease: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /** The drafts of a closed season. Its TTL clears them if this fails. */
  private async dropDrafts(cycleId: Types.ObjectId): Promise<void> {
    try {
      await this.draftModel.deleteMany({ cycleId });
    } catch (error) {
      this.logger.warn(
        `Season ${cycleId.toHexString()}: freeze drafts left for their TTL: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  /**
   * May this user claim a prize of a frozen season now? Only while the
   * account is ACTIVE and its loyalty account is switched on (owner,
   * 2026-10-26). A suspended, blocked, closed or anonymised account is
   * refused; restored inside the claim window, it can claim again.
   */
  async mayClaim(userId: string): Promise<boolean> {
    const id = new Types.ObjectId(userId);
    const [user, account] = await Promise.all([
      this.userModel.exists({ _id: id, status: UserStatus.ACTIVE }),
      this.loyaltyModel.exists({ userId: id, isActive: true }),
    ]);
    return user !== null && account !== null;
  }

  /**
   * The season's grand prize winners, best rank first: the first
   * `recipientCount` players in rank order whose bags in the season reach its
   * `minimumBags` (owner, 2026-10-26). A player short of it keeps their rank,
   * and the discount it earns, but is passed over: the prize goes to the next
   * qualified player. Fewer qualified players than slots means fewer winners;
   * nobody unqualified fills a slot.
   *
   * The one place every reader asks who won: the claim, the claim status, the
   * admin winners list, and the winner push, whose rows the close marks from
   * the same computation. Callers decide whether the season has a grand prize
   * at all (`hasGrandPrize`); this answers who would win it.
   *
   * - A season frozen since winners were stored: the winners its close
   *   decided (`VotingCycle.grandPrizeWinnerIds`), so they never move.
   * - A season frozen before that: worked out from its standings, bags
   *   counted up to its close.
   * - A season not frozen (in play, or closed before standings existed): the
   *   live leaderboard, ACTIVE accounts only as the close ranks them, bags
   *   counted up to `liveUntil`: its end date unless the caller asks for a
   *   later instant. A season in play counts to now (`SeasonProgressService`),
   *   since its close, which can come after the end date, counts to the close.
   */
  async winners(season: RankedSeason, liveUntil?: Date): Promise<VotingWinnerRow[]> {
    if (season.recipientCount <= 0) {
      return [];
    }
    if (!hasFrozenStandings(season)) {
      const live = await this.liveWinners(season, liveUntil ?? season.cycleEndDate);
      return live;
    }
    const cycleId = toObjectId(season._id);
    const stored = await this.storedWinners(cycleId);
    if (stored !== null) {
      return stored;
    }
    const worked = await this.qualifiedFrozen(
      cycleId,
      season,
      bagsCountedUntil(season, season.standingsFrozenAt as Date),
    );
    return worked;
  }

  /**
   * Decides a closing season's winners from the ranking just written and
   * marks them owed the winner push. Their user ids, best rank first, for the
   * close to store.
   */
  private async markWinners(
    cycleId: Types.ObjectId,
    season: Lease['season'],
    frozenAt: Date,
  ): Promise<Types.ObjectId[]> {
    if (season.recipientCount <= 0) {
      return [];
    }
    const winners = await this.qualifiedFrozen(cycleId, season, bagsCountedUntil(season, frozenAt));
    const ids = winners.map(w => new Types.ObjectId(w.userId));
    if (ids.length > 0) {
      await this.standingModel.updateMany(
        { cycleId, userId: { $in: ids } },
        { $set: { winnerNoticePending: true } },
      );
    }
    return ids;
  }

  /** The winners a close stored, or null for a season closed before they were stored. */
  private async storedWinners(cycleId: Types.ObjectId): Promise<VotingWinnerRow[] | null> {
    const cycle = await this.cycleModel
      .findById(cycleId)
      .select('+grandPrizeWinnerIds')
      .lean<{ grandPrizeWinnerIds?: Types.ObjectId[] }>();
    const ids = cycle?.grandPrizeWinnerIds;
    if (ids === undefined) {
      return null;
    }
    if (ids.length === 0) {
      return [];
    }
    const rows = await this.standingModel
      .find({ cycleId, userId: { $in: ids } })
      .sort({ rank: 1 })
      .select('userId rank totalPoints')
      .lean<{ userId: Types.ObjectId; rank: number; totalPoints: number }[]>();
    return rows.map(row => ({
      userId: row.userId.toString(),
      rank: row.rank,
      pointsSnapshot: row.totalPoints,
    }));
  }

  /**
   * The first `recipientCount` frozen ranks whose bags in the season, up to
   * `until`, reach the bar. Walks the ranks in order and stops at the last
   * winner, so it reads only as deep as the winners stand; a season where few
   * players reach the bar is read further, at the close.
   */
  private async qualifiedFrozen(
    cycleId: Types.ObjectId,
    season: Omit<RankedSeason, '_id' | 'standingsFrozenAt'>,
    until: Date,
  ): Promise<VotingWinnerRow[]> {
    const rows = await this.standingModel
      .aggregate<{ userId: Types.ObjectId; rank: number; totalPoints: number }>([
        { $match: { cycleId } },
        { $sort: { rank: 1 } },
        {
          $lookup: {
            from: this.loyaltyModel.collection.collectionName,
            localField: 'userId',
            foreignField: 'userId',
            pipeline: [{ $project: { _id: 0, bags: seasonBagsExpr(season, until) } }],
            as: 'season',
          },
        },
        { $match: { 'season.0.bags': { $gte: grandPrizeBagBar(season) } } },
        { $limit: season.recipientCount },
        { $project: { _id: 0, userId: 1, rank: 1, totalPoints: 1 } },
      ])
      .allowDiskUse(true)
      .exec();
    return rows.map(row => ({
      userId: row.userId.toString(),
      rank: row.rank,
      pointsSnapshot: row.totalPoints,
    }));
  }

  /** One user's frozen place in a closed season, or null if they were not ranked. */
  async standingOf(cycleId: unknown, userId: string): Promise<SeasonStandingRow | null> {
    const row = await this.standingModel
      .findOne({ cycleId: toObjectId(cycleId), userId: new Types.ObjectId(userId) })
      .select('rank totalPoints totalBagsSaved')
      .lean<SeasonStandingRow>();
    return row
      ? { rank: row.rank, totalPoints: row.totalPoints, totalBagsSaved: row.totalBagsSaved }
      : null;
  }

  /**
   * The bags one player saved in the season up to `until`, counted as the
   * winners are (`seasonBagsExpr`). 0 for a player with no loyalty account.
   */
  async bagsOf(userId: string, season: BagSeason, until: Date): Promise<number> {
    const [row] = await this.loyaltyModel
      .aggregate<{ bags: number }>([
        { $match: { userId: new Types.ObjectId(userId) } },
        { $project: { _id: 0, bags: seasonBagsExpr(season, until) } },
      ])
      .exec();
    return row?.bags ?? 0;
  }

  /**
   * The grand prize winners on the live leaderboard: a season not frozen.
   * See {@link winners}.
   *
   * The vote decides *what* the prize is; the leaderboard decides *who* gets
   * it. Ranked among the accounts with points (`PRIZE_RANKING_FILTER`) with
   * the `_id` tiebreak, so the winner set cannot change between two calls over
   * the same data, and a 0-point account never wins. A winner's rank is its
   * place on that leaderboard, players passed over included. Only an ACTIVE
   * account wins, as at the close (`rank`); looked up after the bag match,
   * so only the qualified rows pay for it.
   */
  private async liveWinners(season: RankedSeason, until: Date): Promise<VotingWinnerRow[]> {
    const rows = await this.loyaltyModel
      .aggregate<{ _id: Types.ObjectId; userId: Types.ObjectId; totalPoints: number }>([
        { $match: PRIZE_RANKING_FILTER },
        { $sort: LEADERBOARD_SORT },
        { $project: { userId: 1, totalPoints: 1, bags: seasonBagsExpr(season, until) } },
        { $match: { bags: { $gte: grandPrizeBagBar(season) } } },
        {
          $lookup: {
            from: this.userModel.collection.collectionName,
            localField: 'userId',
            foreignField: '_id',
            pipeline: [{ $match: { status: UserStatus.ACTIVE } }, { $project: { _id: 1 } }],
            as: 'activeUser',
          },
        },
        { $match: { 'activeUser.0': { $exists: true } } },
        { $limit: season.recipientCount },
      ])
      .exec();
    const ranked = await Promise.all(
      rows.map(async row => {
        const ahead = await this.loyaltyModel.countDocuments(outranking(row.totalPoints, row._id));
        return { userId: row.userId.toString(), rank: ahead + 1, pointsSnapshot: row.totalPoints };
      }),
    );
    return ranked;
  }
}
