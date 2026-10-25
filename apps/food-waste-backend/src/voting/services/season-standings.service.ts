import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, Model, Types } from 'mongoose';

import {
  LEADERBOARD_SORT,
  PRIZE_RANKING_FILTER,
} from '../../loyalty/constants/leaderboard-ranking';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { SeasonStanding, type SeasonStandingDocument } from '../schemas/season-standing.schema';
import type { VotingCycleDocument } from '../schemas/voting-cycle.schema';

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
 * Rows per insert while freezing. Small enough that one batch is a cheap
 * write, large enough that a 100,000-account season is a hundred of them.
 */
export const FREEZE_BATCH_SIZE = 1000;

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

/**
 * The leaderboard of a closed season, frozen at its close.
 *
 * Who won a season, and the rank its discount is claimed at, must not move
 * once the season is over. `LoyaltyAccount.totalPoints` is never reset per
 * season and keeps moving, so ranking a closed season live meant a user
 * notified as a winner could later be refused, and one who was not could
 * claim. The close now freezes the ranking into `SeasonStanding`, in the same
 * transaction as the status change, and every reader of a closed season reads
 * that. The season in play stays live.
 */
@Injectable()
export class SeasonStandingsService {
  constructor(
    @InjectModel(SeasonStanding.name)
    private readonly standingModel: Model<SeasonStandingDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
  ) {}

  /**
   * Closes a season and freezes its leaderboard, both or neither.
   *
   * `close` is the guarded status write that ends the season (it must set
   * `standingsFrozenAt` and use the session). It returns null when the season
   * was not in the state it expects, which is how a second closer (another
   * PM2 worker, the cron racing an admin) learns it lost: nothing is frozen
   * for it. When two closers do overlap, MongoDB aborts one on the write
   * conflict over the cycle document and `withTransaction` reruns it, and on
   * the rerun its guard no longer matches. The unique `(cycleId, userId)` and
   * `(cycleId, rank)` indexes hold even if a guard were ever wrong.
   *
   * So a season is never closed without its standings, and never frozen twice.
   *
   * The winners owed the "you won" push are marked on their rows in the same
   * transaction (`winnerNoticeRanks`), so the obligation commits with the
   * close or not at all, and nothing that happens after the commit can lose
   * it. SeasonWinnerNotifier sends it.
   */
  async closeSeason(
    close: (session: ClientSession) => Promise<VotingCycleDocument | null>,
  ): Promise<VotingCycleDocument | null> {
    const session = await this.standingModel.db.startSession();
    let closed: VotingCycleDocument | null = null;
    try {
      await session.withTransaction(async () => {
        // Reset on every attempt: a retried transaction starts from nothing.
        closed = null;
        const result = await close(session);
        if (result === null) {
          return;
        }
        await this.freeze(toObjectId(result._id), session, winnerNoticeRanks(result));
        closed = result;
      });
    } finally {
      await session.endSession();
    }
    return closed;
  }

  /**
   * Writes one row per account that can win a prize, ranked as the live
   * leaderboard ranks them: `PRIZE_RANKING_FILTER` (active, with points: an
   * account with 0 points earns nothing, so it is not ranked and has no row),
   * `LEADERBOARD_SORT` (points, then the older account on a tie). 0-point
   * accounts sort last, so every rank written is the one the public
   * leaderboard showed at the close. Served by the
   * `{ isActive, totalPoints, _id }` index, streamed in batches. The first
   * `noticeRanks` rows are marked owed the winner push.
   */
  private async freeze(
    cycleId: Types.ObjectId,
    session: ClientSession,
    noticeRanks: number,
  ): Promise<void> {
    const cursor = this.loyaltyModel
      .find(PRIZE_RANKING_FILTER)
      .sort(LEADERBOARD_SORT)
      .select('userId totalPoints totalBagsSaved')
      .session(session)
      .lean<{ userId: Types.ObjectId; totalPoints?: number; totalBagsSaved?: number }[]>()
      .cursor();

    let rank = 0;
    let batch: SeasonStanding[] = [];
    for await (const account of cursor) {
      rank += 1;
      batch.push({
        cycleId,
        userId: account.userId,
        rank,
        totalPoints: account.totalPoints ?? 0,
        totalBagsSaved: account.totalBagsSaved ?? 0,
        winnerNoticePending: rank <= noticeRanks,
      });
      if (batch.length === FREEZE_BATCH_SIZE) {
        await this.standingModel.insertMany(batch, { session, ordered: true });
        batch = [];
      }
    }
    if (batch.length > 0) {
      await this.standingModel.insertMany(batch, { session, ordered: true });
    }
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
