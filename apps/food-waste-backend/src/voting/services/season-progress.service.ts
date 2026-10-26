import { CycleStatus, DEFAULT_SEASON_DISCOUNT_PERCENT } from '@foodwaste/shared';
import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';

import { CacheService } from '../../common/services/cache.service';
import { outranking } from '../../loyalty/constants/leaderboard-ranking';
import {
  LoyaltyAccount,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import { VotingCycle, type VotingCycleDocument } from '../schemas/voting-cycle.schema';
import { grandPrizeBagBar, winsOnceQualified } from '../utils/season-bags.util';

import {
  type RankedSeason,
  SeasonStandingsService,
  type VotingWinnerRow,
} from './season-standings.service';

/** How long the live winners outlive the refresh that wrote them (every 5 minutes). */
const LIVE_WINNERS_TTL_SECONDS = 30 * 60;

/** One global value per season: never a viewer's id in it. */
const liveWinnersKey = (cycleId: string): string => `season:live-winners:${cycleId}`;

/**
 * The statuses of a season still in play: bags still count toward its bar
 * until it closes, the ballot open or being tallied included.
 */
const IN_PLAY = [CycleStatus.ACTIVE, CycleStatus.BALLOT_OPEN, CycleStatus.TALLYING];

/** The fields of the live season the progress and the winners read. */
const LIVE_SEASON_FIELDS =
  'cycleStartDate cycleEndDate minimumBags recipientCount discountPercent standingsFrozenAt';

type LiveSeason = RankedSeason & {
  _id: Types.ObjectId;
  /** Absent on a season stored before the field: `lean()` skips the schema default. */
  discountPercent?: number;
};

/**
 * The live winners as a refresh computed them, with the season's rule they
 * were computed under: a reader whose season has a different rule since (the
 * admin changed the bar or the number of winners) treats them as unknown.
 */
interface CachedLiveWinners {
  minimumBags: number;
  recipientCount: number;
  cycleStartDate: string;
  cycleEndDate: string;
  winners: VotingWinnerRow[];
}

/** The caller's race for the grand prize in the season in play. */
export interface SeasonProgress {
  cycleId: string;
  startsAt: Date;
  endsAt: Date;
  minimumBags: number;
  recipientCount: number;
  discountPercent: number;
  bagsThisSeason: number;
  /** Bags still missing to reach `minimumBags`; 0 once qualified. */
  bagsToQualify: number;
  qualified: boolean;
  /** Place on the prize ranking, or null with no points yet. */
  rank: number | null;
  /** One of the players who would win the grand prize if the season closed now. */
  prizeNow: boolean;
  /**
   * Would win once `minimumBags` is reached, from the current rank (see
   * `winsOnceQualified`). Null while the winners are not known yet.
   */
  winsOnceQualified: boolean | null;
  /** The "spot locked in" sheet was shown for this season already. */
  lockedInSeen: boolean;
}

/**
 * The live side of the grand prize rule (owner, 2026-10-26: concept D "Lock
 * in your spot"): who would win now, shown as a chip on the leaderboard, and
 * each player's own progress toward the season's bag bar.
 *
 * Who would win is `SeasonStandingsService.winners`, the one computation the
 * close uses too, never run on a request: on a season where few players
 * qualify it walks the whole ranking (about 30 s at 475k accounts). A cron
 * (`refreshLiveWinners`, every 5 minutes) stores it in Redis as one global
 * value per season; readers take it, or nothing while it is missing.
 */
@Injectable()
export class SeasonProgressService {
  constructor(
    @InjectModel(VotingCycle.name) private readonly cycleModel: Model<VotingCycleDocument>,
    @InjectModel(LoyaltyAccount.name)
    private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    private readonly standings: SeasonStandingsService,
    private readonly cache: CacheService,
  ) {}

  /** The season in play and not closed yet, or null. */
  async liveSeason(): Promise<LiveSeason | null> {
    const season = await this.cycleModel
      .findOne({ isLive: true, standingsFrozenAt: null, status: { $in: IN_PLAY } })
      .select(LIVE_SEASON_FIELDS)
      .lean<LiveSeason>();
    return season;
  }

  /**
   * Computes who would win the live season's grand prize now and stores it.
   * Returns how many would, or null with no season in play.
   */
  async refreshLiveWinners(): Promise<number | null> {
    const season = await this.liveSeason();
    if (!season) {
      return null;
    }
    // Bags count to the close, which can come after the end date: to now while in play.
    const winners = await this.standings.winners(season, new Date());
    const value: CachedLiveWinners = { ...ruleOf(season), winners };
    await this.cache.set(liveWinnersKey(season._id.toString()), value, LIVE_WINNERS_TTL_SECONDS);
    return winners.length;
  }

  /** The live season's would-be winners as last refreshed, or null when not known. */
  async cachedWinners(season: LiveSeason): Promise<VotingWinnerRow[] | null> {
    const cached = await this.cache.get<CachedLiveWinners>(liveWinnersKey(season._id.toString()));
    if (!cached) {
      return null;
    }
    const rule = ruleOf(season);
    const sameRule =
      cached.minimumBags === rule.minimumBags &&
      cached.recipientCount === rule.recipientCount &&
      cached.cycleStartDate === rule.cycleStartDate &&
      cached.cycleEndDate === rule.cycleEndDate;
    return sameRule ? cached.winners : null;
  }

  /**
   * The user ids that would win the grand prize now, for the leaderboard's
   * chips. Empty with no season in play, or while the winners are not known.
   */
  async prizeNowIds(): Promise<ReadonlySet<string>> {
    const season = await this.liveSeason();
    const winners = season ? await this.cachedWinners(season) : null;
    return new Set((winners ?? []).map(w => w.userId));
  }

  /**
   * Marks the leaderboard rows that would win the live season's grand prize
   * now (`prizeNow`), on a copy: a cached page is never changed.
   */
  async markPrizeNow<E extends { userId: string; prizeNow: boolean }>(page: {
    entries: E[];
    currentUserEntry?: E | null;
  }): Promise<{ entries: E[]; currentUserEntry?: E | null }> {
    const winners = await this.prizeNowIds();
    if (winners.size === 0) {
      return page;
    }
    const mark = (entry: E): E => ({ ...entry, prizeNow: winners.has(entry.userId) });
    return {
      ...page,
      entries: page.entries.map(mark),
      ...(page.currentUserEntry ? { currentUserEntry: mark(page.currentUserEntry) } : {}),
    };
  }

  /** The caller's progress in the season in play, or null with none. */
  async progressOf(userId: string): Promise<SeasonProgress | null> {
    const season = await this.liveSeason();
    if (!season) {
      return null;
    }
    const userObjectId = new Types.ObjectId(userId);
    const [bags, account, winners] = await Promise.all([
      this.standings.bagsOf(userId, season, new Date()),
      this.loyaltyModel
        .findOne({ userId: userObjectId })
        .select('_id totalPoints isActive seasonLockedInSeenCycleId')
        .lean<{
          _id: Types.ObjectId;
          totalPoints?: number;
          isActive?: boolean;
          seasonLockedInSeenCycleId?: Types.ObjectId | null;
        }>(),
      this.cachedWinners(season),
    ]);

    // Ranked as the prize ranks (`PRIZE_RANKING_FILTER`): an active account with points.
    const points = account?.isActive ? (account.totalPoints ?? 0) : 0;
    const rank =
      account && points > 0
        ? (await this.loyaltyModel.countDocuments(outranking(points, account._id))) + 1
        : null;

    const minimumBags = grandPrizeBagBar(season);
    const player = { userId, rank: rank ?? 0 };
    const prizeNow = rank !== null && (winners ?? []).some(w => w.userId === userId);
    const winsOnce =
      rank === null
        ? false
        : winners === null
          ? null
          : winsOnceQualified(winners, season.recipientCount, player);

    return {
      cycleId: season._id.toString(),
      startsAt: season.cycleStartDate,
      endsAt: season.cycleEndDate,
      minimumBags,
      recipientCount: season.recipientCount,
      discountPercent: season.discountPercent ?? DEFAULT_SEASON_DISCOUNT_PERCENT,
      bagsThisSeason: bags,
      bagsToQualify: Math.max(0, minimumBags - bags),
      qualified: bags >= minimumBags,
      rank,
      prizeNow,
      winsOnceQualified: winsOnce,
      lockedInSeen: account?.seasonLockedInSeenCycleId?.equals(season._id) ?? false,
    };
  }

  /**
   * Records that the caller has seen the "spot locked in" sheet of season
   * `cycleId`. Nothing when that season is no longer the one in play: a
   * season that changed while the sheet was open must not mark the next one.
   */
  async markLockedInSeen(userId: string, cycleId: string): Promise<void> {
    const season = await this.liveSeason();
    if (season?._id.toString() !== cycleId) {
      return;
    }
    await this.loyaltyModel.updateOne(
      { userId: new Types.ObjectId(userId) },
      { $set: { seasonLockedInSeenCycleId: season._id } },
    );
  }
}

const ruleOf = (season: LiveSeason): Omit<CachedLiveWinners, 'winners'> => ({
  minimumBags: grandPrizeBagBar(season),
  recipientCount: season.recipientCount,
  cycleStartDate: new Date(season.cycleStartDate).toISOString(),
  cycleEndDate: new Date(season.cycleEndDate).toISOString(),
});
