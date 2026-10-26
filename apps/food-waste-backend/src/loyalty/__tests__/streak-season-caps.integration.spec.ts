/**
 * Streak caps reset per season, against a real MongoDB replica set.
 *
 * Owner decision 2026-10-24 ("per season, same totals"): the login-streak cap
 * and the purchase-streak bonus reset when a new season (`VotingCycle`)
 * starts, not on the 1st of each UTC month. Up to 120 login-streak points and
 * up to 6 purchase-streak bonuses per season. The earning rules do not change:
 * +2 pts/day on streak days 1-10; 10 pts for 15 bags inside 15 days.
 *
 * What is pinned here, each at the boundary where it can break:
 * - the cap values (120, 6) and that a calendar month no longer caps anything;
 * - the reset, one second before and one second after a `cycleStartDate`,
 *   between two seasons, and with no season at all;
 * - a purchase-streak bonus restarts the 15-day window, so the 16th bag does
 *   not pay again;
 * - the first touch after deploy counts what the ledger already holds for the
 *   season, coded rows and the older rows that only carry English text;
 * - two pickups at the same moment pay one bonus.
 *
 * The clock is frozen on `Date` only; the driver's timers stay real.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Schema, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderCompletedEvent } from '../../common/events';
import type { MonthlyBagGoalService } from '../../community-goal/community-goal.service';
import type { DonationsService } from '../../donations/donations.service';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import type { OrderDocument } from '../../orders/schemas/order.schema';
import type { VotingService } from '../../voting/voting.service';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import { OrderEventsListener } from '../listeners/order-events.listener';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GamificationService } from '../services/gamification.service';
import type { LeaderboardNotificationService } from '../services/leaderboard-notification.service';

const MONGO_URI = requireMongoTestUri();
const SECOND_MS = 1000;
const HOUR_MS = 60 * 60 * SECOND_MS;
const DAY_MS = 24 * HOUR_MS;

/** The owner's numbers, as literals: they are the contract, not an echo of the constants. */
const LOGIN_CAP = 120;
const PURCHASE_CAP = 6;

const S1_START = new Date('2026-04-01T00:00:00.000Z');
const S2_START = new Date('2026-10-01T00:00:00.000Z');
const S2_END = new Date('2027-04-01T00:00:00.000Z');

/** A stored document, read as data: the spec must compile against the old schema too. */
type Row = Record<string, unknown>;
type Stats = Record<string, Record<string, unknown>>;
type GamificationCtor = new (...args: unknown[]) => GamificationService;
/** `updatePurchaseStreak` with the pickup's completion time, widened so the spec also runs on HEAD. */
type PurchaseAt = (
  userId: string,
  bags: number,
  completedAt?: Date,
) => Promise<{ completed: boolean; pointsAwarded: number }>;
/** A Mongoose query, as far as staging needs it. */
interface StagedQuery {
  exec: () => Promise<unknown>;
}

