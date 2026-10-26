/**
 * A failed `order.completed` step is retried from MongoDB - against a real
 * MongoDB replica set.
 *
 * Every event runs in process (EventEmitter2, since the RabbitMQ transport was
 * removed on 2026-10-26): nothing redelivers it. Once an order's points are
 * paid, the rest of its work (friend bag count, purchase streak, business
 * order count, community goal, season bags) must not be lost when a step
 * fails. The order's points row carries what the retry needs
 * (`completionPending`), written in the same update as the points, and a
 * catch-up sweep runs the steps again until they all succeed. Every step keys
 * on the order, so the retry pays exactly once.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderCompletedEvent } from '../../common/events';
import { MonthlyBagGoalService } from '../../community-goal/community-goal.service';
import {
  MonthlyBagGoalSchema,
  MonthlyGoalStatus,
  type MonthlyBagGoalDocument,
} from '../../community-goal/schemas/community-bag-goal.schema';
import type { DonationsService } from '../../donations/donations.service';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import type { OrderDocument } from '../../orders/schemas/order.schema';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import { VotingService } from '../../voting/voting.service';
import type { WebSocketService } from '../../websocket/websocket.service';
import { OrderEventsListener } from '../listeners/order-events.listener';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GamificationService } from '../services/gamification.service';
import type { LeaderboardNotificationService } from '../services/leaderboard-notification.service';

const MONGO_URI = requireMongoTestUri();
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

type Row = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

/** The sweep, widened so this spec compiles against the listener before it existed. */
interface Sweeper {
  retryDueOrderCompletions: (now?: Date) => Promise<number>;
}

const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

