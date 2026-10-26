import { randomUUID } from 'crypto';

import { UserStatus } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { type AnyBulkWriteOperation, type FilterQuery, Model, Types } from 'mongoose';

import {
  LEADERBOARD_SORT,
  PRIZE_RANKING_FILTER,
} from '../../loyalty/constants/leaderboard-ranking';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { User, type UserDocument } from '../../users/schemas/user.schema';
import {
  SeasonStandingDraft,
  type SeasonStandingDraftDocument,
} from '../schemas/season-standing-draft.schema';
import { SeasonStanding, type SeasonStandingDocument } from '../schemas/season-standing.schema';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';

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
export interface RankedSeason {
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
  /** The vote elected a prize: the first `recipientCount` ranks are owed the winner push. */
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

interface Lease {
  recipientCount: number;
  lastAccountId: Types.ObjectId | null;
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
   *    what it already read is kept.
   * 3. One aggregation ranks the drafts into `SeasonStanding`.
   * 4. One guarded write closes the season (`set`, `standingsFrozenAt`) and
   *    removes the freeze. Until then the season is still `from`, so no
   *    reader ever takes a half-written ranking for a final one.
   *
   * On a failure the freeze is released, so the next run resumes it at once.
   * Every step is idempotent (unique `(cycleId, userId)` on drafts and
   * standings, `$setOnInsert`, a ranking that keeps rows already written), so
   * a step repeated by a takeover changes nothing.
   *
   * The winners owed the "you won" push are marked on their rows when ranked,
   * before the close, so the obligation exists the moment the season reads
   * as closed. SeasonWinnerNotifier sends it.
   */
  async closeSeason(close: SeasonClose): Promise<VotingCycleDocument | null> {
    const cycleId = toObjectId(close.cycleId);
    const runId = randomUUID();
    const lease = await this.takeFreeze(cycleId, close, runId);
    if (lease === null) {
      return null;
    }
    try {
      const staged = await this.stage(cycleId, runId, lease.lastAccountId);
      if (!staged) {
        return null;
      }
      const noticeRanks = close.prizeElected ? Math.max(0, lease.recipientCount) : 0;
      await this.rank(cycleId, noticeRanks);
      const closed = await this.cycleModel.findOneAndUpdate(
        {
          _id: cycleId,
          status: close.from,
          ...close.still,
          'standingsFreeze.runId': runId,
        },
        { $set: { ...close.set, standingsFrozenAt: new Date() }, $unset: { standingsFreeze: 1 } },
        { new: true },
      );
      if (closed === null) {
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
   * Takes the season's freeze for this run: a new one (clearing what an
   * abandoned freeze left), or one whose holder died. Null when the season is
   * not in the state the close expects, or another run is freezing it.
   */
  private async takeFreeze(
    cycleId: Types.ObjectId,
    close: SeasonClose,
    runId: string,
  ): Promise<Lease | null> {
    const now = new Date();
    const season = { _id: cycleId, status: close.from, ...close.still };

    // No freeze for this close yet (none, or one started for another close:
    // an expiry overtaken by the goal being met). One run wins this write.
    const fresh = await this.cycleModel
      .findOneAndUpdate(
        { ...season, 'standingsFreeze.from': { $ne: close.from } },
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
        { new: true, projection: { recipientCount: 1 } },
      )
      .lean<{ recipientCount?: number }>();
    if (fresh !== null) {
      // The season is not closed, so nothing here is final: what an abandoned
      // freeze wrote is cleared before this one writes.
      await Promise.all([
        this.draftModel.deleteMany({ cycleId }),
        this.standingModel.deleteMany({ cycleId }),
      ]);
      return { recipientCount: fresh.recipientCount ?? 0, lastAccountId: null };
    }

    const takenOver = await this.cycleModel
      .findOneAndUpdate(
        {
          ...season,
          'standingsFreeze.from': close.from,
          'standingsFreeze.heartbeatAt': { $lte: new Date(now.getTime() - FREEZE_LEASE_MS) },
        },
        { $set: { 'standingsFreeze.runId': runId, 'standingsFreeze.heartbeatAt': now } },
        { new: true, projection: { recipientCount: 1, standingsFreeze: 1 } },
      )
      .lean<{
        recipientCount?: number;
        standingsFreeze?: { lastAccountId?: Types.ObjectId | null };
      }>();
    if (takenOver === null) {
      return null;
    }
    const lastAccountId = takenOver.standingsFreeze?.lastAccountId ?? null;
    this.logger.warn(
      `Season ${cycleId.toHexString()}: resuming its standings freeze after ${
        lastAccountId ? lastAccountId.toHexString() : 'the start'
      }`,
    );
    return { recipientCount: takenOver.recipientCount ?? 0, lastAccountId };
  }

  /**
   * Drafts every account that can be ranked, after `from` in `_id` order.
   * False when the freeze was taken over meanwhile: the other run finishes.
   *
   * Ranked: an active loyalty account with points (`PRIZE_RANKING_FILTER`: an
   * account with 0 points earns nothing) whose user is ACTIVE. A user closed,
   * suspended, blocked, anonymised or never verified at the close takes no
   * rank, so the ranks below move up (L1-7). `_id` order never moves, so no
   * account is skipped or read twice while points change.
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
   * Ranks the drafts into `SeasonStanding`, on the server: `LEADERBOARD_SORT`
   * (points, then the older account), 1-based. The first `noticeRanks` are
   * owed the winner push. Rows already written by an earlier run are kept: the
   * drafts do not change once read, so their ranks are the same.
   */
  private async rank(cycleId: Types.ObjectId, noticeRanks: number): Promise<void> {
    await this.draftModel
      .aggregate([
        { $match: { cycleId } },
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
            winnerNoticePending: { $lte: ['$rank', noticeRanks] },
            winnerNotifiedAt: { $literal: null },
            winnerNoticeOutcome: { $literal: null },
            createdAt: '$$NOW',
          },
        },
        {
          $merge: {
            into: this.standingModel.collection.collectionName,
            on: ['cycleId', 'userId'],
            whenMatched: 'keepExisting',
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
   * The season's prize winners: its first `recipientCount` ranks.
   *
   * Frozen standings when the season has them. A season closed before they
   * existed has no record of who stood where at its close, so it is still
   * ranked live, as it always was.
   */
  async winners(season: RankedSeason): Promise<VotingWinnerRow[]> {
    if (!hasFrozenStandings(season)) {
      const live = await this.liveWinners(season.recipientCount);
      return live;
    }
    const frozen = await this.frozenWinners(season._id, season.recipientCount);
    return frozen;
  }

  /** The first `recipientCount` frozen ranks of a closed season. */
  async frozenWinners(cycleId: unknown, recipientCount: number): Promise<VotingWinnerRow[]> {
    if (recipientCount <= 0) {
      return [];
    }
    const rows = await this.standingModel
      .find({ cycleId: toObjectId(cycleId), rank: { $lte: recipientCount } })
      .sort({ rank: 1 })
      .select('userId rank totalPoints')
      .lean<{ userId: Types.ObjectId; rank: number; totalPoints: number }[]>();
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
   * The top `recipientCount` of the live leaderboard. Only for a season closed
   * before standings were frozen; see {@link winners}.
   *
   * The vote decides *what* the prize is; the leaderboard decides *who* gets
   * it. Ranked among the accounts with points (`PRIZE_RANKING_FILTER`) with
   * the `_id` tiebreak, so the winner set cannot change between two calls over
   * the same data, and a 0-point account never wins.
   */
  async liveWinners(recipientCount: number): Promise<VotingWinnerRow[]> {
    if (recipientCount <= 0) {
      return [];
    }
    const rows = await this.loyaltyModel
      .find(PRIZE_RANKING_FILTER)
      .sort(LEADERBOARD_SORT)
      .limit(recipientCount)
      .select('userId totalPoints')
      .lean();
    return rows.map((row, idx) => ({
      userId: row.userId.toString(),
      rank: idx + 1,
      pointsSnapshot: row.totalPoints,
    }));
  }
}