function freezeAt(at: Date): void {
  jest.useFakeTimers({
    now: at,
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'nextTick',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
}

const moveTo = (at: Date): void => {
  jest.setSystemTime(at);
};

const later = (ms: number): Date => new Date(Date.now() + ms);

/** A login-streak ledger row as `addPoints` writes it, or as rows before reason codes were. */
function loginRow(at: Date, opts: { legacy?: boolean; amount?: number } = {}): Row {
  return {
    amount: opts.amount ?? 2,
    type: 'earned',
    reason: 'Daily login streak - Day 3',
    ...(opts.legacy === true ? {} : { reasonCode: 'DAILY_LOGIN_STREAK', reasonParams: { day: 3 } }),
    createdAt: at,
    expiresAt: new Date(at.getTime() + 365 * DAY_MS),
  };
}

function purchaseRow(at: Date, bags: number, opts: { legacy?: boolean } = {}): Row {
  return {
    amount: 10,
    type: 'earned',
    reason: `Purchase streak completed: ${bags} bags in 15 days`,
    ...(opts.legacy === true
      ? {}
      : { reasonCode: 'PURCHASE_STREAK', reasonParams: { bags, days: 15 } }),
    createdAt: at,
    expiresAt: new Date(at.getTime() + 365 * DAY_MS),
  };
}

/**
 * An open window, two days old. The old monthly fields say "this month,
 * no bonus yet", so the code before this change would neither reset the
 * window nor refuse the bonus: every case below is decided by the season.
 */
const openWindow = (now: Date, bags: number, fields: Row = {}): Row => ({
  bagsThisPeriod: bags,
  periodStartDate: new Date(now.getTime() - 2 * DAY_MS),
  completedThisMonth: false,
  monthlyResetDate: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
  totalStreaksCompleted: 0,
  ...fields,
});

/** `count` rows, one a day from `from`. */
function rowsFrom(from: Date, count: number, make: (at: Date) => Row): Row[] {
  return Array.from({ length: count }, (_, i) => make(new Date(from.getTime() + i * DAY_MS)));
}

describe('Streak caps per season - against a real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let cycles: Model<VotingCycleDocument>;
  let gamification: GamificationService;
  let loyalty: LoyaltyService;
  let cycleNumber = 0;

  /** A raw document, so an account can carry the shape stored before this change. */
  const accountWith = async (fields: Row): Promise<string> => {
    const userId = new Types.ObjectId();
    await accounts.collection.insertOne({
      userId,
      totalPoints: 0,
      availablePoints: 0,
      lifetimePointsEarned: 0,
      totalOrdersCount: 0,
      totalBagsSaved: 0,
      currentTier: 'Bronze',
      badges: [],
      pointsHistory: [],
      isActive: true,
      joinedAt: new Date('2026-01-01T00:00:00.000Z'),
      ...fields,
    });
    return userId.toHexString();
  };

  const stored = async (userId: string): Promise<Row> => {
    const doc = await accounts.collection.findOne({ userId: new Types.ObjectId(userId) });
    return (doc ?? {}) as Row;
  };

  const loginStreakOf = async (userId: string): Promise<Row> =>
    ((await stored(userId))['loginStreak'] ?? {}) as Row;

  const purchaseStreakOf = async (userId: string): Promise<Row> =>
    ((await stored(userId))['purchaseStreak'] ?? {}) as Row;

  const rowsWithCode = async (userId: string, code: string): Promise<Row[]> => {
    const history = ((await stored(userId))['pointsHistory'] ?? []) as Row[];
    return history.filter(r => r['reasonCode'] === code);
  };

  const season = async (start: Date, end: Date, status: string): Promise<Types.ObjectId> => {
    cycleNumber += 1;
    const cycle = await cycles.create({
      name: `Season ${cycleNumber}`,
      cycleStartDate: start,
      cycleEndDate: end,
      cycleNumber,
      status,
      prizes: [],
    });
    return cycle._id as Types.ObjectId;
  };

  const login = async (userId: string): Promise<number> => {
    const result = await gamification.recordDailyLogin(userId);
    return result.pointsAwarded;
  };

  const pickup = async (userId: string, bags: number): Promise<boolean> => {
    const result = await gamification.updatePurchaseStreak(userId, bags);
    return result.completed;
  };

  const pickupAt = async (userId: string, bags: number, completedAt: Date): Promise<boolean> => {
    const purchaseAt = gamification.updatePurchaseStreak.bind(
      gamification,
    ) as unknown as PurchaseAt;
    const result = await purchaseAt(userId, bags, completedAt);
    return result.completed;
  };

  const loggerOf = (service: GamificationService): Logger =>
    (service as unknown as { logger: Logger }).logger;

  /**
   * Lands `competing` on the real database just before this request's bonus
   * claim (the update that increments `completionsThisSeason`), the way a
   * concurrent pickup would. Returns whether the claim was reached.
   */
  const stageBeforeClaim = (userId: string, competing: Row): (() => boolean) => {
    const real = accounts.findOneAndUpdate.bind(accounts) as unknown as (
      ...args: unknown[]
    ) => StagedQuery;
    let staged = false;
    jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $inc?: Row },
      options: unknown,
    ) => {
      const query = real(filter, update, options);
      if (!staged && update.$inc?.['purchaseStreak.completionsThisSeason'] !== undefined) {
        staged = true;
        const exec = query.exec.bind(query);
        query.exec = async () => {
          await accounts.collection.updateOne(
            { userId: new Types.ObjectId(userId) },
            { $set: competing },
          );
          const result = await exec();
          return result;
        };
      }
      return query;
    }) as never);
    return () => staged;
  };

  /**
   * The credit of a `code` award fails at the database, `times` times: the
   * write that pushes its ledger row throws, whichever service makes it.
   * Returns how many writes failed.
   */
  const failCreditOf = (code: string, times = 1): (() => number) => {
    const real = accounts.findOneAndUpdate.bind(accounts) as unknown as (
      ...args: unknown[]
    ) => unknown;
    let failed = 0;
    jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $push?: { pointsHistory?: Row } },
      options: unknown,
    ) => {
      if (failed < times && update.$push?.pointsHistory?.['reasonCode'] === code) {
        failed += 1;
        throw new Error('ledger unavailable');
      }
      return real(filter, update, options);
    }) as never);
    return () => failed;
  };

  const statsOf = async (userId: string): Promise<Stats> =>
    (await gamification.getGamificationStats(userId)) as unknown as Stats;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `streak_season_caps_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    accounts = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    cycles = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    await accounts.init();
    await cycles.init();
  }, 60_000);

  beforeEach(async () => {
    await accounts.deleteMany({});
    await cycles.deleteMany({});

    loyalty = new LoyaltyService(
      accounts,
      {} as unknown as Model<OrderDocument>,
      {} as unknown as DonationsService,
      {} as unknown as LeaderboardCacheService,
      {} as unknown as LeaderboardNotificationService,
    );
    // Built through a widened constructor so this spec also compiles, and
    // runs, against the service before the season model was injected.
    gamification = new (GamificationService as unknown as GamificationCtor)(
      accounts,
      {},
      {},
      loyalty,
      {},
      cycles,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.useRealTimers();
  });

  afterAll(async () => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    await connection.dropDatabase();
    await connection.close();
  });

  // ===========================================================================
  // LOGIN STREAK
  // ===========================================================================

  describe('login streak', () => {
    /** Streak day 4 tomorrow: inside the 10 paying days. */
    const onDay3 = (now: Date): Row => ({
      currentStreak: 3,
      longestStreak: 3,
      lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
    });

    it('pays past 20 points in one calendar month: the month no longer caps it', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          ...onDay3(now),
          // The month's old counter is full; the season has room.
          pointsEarnedThisMonth: 20,
          monthlyResetDate: new Date('2026-12-01T00:00:00.000Z'),
          pointsEarnedThisSeason: 20,
          seasonStartDate: S2_START,
        },
        pointsHistory: rowsFrom(new Date('2026-12-01T09:00:00.000Z'), 10, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: 22 });
    });

    it('pays up to 120 points in a season, then nothing until the next season', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: { ...onDay3(now), pointsEarnedThisSeason: 118, seasonStartDate: S2_START },
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 59, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: LOGIN_CAP });

      moveTo(later(25 * HOUR_MS));
      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: LOGIN_CAP });
    });

    it('is still capped one second before the next season starts', async () => {
      const now = new Date(S2_START.getTime() - SECOND_MS);
      freezeAt(now);
      await season(S1_START, S2_START, 'ACTIVE');
      await season(S2_START, S2_END, 'DRAFT');
      const userId = await accountWith({
        loginStreak: {
          ...onDay3(now),
          pointsEarnedThisSeason: LOGIN_CAP,
          seasonStartDate: S1_START,
        },
        pointsHistory: rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 60, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: LOGIN_CAP,
        seasonStartDate: S1_START,
      });
    });

    it('resets one second after the next season starts', async () => {
      const now = new Date(S2_START.getTime() + SECOND_MS);
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          ...onDay3(now),
          pointsEarnedThisSeason: LOGIN_CAP,
          seasonStartDate: S1_START,
        },
        pointsHistory: rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 60, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: 2,
        seasonStartDate: S2_START,
      });
    });

    it('between two seasons the last one keeps counting, and resets when the next starts', async () => {
      const now = new Date('2026-10-20T10:00:00.000Z');
      freezeAt(now);
      await season(S1_START, S2_START, 'EXPIRED');
      const userId = await accountWith({
        loginStreak: {
          ...onDay3(now),
          pointsEarnedThisSeason: LOGIN_CAP,
          seasonStartDate: S1_START,
        },
        pointsHistory: rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 60, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(0);

      const nextStart = new Date('2026-11-01T00:00:00.000Z');
      await season(nextStart, new Date('2027-05-01T00:00:00.000Z'), 'ACTIVE');
      moveTo(new Date(nextStart.getTime() + SECOND_MS));
      // The streak broke during the 12 days; day 1 of a new one still pays.
      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: 2,
        seasonStartDate: nextStart,
      });
    });

    // Mutation: `newStreak <= 10` becomes `< 10` or `<= 11`.
    it('pays on streak days 9 and 10, and nothing on day 11', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 8,
          longestStreak: 8,
          lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
        },
      });

      expect(await login(userId)).toBe(2);
      moveTo(later(25 * HOUR_MS));
      expect(await login(userId)).toBe(2);
      moveTo(later(25 * HOUR_MS));
      expect(await login(userId)).toBe(0);

      expect(await loginStreakOf(userId)).toMatchObject({
        currentStreak: 11,
        pointsEarnedThisSeason: 4,
      });
      expect(await rowsWithCode(userId, 'DAILY_LOGIN_STREAK')).toHaveLength(2);
    });

    // Mutation: the season lookup accepts only ACTIVE (or a list that leaves
    // out the ballot statuses), so a season in its ballot keeps the previous
    // season's spent cap.
    it.each(['BALLOT_OPEN', 'TALLYING'])(
      'a season in %s is the current season: the cap restarts in it',
      async status => {
        const now = new Date('2026-12-15T10:00:00.000Z');
        freezeAt(now);
        await season(S1_START, S2_START, 'EXPIRED');
        await season(S2_START, S2_END, status);
        const userId = await accountWith({
          loginStreak: {
            ...onDay3(now),
            pointsEarnedThisSeason: LOGIN_CAP,
            seasonStartDate: S1_START,
          },
          pointsHistory: rowsFrom(new Date('2026-04-02T09:00:00.000Z'), 60, at => loginRow(at)),
        });

        expect(await login(userId)).toBe(2);
        expect(await loginStreakOf(userId)).toMatchObject({
          pointsEarnedThisSeason: 2,
          seasonStartDate: S2_START,
        });
      },
    );

    it('a season that ended is still the season, whatever its status', async () => {
      const now = new Date('2026-10-20T10:00:00.000Z');
      freezeAt(now);
      await season(new Date('2025-10-01T00:00:00.000Z'), S1_START, 'ARCHIVED');
      await season(S1_START, S2_START, 'EXPIRED');
      const userId = await accountWith({
        loginStreak: { ...onDay3(now), pointsEarnedThisSeason: 60, seasonStartDate: S1_START },
        pointsHistory: [
          // The season before: 80 points that must not count against this one.
          ...rowsFrom(new Date('2026-01-01T09:00:00.000Z'), 40, at => loginRow(at)),
          ...rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 30, at => loginRow(at)),
        ],
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: 62,
        seasonStartDate: S1_START,
      });
    });

    it('with no season at all, never resets: the whole ledger counts', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      const capped = await accountWith({
        loginStreak: { ...onDay3(now), pointsEarnedThisMonth: 0 },
        pointsHistory: rowsFrom(new Date('2026-01-10T09:00:00.000Z'), 60, at => loginRow(at)),
      });
      const room = await accountWith({
        loginStreak: { ...onDay3(now), pointsEarnedThisMonth: 0 },
        pointsHistory: rowsFrom(new Date('2026-01-10T09:00:00.000Z'), 59, at => loginRow(at)),
      });

      expect(await login(capped)).toBe(0);
      expect(await login(room)).toBe(2);
      expect(await loginStreakOf(room)).toMatchObject({ pointsEarnedThisSeason: LOGIN_CAP });
    });

    it('first touch after deploy counts the season from the ledger, coded and legacy rows', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        // The shape stored before this change: a monthly counter only.
        loginStreak: {
          ...onDay3(now),
          pointsEarnedThisMonth: 4,
          monthlyResetDate: new Date('2026-12-01T00:00:00.000Z'),
        },
        pointsHistory: [
          // Previous season: never counts.
          ...rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 30, at => loginRow(at)),
          // This season: 50 coded rows and 9 written before reason codes = 118.
          ...rowsFrom(new Date('2026-10-01T09:00:00.000Z'), 50, at => loginRow(at)),
          ...rowsFrom(new Date('2026-11-25T09:00:00.000Z'), 9, at =>
            loginRow(at, { legacy: true }),
          ),
          // An admin adjustment with the same words is not a streak award.
          {
            ...loginRow(new Date('2026-12-05T09:00:00.000Z')),
            amount: 50,
            reasonCode: 'ADMIN_ADJUSTMENT',
          },
        ],
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: LOGIN_CAP,
        seasonStartDate: S2_START,
      });

      moveTo(later(25 * HOUR_MS));
      expect(await login(userId)).toBe(0);
    });

    // Passes on the unpatched service too: the 24h compare-and-set already
    // existed. It guards that the new season write kept that guard.
    it('two logins at the same moment pay once (regression guard: the 24h guard predates the season caps)', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({ loginStreak: onDay3(now) });

      const paid = await Promise.all([login(userId), login(userId), login(userId)]);

      expect(paid.reduce((a, b) => a + b, 0)).toBe(2);
      expect(await rowsWithCode(userId, 'DAILY_LOGIN_STREAK')).toHaveLength(1);
    });
  });

  // ===========================================================================
  // PURCHASE STREAK
  // ===========================================================================

  describe('purchase streak', () => {
    it('a bonus restarts the 15-day window: the 16th bag does not pay again', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 1)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 0,
        periodStartDate: now,
        completionsThisSeason: 1,
        totalStreaksCompleted: 1,
      });

      moveTo(later(HOUR_MS));
      expect(await pickup(userId, 1)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({ bagsThisPeriod: 1 });
    });

    it('pays a second bonus in the same calendar month', async () => {
      const now = new Date('2026-12-03T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 1)).toBe(true);
      moveTo(new Date('2026-12-10T10:00:00.000Z'));
      expect(await pickup(userId, 15)).toBe(true);

      expect(await purchaseStreakOf(userId)).toMatchObject({ completionsThisSeason: 2 });
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(2);
    });

    it('stops at 6 bonuses a season', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const fifth = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 5,
          seasonStartDate: S2_START,
        }),
      });
      const sixth = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(fifth, 1)).toBe(true);
      expect(await purchaseStreakOf(fifth)).toMatchObject({ completionsThisSeason: PURCHASE_CAP });

      expect(await pickup(sixth, 1)).toBe(false);
      expect(await purchaseStreakOf(sixth)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        bagsThisPeriod: 15,
      });
      expect(await rowsWithCode(sixth, 'PURCHASE_STREAK')).toHaveLength(0);
    });

    it('is still capped one second before the next season starts', async () => {
      const now = new Date(S2_START.getTime() - SECOND_MS);
      freezeAt(now);
      await season(S1_START, S2_START, 'ACTIVE');
      await season(S2_START, S2_END, 'DRAFT');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S1_START,
        }),
      });

      expect(await pickup(userId, 1)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({ seasonStartDate: S1_START });
    });

    it('resets one second after the next season starts, window included', async () => {
      const now = new Date(S2_START.getTime() + SECOND_MS);
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 10, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S1_START,
        }),
      });

      // The 10 bags were saved in the previous season: the new season's
      // window starts empty, so 5 more do not reach 15.
      expect(await pickup(userId, 5)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 5,
        completionsThisSeason: 0,
        seasonStartDate: S2_START,
      });

      expect(await pickup(userId, 10)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({ completionsThisSeason: 1 });
    });

    it('between two seasons the last one keeps counting', async () => {
      const now = new Date('2026-10-20T10:00:00.000Z');
      freezeAt(now);
      await season(S1_START, S2_START, 'EXPIRED');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S1_START,
        }),
      });

      expect(await pickup(userId, 1)).toBe(false);
    });

    it('with no season at all, never resets: the whole ledger counts', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, { completedThisMonth: false }),
        pointsHistory: rowsFrom(new Date('2026-02-01T09:00:00.000Z'), PURCHASE_CAP, at =>
          purchaseRow(at, 15),
        ),
      });

      expect(await pickup(userId, 1)).toBe(false);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(PURCHASE_CAP);
    });

    it('first touch after deploy counts the season from the ledger and restarts the window at the last bonus', async () => {
      const now = new Date('2026-11-12T10:00:00.000Z');
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        // The old shape: this month's bonus paid on Nov 10 at 15 bags, and the
        // window kept growing past it, as the monthly rule allowed.
        purchaseStreak: {
          bagsThisPeriod: 20,
          periodStartDate: new Date('2026-11-05T10:00:00.000Z'),
          completedThisMonth: true,
          monthlyResetDate: new Date('2026-11-01T00:00:00.000Z'),
          totalStreaksCompleted: 7,
        },
        pointsHistory: [
          purchaseRow(new Date('2026-05-03T09:00:00.000Z'), 15),
          purchaseRow(new Date('2026-08-03T09:00:00.000Z'), 15, { legacy: true }),
          purchaseRow(new Date('2026-10-03T09:00:00.000Z'), 15),
          purchaseRow(new Date('2026-10-08T09:00:00.000Z'), 16, { legacy: true }),
          purchaseRow(new Date('2026-10-20T09:00:00.000Z'), 15),
          purchaseRow(new Date('2026-10-25T09:00:00.000Z'), 16, { legacy: true }),
          purchaseRow(new Date('2026-11-10T09:00:00.000Z'), 15),
        ],
      });

      // 5 bags after the Nov 10 bonus + 9 = 14: not yet.
      expect(await pickup(userId, 9)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 14,
        periodStartDate: new Date('2026-11-10T09:00:00.000Z'),
        completionsThisSeason: 5,
        seasonStartDate: S2_START,
      });

      expect(await pickup(userId, 1)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        totalStreaksCompleted: 8,
      });

      // The season's sixth: nothing more until the next season.
      expect(await pickup(userId, 15)).toBe(false);
    });

    it('first touch after deploy reads the bags of a legacy bonus from its text', async () => {
      const now = new Date('2026-11-12T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: {
          bagsThisPeriod: 22,
          periodStartDate: new Date('2026-11-05T10:00:00.000Z'),
          completedThisMonth: true,
          monthlyResetDate: new Date('2026-11-01T00:00:00.000Z'),
          totalStreaksCompleted: 1,
        },
        pointsHistory: [purchaseRow(new Date('2026-11-09T09:00:00.000Z'), 18, { legacy: true })],
      });

      // 22 - 18 = 4 after the bonus; + 10 = 14, then + 1 = 15.
      expect(await pickup(userId, 10)).toBe(false);
      expect(await pickup(userId, 1)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({ completionsThisSeason: 2 });
    });

    it('two pickups at the same moment pay one bonus', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const ids = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const id = await accountWith({
            purchaseStreak: openWindow(now, 14, {
              completionsThisSeason: 0,
              seasonStartDate: S2_START,
            }),
          });
          return id;
        }),
      );

      const results = await Promise.all(ids.flatMap(id => [pickup(id, 1), pickup(id, 1)]));

      expect(results.filter(Boolean)).toHaveLength(ids.length);
      for (const id of ids) {
        expect(await rowsWithCode(id, 'PURCHASE_STREAK')).toHaveLength(1);
        const streak = await purchaseStreakOf(id);
        // 14 + 1 + 1 = 16, one bonus takes 15: whichever order, 1 bag carries over.
        expect(streak).toMatchObject({
          completionsThisSeason: 1,
          totalStreaksCompleted: 1,
          bagsThisPeriod: 1,
        });
      }
    });

    /**
     * The claim re-checks everything it relies on, because the count it acted
     * on can be stale by the time it runs. A plain race reaches this
     * interleaving only rarely, so it is staged: the competing pickups' write
     * lands on the real database just before this request's claim.
     */
    it.each([
      [
        'another pickup took the sixth bonus of the season and refilled the window',
        {
          'purchaseStreak.completionsThisSeason': PURCHASE_CAP,
          'purchaseStreak.bagsThisPeriod': 20,
        },
        PURCHASE_CAP,
      ],
      [
        'a new season was applied by another pickup',
        {
          'purchaseStreak.seasonStartDate': new Date('2026-12-15T09:00:00.000Z'),
          'purchaseStreak.completionsThisSeason': 0,
          'purchaseStreak.bagsThisPeriod': 20,
        },
        0,
      ],
    ])(
      'the claim does not pay when, between the count and the claim, %s',
      async (_case, competing, completionsAfter) => {
        const now = new Date('2026-12-15T10:00:00.000Z');
        freezeAt(now);
        await season(S2_START, S2_END, 'ACTIVE');
        const userId = await accountWith({
          purchaseStreak: openWindow(now, 14, {
            completionsThisSeason: 5,
            seasonStartDate: S2_START,
          }),
        });
        const claimReached = stageBeforeClaim(userId, competing);

        expect(await pickup(userId, 1)).toBe(false);

        expect(claimReached()).toBe(true);
        expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
        expect(await purchaseStreakOf(userId)).toMatchObject({
          completionsThisSeason: completionsAfter,
          bagsThisPeriod: 20,
        });
      },
    );

    it('a burst of pickups pays no more bonuses than were claimed, and never past the cap', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 5,
          seasonStartDate: S2_START,
        }),
      });

      const results = await Promise.all(
        Array.from({ length: 12 }, async () => {
          const completed = await pickup(userId, 5);
          return completed;
        }),
      );

      expect(results.filter(Boolean)).toHaveLength(1);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      // 14 + 12 x 5 = 74, one bonus takes 15: no bag is lost to the race.
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        bagsThisPeriod: 59,
      });
    });
  });

  // ===========================================================================
  // STATS
  // ===========================================================================

  describe('gamification stats', () => {
    it('report the season under the new names and the deprecated ones, without writing', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 2,
          pointsEarnedThisMonth: 4,
          monthlyResetDate: new Date('2026-12-01T00:00:00.000Z'),
        },
        purchaseStreak: {
          bagsThisPeriod: 3,
          periodStartDate: new Date('2026-12-14T10:00:00.000Z'),
          completedThisMonth: true,
          monthlyResetDate: new Date('2026-12-01T00:00:00.000Z'),
          totalStreaksCompleted: 9,
        },
        pointsHistory: [
          ...rowsFrom(new Date('2026-05-01T09:00:00.000Z'), 10, at => loginRow(at)),
          ...rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 20, at => loginRow(at)),
          ...rowsFrom(new Date('2026-10-03T09:00:00.000Z'), PURCHASE_CAP, at =>
            purchaseRow(at, 15, { legacy: true }),
          ),
        ],
      });

      const stats = await statsOf(userId);

      expect(stats['loginStreak']).toMatchObject({
        pointsEarnedThisSeason: 40,
        maxPointsPerSeason: LOGIN_CAP,
        pointsEarnedThisMonth: 40,
        maxPointsPerMonth: LOGIN_CAP,
      });
      expect(stats['purchaseStreak']).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        maxCompletionsPerSeason: PURCHASE_CAP,
        completedThisMonth: true,
        bagsThisPeriod: 3,
      });
      expect(await loginStreakOf(userId)).not.toHaveProperty('seasonStartDate');
      expect(await purchaseStreakOf(userId)).not.toHaveProperty('seasonStartDate');
    });

    it('report a new season as empty before the account is touched in it', async () => {
      const now = new Date(S2_START.getTime() + SECOND_MS);
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: { currentStreak: 2, pointsEarnedThisSeason: 90, seasonStartDate: S1_START },
        purchaseStreak: {
          bagsThisPeriod: 7,
          periodStartDate: new Date(S2_START.getTime() - DAY_MS),
          completionsThisSeason: 3,
          seasonStartDate: S1_START,
          totalStreaksCompleted: 3,
        },
      });

      const stats = await statsOf(userId);

      expect(stats['loginStreak']).toMatchObject({ pointsEarnedThisSeason: 0 });
      expect(stats['purchaseStreak']).toMatchObject({
        completionsThisSeason: 0,
        completedThisMonth: false,
        bagsThisPeriod: 0,
        daysRemaining: 15,
        totalStreaksCompleted: 3,
      });
    });
  });

  // ===========================================================================
  // REVIEW FIXES (2026-10-24)
  // ===========================================================================

  describe('a DRAFT cycle is never a season start', () => {
    it('logins and pickups keep counting from the started season, and deleting the draft changes nothing', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      // A draft for the next season, its start already in the past.
      const draft = await season(
        new Date('2026-12-01T00:00:00.000Z'),
        new Date('2027-06-01T00:00:00.000Z'),
        'DRAFT',
      );
      const lastLogin = new Date(now.getTime() - 30 * HOUR_MS);
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 3,
          longestStreak: 3,
          lastLoginDate: lastLogin,
          pointsEarnedThisSeason: 60,
          seasonStartDate: S2_START,
          seasonCountedAt: lastLogin,
        },
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S2_START,
        }),
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 30, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: 62,
        seasonStartDate: S2_START,
      });
      expect(await pickup(userId, 1)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        seasonStartDate: S2_START,
        bagsThisPeriod: 15,
      });

      await cycles.deleteOne({ _id: draft });
      moveTo(later(25 * HOUR_MS));

      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: 64,
        seasonStartDate: S2_START,
      });
      expect(await pickup(userId, 1)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        seasonStartDate: S2_START,
        bagsThisPeriod: 16,
      });
    });
  });

  describe('a bonus whose points fail to pay', () => {
    it('the claim never commits without its points: slot, bags and window stay, it is logged, rethrown, and the next pickup pays', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const window = openWindow(now, 14, { completionsThisSeason: 5, seasonStartDate: S2_START });
      const userId = await accountWith({ purchaseStreak: window });
      const failed = failCreditOf('PURCHASE_STREAK');
      const logError = jest.spyOn(loggerOf(gamification), 'error');

      await expect(gamification.updatePurchaseStreak(userId, 1)).rejects.toThrow(
        'ledger unavailable',
      );
      expect(failed()).toBe(1);

      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 15,
        completionsThisSeason: 5,
        totalStreaksCompleted: 0,
        periodStartDate: window['periodStartDate'],
      });
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      const logged = logError.mock.calls.map(call => String(call[0]));
      expect(logged.some(line => line.includes(userId) && line.includes('10'))).toBe(true);

      expect(await pickup(userId, 1)).toBe(true);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        bagsThisPeriod: 1,
      });
    });
  });

  /**
   * `addPoints` writes the ledger row, then awards badges and refreshes the
   * leaderboard. A failure in those follow-ups must not read as "not paid":
   * the purchase undo would give the slot back for points already credited,
   * and the next pickup would pay the same bonus again.
   */
  describe('a follow-up of a credited streak payment fails (badges, leaderboard)', () => {
    const failBadgesOnce = (): void => {
      jest
        .spyOn(
          loyalty as unknown as { checkAndAwardBadges: () => Promise<void> },
          'checkAndAwardBadges',
        )
        .mockRejectedValueOnce(new Error('badge write failed'));
    };

    it('a purchase bonus is paid once: the claim stands and the next pickup pays nothing more', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 4,
          seasonStartDate: S2_START,
        }),
      });
      failBadgesOnce();

      await expect(gamification.updatePurchaseStreak(userId, 1)).resolves.toEqual({
        completed: true,
        pointsAwarded: 10,
      });
      expect(await pickup(userId, 1)).toBe(false);

      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: 5,
        bagsThisPeriod: 1,
      });
      expect((await stored(userId))['availablePoints']).toBe(10);
    });

    it('a login is paid once and answers with the points it paid', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 3,
          longestStreak: 3,
          lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
        },
      });
      failBadgesOnce();

      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 4,
        pointsAwarded: 2,
      });

      expect(await rowsWithCode(userId, 'DAILY_LOGIN_STREAK')).toHaveLength(1);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: 2 });
      expect((await stored(userId))['availablePoints']).toBe(2);
    });
  });

  /**
   * L1-3 / L1-4: the login's streak write and its points commit together. A
   * login whose points fail to pay leaves the account as it was: the day is
   * not consumed (a retry pays it) and the season counter never holds points
   * that were not paid, whatever else fails with it.
   */
  describe('a login whose points fail to pay', () => {
    const before = (now: Date): Row => ({
      currentStreak: 3,
      longestStreak: 3,
      lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
      pointsEarnedThisSeason: 118,
      seasonStartDate: S2_START,
      seasonCountedAt: new Date(now.getTime() - 30 * HOUR_MS),
    });

    it('does not consume the day: the streak and the season counter are unchanged, and a retry pays it', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: before(now),
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 59, at => loginRow(at)),
      });
      const failed = failCreditOf('DAILY_LOGIN_STREAK');
      const logError = jest.spyOn(loggerOf(gamification), 'error');

      await expect(gamification.recordDailyLogin(userId)).rejects.toThrow('ledger unavailable');

      expect(failed()).toBe(1);
      expect(await loginStreakOf(userId)).toEqual(before(now));
      expect((await stored(userId))['availablePoints']).toBe(0);
      const logged = logError.mock.calls.map(call => String(call[0]));
      expect(logged.some(line => line.includes(userId) && line.includes('2 points'))).toBe(true);

      // The same moment: the day was never taken.
      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 4,
        pointsAwarded: 2,
      });
      expect(await rowsWithCode(userId, 'DAILY_LOGIN_STREAK')).toHaveLength(60);
      expect(await loginStreakOf(userId)).toMatchObject({
        currentStreak: 4,
        pointsEarnedThisSeason: LOGIN_CAP,
      });
      expect((await stored(userId))['availablePoints']).toBe(2);
    });

    // The previous version wrote the counter first and, on a failed credit,
    // cleared its stamp in a second write. When that write failed too (the same
    // outage), its error replaced the original and the counter kept 2 unpaid
    // points against the cap.
    it('with every other write to the account failing too, the original error is thrown and no unpaid point is counted', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: before(now),
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 59, at => loginRow(at)),
      });
      failCreditOf('DAILY_LOGIN_STREAK');
      jest.spyOn(accounts, 'updateOne').mockImplementation((() => {
        throw new Error('account unavailable');
      }) as never);

      await expect(gamification.recordDailyLogin(userId)).rejects.toThrow('ledger unavailable');
      jest.restoreAllMocks();

      expect(await loginStreakOf(userId)).toEqual(before(now));
      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: LOGIN_CAP });
      expect(await rowsWithCode(userId, 'DAILY_LOGIN_STREAK')).toHaveLength(60);
    });
  });

  /**
   * Owner decision 6 (2026-10-26): the login-streak day count restarts at each
   * season start, like every other season counter (the purchase-streak window
   * restarts the same way, keyed on the stored `seasonStartDate`).
   */
  describe('the login-streak day count restarts each season', () => {
    const N1_START = S2_START;

    it('the last day of season N continues the streak; the first login of season N+1 is day 1', async () => {
      const lastDayOfN = new Date(N1_START.getTime() - 2 * HOUR_MS);
      freezeAt(lastDayOfN);
      await season(S1_START, N1_START, 'COMPLETED');
      await season(N1_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 5,
          longestStreak: 5,
          lastLoginDate: new Date(lastDayOfN.getTime() - 25 * HOUR_MS),
          pointsEarnedThisSeason: 10,
          seasonStartDate: S1_START,
          seasonCountedAt: new Date(lastDayOfN.getTime() - 25 * HOUR_MS),
        },
      });

      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 6,
        pointsAwarded: 2,
      });

      // 25 hours later: consecutive, but in season N+1.
      moveTo(later(25 * HOUR_MS));
      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 1,
        pointsAwarded: 2,
      });
      expect(await loginStreakOf(userId)).toMatchObject({
        currentStreak: 1,
        longestStreak: 6,
        seasonStartDate: N1_START,
        pointsEarnedThisSeason: 2,
      });

      moveTo(later(25 * HOUR_MS));
      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 2,
        pointsAwarded: 2,
      });
    });

    it('the stats show day 0 in a new season before its first login', async () => {
      const now = new Date(N1_START.getTime() + HOUR_MS);
      freezeAt(now);
      await season(S1_START, N1_START, 'COMPLETED');
      await season(N1_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 5,
          longestStreak: 5,
          lastLoginDate: new Date(now.getTime() - 3 * HOUR_MS),
          pointsEarnedThisSeason: 10,
          seasonStartDate: S1_START,
          seasonCountedAt: new Date(now.getTime() - 3 * HOUR_MS),
        },
      });

      expect((await statsOf(userId))['loginStreak']).toMatchObject({
        currentStreak: 0,
        longestStreak: 5,
      });
    });

    // Guard against over-restarting: an account never counted in any season
    // (stored before the season counters) keeps its streak, as the purchase
    // window does.
    it('an account whose season was never stored keeps its streak', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 3,
          longestStreak: 3,
          lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
        },
      });

      await expect(gamification.recordDailyLogin(userId)).resolves.toEqual({
        streakDays: 4,
        pointsAwarded: 2,
      });
    });
  });

  describe('bags past 15 carry into the new window', () => {
    it('the bags of the paying pickup beyond 15 count toward the next bonus', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 4)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({ bagsThisPeriod: 3 });

      moveTo(later(HOUR_MS));
      expect(await pickup(userId, 12)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 0,
        completionsThisSeason: 2,
      });
    });
  });

  describe('a window never moves back in time', () => {
    it('a claim that entered earlier keeps the later window start another pickup wrote', async () => {
      const entered = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(entered);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(entered, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });
      // Another pickup, an hour later by its clock, already paid a bonus and
      // refilled the window before this request claims.
      const laterWindow = new Date(entered.getTime() + HOUR_MS);
      const claimReached = stageBeforeClaim(userId, {
        'purchaseStreak.periodStartDate': laterWindow,
        'purchaseStreak.bagsThisPeriod': 20,
        'purchaseStreak.completionsThisSeason': 1,
      });

      expect(await pickup(userId, 1)).toBe(true);

      expect(claimReached()).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        periodStartDate: laterWindow,
        bagsThisPeriod: 5,
        completionsThisSeason: 2,
      });
    });
  });

  describe('a pickup is judged in the season it completed in', () => {
    // A retried order (`retryDueOrderCompletions`, up to ~10h20m later) can
    // run after the next season started. Mutation: the season is read from
    // the time the step runs, and the order's bags are dropped.
    it('a pickup from the previous season, retried after the next one started, counts in its own season', async () => {
      const processed = new Date(S2_START.getTime() + HOUR_MS);
      freezeAt(processed);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(processed, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S1_START,
        }),
      });

      expect(await pickupAt(userId, 1, new Date(S2_START.getTime() - HOUR_MS))).toBe(true);

      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 0,
        completionsThisSeason: 1,
        seasonStartDate: S1_START,
      });
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
    });

    // Its season's window is gone (the next season's first pickup restarted
    // it), so the order counts into neither season. Mutation: the guard on a
    // later stored season goes, and the step rewinds the account to the old one.
    it('once the account has moved on to the next season, a pickup of the previous one counts into neither', async () => {
      const processed = new Date(S2_START.getTime() + HOUR_MS);
      freezeAt(processed);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(processed, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });
      const logWarn = jest.spyOn(loggerOf(gamification), 'warn');

      expect(await pickupAt(userId, 1, new Date(S2_START.getTime() - HOUR_MS))).toBe(false);

      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 14,
        completionsThisSeason: 0,
        seasonStartDate: S2_START,
      });
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      expect(logWarn.mock.calls.some(call => String(call[0]).includes(userId))).toBe(true);
    });

    // The next season's first pickup lands between this step's read and its
    // count. Mutation: the count drops its filter on the season, and the old
    // season's bags are added to the new season's window.
    it.each([
      ['with no order', false],
      ['for an order (its points row not yet counted)', true],
    ] as const)(
      'a pickup of the previous season never adds its bags to the next season the account moved to meanwhile, %s',
      async (_label, withOrder) => {
        const processed = new Date(S2_START.getTime() + HOUR_MS);
        const pickedUpAt = new Date(S2_START.getTime() - HOUR_MS);
        freezeAt(processed);
        await season(S1_START, S2_START, 'COMPLETED');
        await season(S2_START, S2_END, 'ACTIVE');
        const orderId = new Types.ObjectId();
        const userId = await accountWith({
          purchaseStreak: openWindow(processed, 14, {
            completionsThisSeason: 0,
            seasonStartDate: S1_START,
          }),
          pointsHistory: withOrder
            ? [
                {
                  amount: 10,
                  type: 'earned',
                  reason: 'Order pickup completed - 1 bag(s)',
                  reasonCode: 'ORDER_PICKUP',
                  orderId,
                  streakBagsCounted: false,
                  createdAt: pickedUpAt,
                },
              ]
            : [],
        });
        const real = accounts.findOneAndUpdate.bind(accounts) as unknown as (
          ...args: unknown[]
        ) => StagedQuery;
        let staged = false;
        jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
          filter: unknown,
          update: { $inc?: Row },
          options: unknown,
        ) => {
          const query = real(filter, update, options);
          const counting = Number(update.$inc?.['purchaseStreak.bagsThisPeriod'] ?? 0) > 0;
          if (!staged && counting) {
            staged = true;
            const exec = query.exec.bind(query);
            query.exec = async () => {
              await accounts.collection.updateOne(
                { userId: new Types.ObjectId(userId) },
                {
                  $set: {
                    'purchaseStreak.seasonStartDate': S2_START,
                    'purchaseStreak.bagsThisPeriod': 3,
                    'purchaseStreak.periodStartDate': processed,
                  },
                },
              );
              const result = await exec();
              return result;
            };
          }
          return query;
        }) as never);

        const purchaseFor = gamification.updatePurchaseStreak.bind(gamification) as unknown as (
          ...args: unknown[]
        ) => Promise<{ completed: boolean }>;
        const result = await purchaseFor(
          userId,
          1,
          pickedUpAt,
          ...(withOrder ? [orderId.toHexString()] : []),
        );

        expect(result.completed).toBe(false);
        expect(staged).toBe(true);
        expect(await purchaseStreakOf(userId)).toMatchObject({
          bagsThisPeriod: 3,
          seasonStartDate: S2_START,
        });
        expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      },
    );

    // Passes on the unpatched service too, which ignored the completion time
    // altogether. It guards the other side of the previous case: the new rule
    // must not refuse a late event whose pickup belongs to this season.
    it('a pickup that completed in the current season counts, however late it is processed (guard against over-refusing)', async () => {
      const processed = new Date(S2_START.getTime() + 2 * HOUR_MS);
      freezeAt(processed);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(processed, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickupAt(userId, 1, new Date(S2_START.getTime() + HOUR_MS))).toBe(true);
    });
  });

  describe('after a rollback and a re-deploy', () => {
    it('a login the previous version paid is counted, though it never touched the season counter', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const countedAt = new Date(now.getTime() - 55 * HOUR_MS);
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 2,
          longestStreak: 2,
          lastLoginDate: countedAt,
          pointsEarnedThisSeason: 118,
          seasonStartDate: S2_START,
          seasonCountedAt: countedAt,
        },
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 59, at => loginRow(at)),
      });
      // What the previous version writes for a paid login: its own fields and
      // a ledger row, nothing of the season counter.
      const oldVersionLogin = new Date(now.getTime() - 30 * HOUR_MS);
      await accounts.collection.updateOne(
        { userId: new Types.ObjectId(userId) },
        {
          $set: {
            'loginStreak.currentStreak': 3,
            'loginStreak.lastLoginDate': oldVersionLogin,
            'loginStreak.pointsEarnedThisMonth': 2,
            'loginStreak.monthlyResetDate': new Date('2026-12-01T00:00:00.000Z'),
          },
          $push: { pointsHistory: loginRow(oldVersionLogin) } as never,
        },
      );

      // 118 + the 2 the previous version paid = 120: nothing more this season.
      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: LOGIN_CAP });
    });

    it('a pickup the previous version wrote drops the season fields, so the bonus count is recounted', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 10, {
          completionsThisSeason: 5,
          seasonStartDate: S2_START,
        }),
        pointsHistory: rowsFrom(new Date('2026-10-03T09:00:00.000Z'), 5, at => purchaseRow(at, 15)),
      });

      // The previous version's purchase streak, run against its own schema
      // (HEAD's PurchaseStreak): read the whole sub-document, change it, and
      // write the whole of it back, as its updatePurchaseStreak does.
      const legacy = connection.model(
        'LegacyLoyaltyAccount',
        new Schema(
          {
            userId: { type: Schema.Types.ObjectId },
            purchaseStreak: {
              type: new Schema(
                {
                  bagsThisPeriod: { type: Number, required: true, default: 0 },
                  periodStartDate: { type: Date },
                  completedThisMonth: { type: Boolean, default: false },
                  monthlyResetDate: { type: Date },
                  totalStreaksCompleted: { type: Number, default: 0 },
                },
                { _id: false },
              ),
              default: () => ({}),
            },
          },
          { collection: accounts.collection.collectionName },
        ),
      );
      const old = await legacy.findOne({ userId: new Types.ObjectId(userId) });
      const streak = old?.get('purchaseStreak') as {
        bagsThisPeriod: number;
        completedThisMonth: boolean;
        totalStreaksCompleted: number;
      };
      streak.bagsThisPeriod += 5;
      streak.completedThisMonth = true;
      streak.totalStreaksCompleted += 1;
      await legacy.findByIdAndUpdate(old?._id, { purchaseStreak: streak });
      await accounts.collection.updateOne(
        { userId: new Types.ObjectId(userId) },
        { $push: { pointsHistory: purchaseRow(now, 15) } as never },
      );

      // The proof: under the old schema the season fields are gone, not stale.
      const afterOld = await purchaseStreakOf(userId);
      expect(afterOld).not.toHaveProperty('seasonStartDate');
      expect(afterOld).not.toHaveProperty('completionsThisSeason');

      // 5 + the one the previous version paid = 6: the next full window pays nothing.
      moveTo(later(HOUR_MS));
      expect(await pickup(userId, 15)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        completionsThisSeason: PURCHASE_CAP,
        seasonStartDate: S2_START,
      });
    });
  });

  // ===========================================================================
  // VERIFICATION GAPS (lens 4, 2026-10-24): each case below is the only one
  // that fails under the mutation named in its comment.
  // ===========================================================================

  describe('the 15-day window runs out', () => {
    // Mutation: the window test becomes `<=` (in the filter or in the code),
    // closing a window that is exactly 15 days old.
    it('a window exactly 15 days old is still open: the bag that makes 15 pays', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 10, {
          periodStartDate: new Date(now.getTime() - 15 * DAY_MS),
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 5)).toBe(true);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
    });

    it('one second past 15 days the window restarts, and the old bags no longer count', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 10, {
          periodStartDate: new Date(now.getTime() - 15 * DAY_MS - SECOND_MS),
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 5)).toBe(false);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 5,
        periodStartDate: now,
      });
    });

    // Mutation: `Math.floor` becomes `Math.ceil` or `Math.round`, or the
    // floor at 0 is dropped.
    it('days left count whole days: 15 at the start, 1 after 14 and a half, 0 after 15, never negative', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const daysLeft = async (elapsedMs: number): Promise<unknown> => {
        const userId = await accountWith({
          purchaseStreak: openWindow(now, 3, {
            periodStartDate: new Date(now.getTime() - elapsedMs),
            completionsThisSeason: 0,
            seasonStartDate: S2_START,
          }),
        });
        return (await statsOf(userId))['purchaseStreak']?.['daysRemaining'];
      };

      expect(await daysLeft(0)).toBe(15);
      expect(await daysLeft(14 * DAY_MS + 12 * HOUR_MS)).toBe(1);
      expect(await daysLeft(15 * DAY_MS)).toBe(0);
      expect(await daysLeft(20 * DAY_MS)).toBe(0);
    });

    // Mutation: the expired-window step never fires, so bags pile up forever.
    it('a pickup more than 15 days after the window opened starts a new window from that pickup', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          periodStartDate: new Date(now.getTime() - 16 * DAY_MS),
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });

      // 14 old bags + 1 would be 15, but the 14 belong to a window that closed.
      expect(await pickup(userId, 1)).toBe(false);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 1,
        periodStartDate: now,
      });
    });

    // Reachable: `periodStartDate` has no schema default, so an account made
    // by `loyaltyModel.create` (as `getOrCreateAccount` does) stores none.
    it('the first pickup of a new account opens its window', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const created = await accounts.create({
        userId: new Types.ObjectId(),
        totalPoints: 0,
        availablePoints: 0,
        lifetimePointsEarned: 0,
        totalOrdersCount: 0,
        currentTier: 'Bronze',
        badges: [],
        pointsHistory: [],
        joinedAt: now,
        isActive: true,
      });
      const userId = String(created.userId);
      expect(await purchaseStreakOf(userId)).not.toHaveProperty('periodStartDate');

      expect(await pickup(userId, 3)).toBe(false);

      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 3,
        periodStartDate: now,
        seasonStartDate: S2_START,
      });
    });
  });

  describe('a login ledger with an odd total', () => {
    // Odd totals are real: before ee2ea4b5 a login award went through the tier
    // multiplier (floor(2 x 1.5) = 3 at Gold). Mutation: the cap check back to
    // `points < 120`, which lets 119 + 2 = 121 through.
    it('at 119 points the next login pays nothing: the season never passes 120', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 3,
          longestStreak: 3,
          lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
        },
        pointsHistory: [
          // 39 x 3 + 2 = 119.
          ...rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 39, at =>
            loginRow(at, { legacy: true, amount: 3 }),
          ),
          loginRow(new Date('2026-11-20T09:00:00.000Z')),
        ],
      });

      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({ pointsEarnedThisSeason: 119 });
    });
  });

  describe('the season change, applied by two pickups at once', () => {
    const now = new Date('2026-12-15T10:00:00.000Z');

    /** Bags and a full bonus count from the season before, stored under it. */
    const lastSeasonWindow = (): Row =>
      openWindow(now, 10, { completionsThisSeason: PURCHASE_CAP, seasonStartDate: S1_START });

    // Mutation: the season change drops its filter on the stored season, so
    // the slower request overwrites what the faster one already counted.
    it('a pickup that read the old season does not wipe the bags another pickup counted in the new one', async () => {
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({ purchaseStreak: lastSeasonWindow() });

      // This request has read the old season; just before its season-change
      // write, another pickup runs from start to end.
      const real = accounts.updateOne.bind(accounts) as unknown as (
        ...args: unknown[]
      ) => StagedQuery;
      let staged = false;
      jest.spyOn(accounts, 'updateOne').mockImplementation(((
        filter: unknown,
        update: { $set?: Row },
        options: unknown,
      ) => {
        const query = real(filter, update, options);
        if (!staged && update.$set?.['purchaseStreak.seasonStartDate'] !== undefined) {
          staged = true;
          const exec = query.exec.bind(query);
          query.exec = async () => {
            expect(await pickup(userId, 8)).toBe(false);
            const result = await exec();
            return result;
          };
        }
        return query;
      }) as never);

      expect(await pickup(userId, 8)).toBe(true);

      expect(staged).toBe(true);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      // 8 + 8 = 16 in the new season, one bonus takes 15.
      expect(await purchaseStreakOf(userId)).toMatchObject({
        seasonStartDate: S2_START,
        bagsThisPeriod: 1,
        completionsThisSeason: 1,
      });
    });

    it('two first pickups of a new season, run in parallel, count every bag once', async () => {
      freezeAt(now);
      await season(S1_START, S2_START, 'COMPLETED');
      await season(S2_START, S2_END, 'ACTIVE');
      const ids = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const id = await accountWith({ purchaseStreak: lastSeasonWindow() });
          return id;
        }),
      );

      const results = await Promise.all(ids.flatMap(id => [pickup(id, 8), pickup(id, 8)]));

      expect(results.filter(Boolean)).toHaveLength(ids.length);
      for (const id of ids) {
        expect(await rowsWithCode(id, 'PURCHASE_STREAK')).toHaveLength(1);
        expect(await purchaseStreakOf(id)).toMatchObject({
          seasonStartDate: S2_START,
          bagsThisPeriod: 1,
          completionsThisSeason: 1,
        });
      }
    });
  });

  /**
   * `activateCycle` moves a DRAFT to ACTIVE with no check on its start date
   * (`VotingService.activateCycle`), so an ACTIVE cycle that starts in the
   * future is reachable. Mutation: the season lookup drops `cycleStartDate
   * <= now`, and that future cycle resets the caps early.
   */
  describe('a cycle activated before its start date', () => {
    const now = new Date('2026-12-15T10:00:00.000Z');
    const S3_START = new Date('2027-01-01T00:00:00.000Z');

    it('does not reset the login cap before it starts', async () => {
      freezeAt(now);
      await season(S2_START, S3_START, 'COMPLETED');
      await season(S3_START, new Date('2027-07-01T00:00:00.000Z'), 'ACTIVE');
      const lastLoginDate = new Date(now.getTime() - 30 * HOUR_MS);
      const userId = await accountWith({
        loginStreak: {
          currentStreak: 3,
          longestStreak: 3,
          lastLoginDate,
          pointsEarnedThisSeason: LOGIN_CAP,
          seasonStartDate: S2_START,
          seasonCountedAt: lastLoginDate,
        },
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 60, at => loginRow(at)),
      });

      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({
        pointsEarnedThisSeason: LOGIN_CAP,
        seasonStartDate: S2_START,
      });
    });

    it('does not reset the purchase bonuses before it starts', async () => {
      freezeAt(now);
      await season(S2_START, S3_START, 'COMPLETED');
      await season(S3_START, new Date('2027-07-01T00:00:00.000Z'), 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: PURCHASE_CAP,
          seasonStartDate: S2_START,
        }),
      });

      expect(await pickup(userId, 1)).toBe(false);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 15,
        completionsThisSeason: PURCHASE_CAP,
        seasonStartDate: S2_START,
      });
    });
  });

  // ===========================================================================
  // DELETION CHECK (lens 2, 2026-10-24)
  // ===========================================================================

  /**
   * The old monthly flag held a replayed `order.completed` to one bonus a
   * month; with 6 a season it no longer does. The bags of one order count
   * once, ever, through the whole listener: points, then the streak.
   */
  describe('an order.completed delivered more than once', () => {
    const now = new Date('2026-12-15T10:00:00.000Z');

    const listenerFor = (): OrderEventsListener => {
      // Not under test here, and built on models this spec does not create.
      jest.spyOn(gamification, 'updateFriendBagCount').mockResolvedValue(undefined as never);
      jest.spyOn(gamification, 'updateBusinessOrderCount').mockResolvedValue(undefined as never);
      return new OrderEventsListener(
        loyalty,
        gamification,
        { incrementBagCount: jest.fn() } as unknown as MonthlyBagGoalService,
        { incrementMerchantScore: jest.fn() } as unknown as LeaderboardCacheService,
        { incrementSeasonBagProgress: jest.fn() } as unknown as VotingService,
      );
    };

    const completed = (userId: string, orderId: string, bags: number): OrderCompletedEvent =>
      new OrderCompletedEvent(orderId, userId, 'merchant-1', 'offer-1', 10, now, {
        itemCount: bags,
      });

    /** 14 bags in an open window: an order of 8 pays one bonus and leaves 7. */
    const nearlyFull = async (): Promise<string> => {
      const userId = await accountWith({
        purchaseStreak: openWindow(now, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S2_START,
        }),
      });
      return userId;
    };

    it('the same event processed twice counts its bags once and pays no second bonus', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();

      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 8));
      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 8));

      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 7,
        completionsThisSeason: 1,
      });
    });

    // An order claims at most once, however often its work runs: the bags
    // past 15 wait for the next pickup. Mutation: the claim no longer requires
    // (and removes) the order's open claim, and a redelivery claims again.
    it('an order that fills the window twice over claims one bonus, delivered once or twice at once', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();

      await Promise.all([
        listener.handleOrderCompletedLegacy(completed(userId, orderId, 30)),
        listener.handleOrderCompletedLegacy(completed(userId, orderId, 30)),
      ]);
      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 30));

      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 29,
        completionsThisSeason: 1,
      });
    });

    it('the same event processed twice at the same moment counts the bags once', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();

      await Promise.all([
        listener.handleOrderCompletedLegacy(completed(userId, orderId, 8)),
        listener.handleOrderCompletedLegacy(completed(userId, orderId, 8)),
      ]);

      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 7,
        completionsThisSeason: 1,
      });
    });

    // The window between the order's points and its streak update: the first
    // delivery stops after the points (a crash, a failed write), and the
    // redelivery must still count the bags, exactly once.
    it('a redelivery after the points were paid but before the streak counted them counts the bags', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();
      jest
        .spyOn(gamification, 'updatePurchaseStreak')
        .mockRejectedValueOnce(new Error('process stopped'));

      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 8));
      expect(await purchaseStreakOf(userId)).toMatchObject({ bagsThisPeriod: 14 });

      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 8));
      await listener.handleOrderCompletedLegacy(completed(userId, orderId, 8));

      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 7,
        completionsThisSeason: 1,
      });
    });

    // The in-process event cannot be redelivered: its failure is logged at
    // error level with the order id, and never thrown into the emitter.
    it('a step that fails on the in-process event is logged with the order id, not thrown', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();
      jest
        .spyOn(gamification, 'updatePurchaseStreak')
        .mockRejectedValueOnce(new Error('write conflict'));
      const logError = jest.spyOn((listener as unknown as { logger: Logger }).logger, 'error');

      await expect(
        listener.handleOrderCompletedLegacy(completed(userId, orderId, 8)),
      ).resolves.toBeUndefined();

      const logged = logError.mock.calls.map(call => String(call[0]));
      expect(logged.some(line => line.includes(orderId) && line.includes('write conflict'))).toBe(
        true,
      );
    });

    // Mutation: the streak counts only pickups (an `ORDER_PICKUP` row), so a
    // delivered order's bags never count.
    it('a delivered order counts toward the purchase streak, once', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId().toHexString();
      const listener = listenerFor();
      const delivered = new OrderCompletedEvent(orderId, userId, 'merchant-1', 'offer-1', 10, now, {
        itemCount: 8,
        deliveryMode: 'delivery',
      });

      await listener.handleOrderCompletedLegacy(delivered);
      await listener.handleOrderCompletedLegacy(delivered);

      expect(await rowsWithCode(userId, 'ORDER_DELIVERY')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 7,
        completionsThisSeason: 1,
      });
    });

    // Mutation: the listener passes the time it runs instead of the event's
    // `completedAt`, and a pickup of the previous season opens the new one.
    it('a pickup of the previous season, processed after the next started, is judged in its own season', async () => {
      const completedAt = new Date(S2_START.getTime() - HOUR_MS);
      freezeAt(new Date(S2_START.getTime() + 2 * HOUR_MS));
      await season(S1_START, S2_START, 'EXPIRED');
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: openWindow(completedAt, 14, {
          completionsThisSeason: 0,
          seasonStartDate: S1_START,
        }),
      });
      const orderId = new Types.ObjectId().toHexString();
      const late = new OrderCompletedEvent(
        orderId,
        userId,
        'merchant-1',
        'offer-1',
        10,
        completedAt,
        { itemCount: 8 },
      );

      await listenerFor().handleOrderCompletedLegacy(late);

      // 14 + 8 bags in the previous season's window: its bonus, 7 carried.
      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 7,
        completionsThisSeason: 1,
        seasonStartDate: S1_START,
      });
    });

    // An order paid before this change has a ledger row with no streak
    // marker, and its bags were counted then: a redelivery must not count
    // them again.
    it('a redelivery of an order paid before the marker existed does not count its bags again', async () => {
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await nearlyFull();
      const orderId = new Types.ObjectId();
      await accounts.collection.updateOne({ userId: new Types.ObjectId(userId) }, {
        $push: {
          pointsHistory: {
            amount: 80,
            type: 'earned',
            reason: 'Order pickup completed - 8 bag(s)',
            reasonCode: 'ORDER_PICKUP',
            reasonParams: { bags: 8 },
            orderId,
            bagCount: 8,
            createdAt: new Date(now.getTime() - HOUR_MS),
          },
        },
      } as never);

      await listenerFor().handleOrderCompletedLegacy(completed(userId, orderId.toHexString(), 8));

      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);
      expect(await purchaseStreakOf(userId)).toMatchObject({ bagsThisPeriod: 14 });
    });
  });

  // A `purchaseStreak: null` parent makes every dotted-path update fail. The
  // previous version wrote the whole sub-document and so repaired it.
  describe('a stored purchaseStreak of null', () => {
    it('is repaired, and the pickup counts with the season recounted from the ledger', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        purchaseStreak: null,
        pointsHistory: rowsFrom(new Date('2026-10-03T09:00:00.000Z'), 2, at => purchaseRow(at, 15)),
      });

      expect(await pickup(userId, 3)).toBe(false);

      expect(await purchaseStreakOf(userId)).toMatchObject({
        bagsThisPeriod: 3,
        completionsThisSeason: 2,
        seasonStartDate: S2_START,
        periodStartDate: now,
      });
      expect(await pickup(userId, 12)).toBe(true);
      expect(await purchaseStreakOf(userId)).toMatchObject({ completionsThisSeason: 3 });
    });
  });

  // The same failure on the login side: a `loginStreak: null` parent makes
  // the dotted login update fail, so the account never earned a streak again.
  describe('a stored loginStreak of null', () => {
    it('is repaired, and the login pays with the season recounted from the ledger', async () => {
      const now = new Date('2026-12-15T10:00:00.000Z');
      freezeAt(now);
      await season(S2_START, S2_END, 'ACTIVE');
      const userId = await accountWith({
        loginStreak: null,
        pointsHistory: rowsFrom(new Date('2026-10-02T09:00:00.000Z'), 59, at => loginRow(at)),
      });

      // 59 x 2 = 118 this season: one more login reaches the cap.
      expect(await login(userId)).toBe(2);
      expect(await loginStreakOf(userId)).toMatchObject({
        currentStreak: 1,
        lastLoginDate: now,
        pointsEarnedThisSeason: LOGIN_CAP,
        seasonStartDate: S2_START,
      });

      moveTo(later(25 * HOUR_MS));
      expect(await login(userId)).toBe(0);
      expect(await loginStreakOf(userId)).toMatchObject({ currentStreak: 2 });
    });
  });
});