describe('A failed order.completed step is retried from MongoDB - real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let cycles: Model<VotingCycleDocument>;
  let goals: Model<MonthlyBagGoalDocument>;
  let loyalty: LoyaltyService;
  let gamification: GamificationService;
  let listener: OrderEventsListener;

  const accountWith = async (fields: Row = {}): Promise<string> => {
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

  const rowsWithCode = async (userId: string, code: string): Promise<Row[]> => {
    const history = ((await stored(userId))['pointsHistory'] ?? []) as Row[];
    return history.filter(r => r['reasonCode'] === code);
  };

  const orderRow = async (userId: string, orderId: string): Promise<Row> => {
    const history = ((await stored(userId))['pointsHistory'] ?? []) as Row[];
    return (
      history.find(r => String(r['orderId']) === orderId && r['reasonCode'] === 'ORDER_PICKUP') ??
      {}
    );
  };

  const completed = (
    userId: string,
    orderId: string,
    merchantId: string,
    bags: number,
  ): OrderCompletedEvent =>
    new OrderCompletedEvent(orderId, userId, merchantId, 'offer-1', 10, new Date(), {
      itemCount: bags,
    });

  const sweep = async (at: Date): Promise<number> => {
    const done = await (listener as unknown as Sweeper).retryDueOrderCompletions(at);
    return done;
  };

  const inMinutes = (minutes: number): Date => new Date(Date.now() + minutes * MINUTE_MS);

  /** A friend referral and a business referral this order feeds, a goal and a season. */
  const setUp = async (
    business: Row = {},
  ): Promise<{ userId: string; referrerId: string; merchantId: string; orderId: string }> => {
    const now = new Date();
    const userId = await accountWith({
      purchaseStreak: {
        bagsThisPeriod: 14,
        periodStartDate: new Date(now.getTime() - 2 * DAY_MS),
        completionsThisSeason: 0,
        totalStreaksCompleted: 0,
        seasonStartDate: new Date(now.getTime() - 10 * DAY_MS),
      },
    });
    const merchantId = new Types.ObjectId().toHexString();
    const referrerId = await accountWith({
      friendReferrals: [
        {
          friendUserId: new Types.ObjectId(userId),
          referredAt: new Date(now.getTime() - DAY_MS),
          expiresAt: new Date(now.getTime() + 30 * DAY_MS),
          friendBagCount: 0,
          status: 'pending',
          pointsAwarded: 0,
        },
      ],
      businessReferrals: [
        {
          businessUserId: new Types.ObjectId(merchantId),
          referredAt: new Date(now.getTime() - DAY_MS),
          expiresAt: new Date(now.getTime() + 30 * DAY_MS),
          businessOrderCount: 0,
          status: 'pending',
          pointsAwarded: 0,
          ...business,
        },
      ],
    });
    await goals.create({
      currentCount: 0,
      targetCount: 8000,
      cycleNumber: 1,
      status: MonthlyGoalStatus.ACTIVE,
    });
    await cycles.create({
      name: 'Season 1',
      cycleNumber: 1,
      status: 'ACTIVE',
      cycleStartDate: new Date(now.getTime() - 10 * DAY_MS),
      cycleEndDate: new Date(now.getTime() + 100 * DAY_MS),
      prizes: [],
    });
    return { userId, referrerId, merchantId, orderId: new Types.ObjectId().toHexString() };
  };

  const countersOf = async (referrerId: string, userId: string): Promise<Row> => {
    const referrer = await stored(referrerId);
    const friend = ((referrer['friendReferrals'] ?? []) as Row[])[0] ?? {};
    const business = ((referrer['businessReferrals'] ?? []) as Row[])[0] ?? {};
    const streak = ((await stored(userId))['purchaseStreak'] ?? {}) as Row;
    const activeGoal = await goals.findOne({ status: MonthlyGoalStatus.ACTIVE }).lean();
    const season = await cycles.findOne({ status: 'ACTIVE' }).lean();
    return {
      friendBagCount: friend['friendBagCount'],
      businessOrderCount: business['businessOrderCount'],
      streakBags: streak['bagsThisPeriod'],
      goalCount: activeGoal?.currentCount,
      seasonBagProgress: season?.seasonBagProgress,
    };
  };

  /** 1 bag: the friend count, 15 streak bags (one bonus), the business count, goal, season. */
  const ALL_DONE_ONCE = {
    friendBagCount: 1,
    businessOrderCount: 1,
    streakBags: 0,
    goalCount: 1,
    seasonBagProgress: 1,
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_completion_retry_${Date.now()}`,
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
    goals = connection.model(
      'MonthlyBagGoal',
      MonthlyBagGoalSchema,
    ) as unknown as Model<MonthlyBagGoalDocument>;
    await accounts.init();
    await cycles.init();
    await goals.init();
  }, 60_000);

  beforeEach(async () => {
    await accounts.deleteMany({});
    await cycles.deleteMany({});
    await goals.deleteMany({});

    loyalty = new LoyaltyService(
      accounts,
      {} as unknown as Model<OrderDocument>,
      {} as unknown as DonationsService,
      sideChannel<LeaderboardCacheService>(),
      sideChannel<LeaderboardNotificationService>(),
    );
    gamification = new (GamificationService as unknown as Ctor<GamificationService>)(
      accounts,
      {},
      {},
      loyalty,
      {},
      cycles,
    );
    const voting = new (VotingService as unknown as Ctor<VotingService>)(
      cycles,
      { findOne: jest.fn().mockResolvedValue(null) },
      {},
      {},
      {},
      accounts,
      {},
    );
    listener = new OrderEventsListener(
      loyalty,
      gamification,
      new MonthlyBagGoalService(goals, sideChannel<WebSocketService>()),
      sideChannel<LeaderboardCacheService>(),
      voting,
    );
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe.each([
    ['the friend bag count', 'updateFriendBagCount'],
    ['the purchase streak', 'updatePurchaseStreak'],
    ['the business order count', 'updateBusinessOrderCount'],
  ] as const)('%s fails once on the in-process event', (_label, step) => {
    it('the sweep finishes the order, every counter changes once, and nothing is left pending', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      jest.spyOn(gamification, step).mockRejectedValueOnce(new Error('write conflict'));

      await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
      expect(await orderRow(userId, orderId)).toHaveProperty('completionPending');

      expect(await sweep(inMinutes(6))).toBe(1);
      expect(await sweep(inMinutes(60 * 24))).toBe(0);
      await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));

      expect(await countersOf(referrerId, userId)).toEqual(ALL_DONE_ONCE);
      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
      expect(await orderRow(userId, orderId)).not.toHaveProperty('completionPending');
    });
  });

  // The community goal and the season bags were "non-blocking": a failure was
  // logged and the order counted as done.
  it('a failed community goal increment is retried too, and counts once', async () => {
    const { userId, referrerId, merchantId, orderId } = await setUp();
    const goal = (listener as unknown as { monthlyBagGoalService: MonthlyBagGoalService })
      .monthlyBagGoalService;
    jest.spyOn(goal, 'incrementBagCount').mockRejectedValueOnce(new Error('goal unavailable'));

    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    expect((await countersOf(referrerId, userId))['goalCount']).toBe(0);

    expect(await sweep(inMinutes(6))).toBe(1);
    expect(await sweep(inMinutes(60 * 24))).toBe(0);

    expect(await countersOf(referrerId, userId)).toEqual(ALL_DONE_ONCE);
  });

  // L1-5: the bonus is claimed and its points fail to pay. The undo that used
  // to give the claim back could fail too, stranding the bonus on an order
  // already marked counted.
  it('a purchase bonus whose points fail to pay (and whose undo would fail) is paid by the retry, once', async () => {
    const { userId, merchantId, orderId } = await setUp();
    const realFindOneAndUpdate = accounts.findOneAndUpdate.bind(accounts) as unknown as (
      ...args: unknown[]
    ) => unknown;
    let creditFailed = false;
    jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
      filter: unknown,
      update: { $push?: { pointsHistory?: Row } },
      options: unknown,
    ) => {
      if (!creditFailed && update.$push?.pointsHistory?.['reasonCode'] === 'PURCHASE_STREAK') {
        creditFailed = true;
        throw new Error('ledger unavailable');
      }
      return realFindOneAndUpdate(filter, update, options);
    }) as never);
    const realUpdateOne = accounts.updateOne.bind(accounts) as unknown as (
      ...args: unknown[]
    ) => unknown;
    jest.spyOn(accounts, 'updateOne').mockImplementation(((
      filter: unknown,
      update: unknown,
      options: unknown,
    ) => {
      if (Array.isArray(update)) {
        throw new Error('undo unavailable');
      }
      return realUpdateOne(filter, update, options);
    }) as never);

    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    expect(creditFailed).toBe(true);
    expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(0);

    await sweep(inMinutes(6));
    await sweep(inMinutes(60 * 24));
    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));

    expect(await rowsWithCode(userId, 'PURCHASE_STREAK')).toHaveLength(1);
    expect(await stored(userId)).toMatchObject({
      availablePoints: 20,
      purchaseStreak: expect.objectContaining({
        bagsThisPeriod: 0,
        completionsThisSeason: 1,
        totalStreaksCompleted: 1,
      }),
    });
  });

  it('a business referral that completes on the retry pays its bonus once', async () => {
    const { userId, referrerId, merchantId, orderId } = await setUp({ businessOrderCount: 13 });
    jest
      .spyOn(gamification, 'updateBusinessOrderCount')
      .mockRejectedValueOnce(new Error('write conflict'));

    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    await Promise.all([sweep(inMinutes(6)), sweep(inMinutes(6))]);
    await sweep(inMinutes(60 * 24));

    const business = ((await stored(referrerId))['businessReferrals'] as Row[])[0];
    expect(business).toMatchObject({ businessOrderCount: 14, status: 'completed' });
    expect(await rowsWithCode(referrerId, 'BUSINESS_REFERRAL')).toHaveLength(1);
  });

  it('an order whose steps all succeed leaves nothing for the sweep', async () => {
    const { userId, merchantId, orderId } = await setUp();
    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    const friendCount = jest.spyOn(gamification, 'updateFriendBagCount');

    expect(await sweep(inMinutes(60 * 24))).toBe(0);

    expect(friendCount).not.toHaveBeenCalled();
    expect(await orderRow(userId, orderId)).not.toHaveProperty('completionPending');
  });

  // Mutation: the row is written due now, and the sweep races the first delivery.
  it('the sweep leaves an order alone until its retry is due', async () => {
    const { userId, merchantId, orderId } = await setUp();
    jest
      .spyOn(gamification, 'updateBusinessOrderCount')
      .mockRejectedValueOnce(new Error('write conflict'));
    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    const businessCount = jest.spyOn(gamification, 'updateBusinessOrderCount');
    businessCount.mockClear();

    expect(await sweep(inMinutes(1))).toBe(0);

    expect(businessCount).not.toHaveBeenCalled();
  });

  it('two sweeps at the same moment run a due order once', async () => {
    const { userId, merchantId, orderId } = await setUp();
    const friendCount = jest
      .spyOn(gamification, 'updateFriendBagCount')
      .mockRejectedValueOnce(new Error('write conflict'));
    await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, 1));
    friendCount.mockClear();

    const done = await Promise.all([sweep(inMinutes(6)), sweep(inMinutes(6))]);

    expect(done.reduce((a, b) => a + b, 0)).toBe(1);
    expect(friendCount).toHaveBeenCalledTimes(1);
  });

  /**
   * A step that fails every time is retried with a growing delay, then parked
   * and logged for a person; it never blocks the orders behind it.
   */
  it('an order that always fails is parked after its last retry, and does not block another order', async () => {
    const poison = await setUp();
    const healthy = {
      userId: await accountWith(),
      orderId: new Types.ObjectId().toHexString(),
      merchantId: new Types.ObjectId().toHexString(),
    };
    const businessCount = jest
      .spyOn(gamification, 'updateBusinessOrderCount')
      .mockImplementation(async merchantId => {
        await Promise.resolve();
        if (merchantId === poison.merchantId) {
          throw new Error('cannot cast');
        }
      });
    let healthyFailed = false;
    jest.spyOn(gamification, 'updateFriendBagCount').mockImplementation(async userId => {
      await Promise.resolve();
      if (userId === healthy.userId && !healthyFailed) {
        healthyFailed = true;
        throw new Error('write conflict');
      }
    });
    const logError = jest.spyOn((listener as unknown as { logger: Logger }).logger, 'error');

    await listener.handleOrderCompletedLegacy(
      completed(poison.userId, poison.orderId, poison.merchantId, 1),
    );
    await listener.handleOrderCompletedLegacy(
      completed(healthy.userId, healthy.orderId, healthy.merchantId, 1),
    );
    expect(await orderRow(healthy.userId, healthy.orderId)).toHaveProperty('completionPending');

    for (let day = 1; day <= 10; day += 1) {
      await sweep(inMinutes(day * 24 * 60));
    }

    expect(await orderRow(healthy.userId, healthy.orderId)).not.toHaveProperty('completionPending');
    const poisonCalls = businessCount.mock.calls.filter(call => call[0] === poison.merchantId);
    // The in-process delivery, then every retry until parked.
    expect(poisonCalls).toHaveLength(6);
    const parked = (await orderRow(poison.userId, poison.orderId))['completionPending'] as Row;
    expect(parked['parkedAt']).toBeInstanceOf(Date);
    expect(parked).not.toHaveProperty('nextAttemptAt');
    const logged = logError.mock.calls.map(call => String(call[0]));
    expect(logged.some(line => line.includes(poison.orderId) && line.includes('parked'))).toBe(
      true,
    );
  });

  /**
   * A referral bonus is claimed (PENDING -> COMPLETED) and paid. The payment
   * used to run after the claim had committed, and a failed payment was only
   * logged: the referral stayed COMPLETED and the bonus was never paid. Now
   * the claim and the payment commit together, so the order's retry pays it.
   */
  describe.each([
    ['friend', 'FRIEND_REFERRAL', 2, {}, 'friendReferrals'],
    ['business', 'BUSINESS_REFERRAL', 1, { businessOrderCount: 13 }, 'businessReferrals'],
  ] as const)('a %s referral bonus whose payment fails', (_label, code, bags, business, kind) => {
    it('leaves the referral PENDING, and the order retry pays the bonus exactly once', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp(business);
      const real = accounts.findOneAndUpdate.bind(accounts) as unknown as (
        ...args: unknown[]
      ) => unknown;
      let failed = 0;
      jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
        filter: unknown,
        update: { $push?: { pointsHistory?: Row } },
        options: unknown,
      ) => {
        if (failed === 0 && update.$push?.pointsHistory?.['reasonCode'] === code) {
          failed += 1;
          throw new Error('ledger unavailable');
        }
        return real(filter, update, options);
      }) as never);

      await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, bags));

      expect(failed).toBe(1);
      const before = ((await stored(referrerId))[kind] as Row[])[0];
      expect(before).toMatchObject({ status: 'pending' });
      expect(await rowsWithCode(referrerId, code)).toHaveLength(0);
      expect(await orderRow(userId, orderId)).toHaveProperty('completionPending');

      expect(await sweep(inMinutes(6))).toBe(1);
      await sweep(inMinutes(60 * 24));
      await listener.handleOrderCompletedLegacy(completed(userId, orderId, merchantId, bags));

      const after = ((await stored(referrerId))[kind] as Row[])[0];
      expect(after).toMatchObject({ status: 'completed', pointsAwarded: 50 });
      expect(await rowsWithCode(referrerId, code)).toHaveLength(1);
      expect(await stored(referrerId)).toMatchObject({ availablePoints: 50 });
    });
  });

  // Explains the pipeline the sweep itself sent, not a copy of its $match, so
  // a filter that drifts in the service is what gets explained.
  it('the sweep finds due orders through an index, not a collection scan', async () => {
    const sent: Array<Array<Record<string, unknown>>> = [];
    const real = accounts.aggregate.bind(accounts) as unknown as (
      pipeline: Array<Record<string, unknown>>,
    ) => unknown;
    jest.spyOn(accounts, 'aggregate').mockImplementation(((
      pipeline: Array<Record<string, unknown>>,
    ) => {
      sent.push(pipeline);
      return real(pipeline);
    }) as never);

    await sweep(new Date());

    const lease = sent.find(pipeline =>
      JSON.stringify(pipeline[0]).includes('completionPending.nextAttemptAt'),
    );
    expect(lease).toBeDefined();
    const plan = await accounts.collection.aggregate(lease ?? []).explain('queryPlanner');
    const text = JSON.stringify(plan);
    expect(text).toContain('IXSCAN');
    expect(text).not.toContain('COLLSCAN');
  });
});
