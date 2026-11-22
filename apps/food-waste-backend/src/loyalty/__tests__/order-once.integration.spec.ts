/**
 * One order, counted once - against a real MongoDB replica set and a real Redis.
 *
 * `order.completed` can arrive more than once (an event replayed after a
 * handler stopped part way, or emitted again by a retried caller). Everything the listener
 * does for an order must therefore count once per order, whatever the number
 * of deliveries, and a delivery that stopped part way must be finished by the
 * next one rather than lost:
 * - the order's points, and the review's points for the same order (they are
 *   two different awards and must not shadow each other);
 * - the friend-referral bag count, the business-referral order count, the
 *   community bag goal, the season bag progress and the merchant leaderboard
 *   score.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init redis
 *   MONGO_TEST_URI="..." REDIS_PASSWORD="..." pnpm --filter @foodwaste/backend test:db
 */

import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';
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
import { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import type { OrderDocument } from '../../orders/schemas/order.schema';
import { RedisService } from '../../redis/redis.service';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import { SeasonStandingsService } from '../../voting/services/season-standings.service';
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
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MERCHANT_SCORES = 'leaderboard:merchant:scores';

type Row = Record<string, unknown>;
type Ctor<T> = new (...args: unknown[]) => T;

/** Any call on a side channel nobody reads here is a no-op. */
const sideChannel = <T>(): T =>
  new Proxy({}, { get: () => jest.fn().mockResolvedValue(undefined) }) as unknown as T;

describe('One order, counted once - against a real MongoDB replica set and Redis', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let cycles: Model<VotingCycleDocument>;
  let goals: Model<MonthlyBagGoalDocument>;
  let redis: RedisService;
  let loyalty: LoyaltyService;
  let gamification: GamificationService;
  let goal: MonthlyBagGoalService;
  let voting: VotingService;
  let leaderboard: LeaderboardCacheService;
  let listener: OrderEventsListener;
  const merchantsToClean: string[] = [];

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

  const completed = (
    userId: string,
    orderId: string,
    merchantId: string,
    bags: number,
  ): OrderCompletedEvent =>
    new OrderCompletedEvent(orderId, userId, merchantId, 'offer-1', 10, new Date(), {
      itemCount: bags,
    });

  const merchantScore = async (merchantId: string): Promise<number | null> => {
    const client = await redis.getClient();
    const score = await client.zScore(MERCHANT_SCORES, merchantId);
    return score;
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_once_${Date.now()}`,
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

    const config: Record<string, string> = {
      NODE_ENV: 'test',
      REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
      REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
      REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
    };
    redis = new RedisService({
      get: (key: string, fallback?: string) => config[key] ?? fallback,
    } as unknown as ConfigService);
    await redis.getClient();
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
    goal = new MonthlyBagGoalService(goals, sideChannel<WebSocketService>());
    voting = new (VotingService as unknown as Ctor<VotingService>)(
      cycles,
      { findOne: jest.fn().mockResolvedValue(null) },
      {},
      {},
      {},
      accounts,
      {},
      // The season's bags, as the vote counts them: the real aggregation.
      new (SeasonStandingsService as unknown as Ctor<SeasonStandingsService>)(
        {},
        accounts,
        cycles,
        {},
        {},
      ),
    );
    leaderboard = new (LeaderboardCacheService as unknown as Ctor<LeaderboardCacheService>)(
      redis,
      {},
      accounts,
    );
    listener = new OrderEventsListener(loyalty, gamification, goal, leaderboard, voting);
  });

  /**
   * Review points as `ReviewsService.create` pays them since 2026-10-25:
   * inside a transaction, then the after-commit step.
   */
  async function payReview(userId: string, orderId: string): Promise<{ awarded: boolean }> {
    const session = await connection.startSession();
    try {
      let result = { awarded: false } as Awaited<
        ReturnType<GamificationService['awardReviewPoints']>
      >;
      await session.withTransaction(async () => {
        result = await gamification.awardReviewPoints(userId, orderId, session);
      });
      if (result.account !== undefined) {
        await gamification.afterReviewPointsCommitted(userId, orderId, result.account);
      }
      return result;
    } finally {
      await session.endSession();
    }
  }

  afterEach(async () => {
    jest.restoreAllMocks();
    const client = await redis.getClient();
    for (const merchantId of merchantsToClean.splice(0)) {
      await client.zRem(MERCHANT_SCORES, merchantId);
    }
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
    await redis.disconnect();
  });

  // ===========================================================================
  // THE ORDER'S POINTS AND THE REVIEW'S POINTS
  // ===========================================================================

  describe('the review of an order that was picked up', () => {
    it('is paid, next to the order points, without counting a second order', async () => {
      const userId = await accountWith();
      const orderId = new Types.ObjectId().toHexString();
      await listener.handleOrderCompletedLegacy(
        completed(userId, orderId, new Types.ObjectId().toHexString(), 2),
      );

      const result = await payReview(userId, orderId);

      expect(result.awarded).toBe(true);
      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'REVIEW_SUBMITTED')).toHaveLength(1);
      expect(await stored(userId)).toMatchObject({
        availablePoints: 30,
        totalOrdersCount: 1,
        totalBagsSaved: 2,
      });
    });

    it('is paid once, and a redelivered order is still refused after it', async () => {
      const userId = await accountWith();
      const orderId = new Types.ObjectId().toHexString();
      const event = completed(userId, orderId, new Types.ObjectId().toHexString(), 2);
      await listener.handleOrderCompletedLegacy(event);

      await payReview(userId, orderId);
      await payReview(userId, orderId);
      // The award itself replayed past its own claim: the ledger still refuses it.
      await loyalty.addPoints(
        userId,
        { amount: 10, reason: 'Review submitted for order', orderId, bypassMultiplier: true },
        { code: 'REVIEW_SUBMITTED' as never },
      );
      await listener.handleOrderCompletedLegacy(event);

      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(1);
      expect(await rowsWithCode(userId, 'REVIEW_SUBMITTED')).toHaveLength(1);
      expect(await stored(userId)).toMatchObject({ availablePoints: 30, totalOrdersCount: 1 });
    });

    // Order rows stored before reason codes existed carry only the English text.
    it('an order row stored before reason codes still refuses a redelivery, and does not block the review', async () => {
      const orderId = new Types.ObjectId();
      const userId = await accountWith({
        availablePoints: 20,
        totalOrdersCount: 1,
        totalBagsSaved: 2,
        pointsHistory: [
          {
            amount: 20,
            type: 'earned',
            reason: 'Order pickup completed - 2 bag(s)',
            orderId,
            bagCount: 2,
            createdAt: new Date(Date.now() - DAY_MS),
          },
        ],
      });

      await listener.handleOrderCompletedLegacy(
        completed(userId, orderId.toHexString(), new Types.ObjectId().toHexString(), 2),
      );
      const result = await payReview(userId, orderId.toHexString());

      expect(result.awarded).toBe(true);
      expect(await rowsWithCode(userId, 'ORDER_PICKUP')).toHaveLength(0);
      expect(await rowsWithCode(userId, 'REVIEW_SUBMITTED')).toHaveLength(1);
      expect(await stored(userId)).toMatchObject({
        availablePoints: 30,
        totalOrdersCount: 1,
        totalBagsSaved: 2,
      });
    });

    // Passes on the code before 2026-10-24 only because the review row was
    // never written. Now that it is, this guards the season's bag count
    // (VotingService aggregations), which counted every row with an order id.
    it('does not count as bags saved toward the season', async () => {
      const now = new Date();
      await cycles.create({
        name: 'Season 1',
        cycleNumber: 1,
        status: 'ACTIVE',
        isLive: true,
        cycleStartDate: new Date(now.getTime() - 10 * DAY_MS),
        cycleEndDate: new Date(now.getTime() + 100 * DAY_MS),
        prizes: [],
      });
      const userId = await accountWith();
      const orderId = new Types.ObjectId().toHexString();
      await listener.handleOrderCompletedLegacy(
        completed(userId, orderId, new Types.ObjectId().toHexString(), 2),
      );
      await payReview(userId, orderId);

      const active = await voting.getActiveCycle(userId);

      expect(active.eligibility?.userBagsInCycle).toBe(2);
    });
  });

  // ===========================================================================
  // THE LISTENER'S OTHER EFFECTS
  // ===========================================================================

  describe('an order.completed delivered more than once', () => {
    /** A friend referral and a business referral this order feeds, a goal and a season. */
    const setUp = async (): Promise<{
      userId: string;
      referrerId: string;
      merchantId: string;
      orderId: string;
    }> => {
      const now = new Date();
      const userId = await accountWith();
      const merchantId = new Types.ObjectId().toHexString();
      merchantsToClean.push(merchantId);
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

    const countersOf = async (referrerId: string, merchantId: string): Promise<Row> => {
      const referrer = await stored(referrerId);
      const friend = ((referrer['friendReferrals'] ?? []) as Row[])[0] ?? {};
      const business = ((referrer['businessReferrals'] ?? []) as Row[])[0] ?? {};
      const activeGoal = await goals.findOne({ status: MonthlyGoalStatus.ACTIVE }).lean();
      const season = await cycles.findOne({ status: 'ACTIVE' }).lean();
      return {
        friendBagCount: friend['friendBagCount'],
        businessOrderCount: business['businessOrderCount'],
        goalCount: activeGoal?.currentCount,
        seasonBagProgress: season?.seasonBagProgress,
        merchantScore: await merchantScore(merchantId),
      };
    };

    it('the same event processed twice changes each counter once', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      const event = completed(userId, orderId, merchantId, 1);

      await listener.handleOrderCompletedLegacy(event);
      await listener.handleOrderCompletedLegacy(event);

      expect(await countersOf(referrerId, merchantId)).toEqual({
        friendBagCount: 1,
        businessOrderCount: 1,
        goalCount: 1,
        seasonBagProgress: 1,
        merchantScore: 1,
      });
    });

    it('the same event processed twice at the same moment changes each counter once', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      const event = completed(userId, orderId, merchantId, 1);

      await Promise.all([
        listener.handleOrderCompletedLegacy(event),
        listener.handleOrderCompletedLegacy(event),
      ]);

      expect(await countersOf(referrerId, merchantId)).toEqual({
        friendBagCount: 1,
        businessOrderCount: 1,
        goalCount: 1,
        seasonBagProgress: 1,
        merchantScore: 1,
      });
    });

    // The business count fails on the first delivery (a failed write): the
    // steps after it still run, and the redelivery finishes the one that
    // failed, counting nothing twice. (The sweep that retries it without a
    // redelivery: order-completion-retry.integration.spec.ts.)
    it('a redelivery after a delivery that stopped part way finishes it, counting nothing twice', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      const event = completed(userId, orderId, merchantId, 1);
      jest
        .spyOn(gamification, 'updateBusinessOrderCount')
        .mockRejectedValueOnce(new Error('process stopped'));

      await listener.handleOrderCompletedLegacy(event);
      expect(await countersOf(referrerId, merchantId)).toMatchObject({
        friendBagCount: 1,
        businessOrderCount: 0,
        goalCount: 1,
      });

      await listener.handleOrderCompletedLegacy(event);
      await listener.handleOrderCompletedLegacy(event);

      expect(await countersOf(referrerId, merchantId)).toEqual({
        friendBagCount: 1,
        businessOrderCount: 1,
        goalCount: 1,
        seasonBagProgress: 1,
        merchantScore: 1,
      });
    });

    /** The first write that completes a referral of `kind` throws, once: a process stopping there. */
    const stopOnceAtCompletion = (
      kind: 'friendReferrals' | 'businessReferrals',
    ): (() => boolean) => {
      const real = accounts.findOneAndUpdate.bind(accounts) as unknown as (
        ...args: unknown[]
      ) => unknown;
      let stopped = false;
      jest.spyOn(accounts, 'findOneAndUpdate').mockImplementation(((
        filter: unknown,
        update: { $set?: Row },
        options: unknown,
      ) => {
        if (!stopped && update.$set?.[`${kind}.$.status`] !== undefined) {
          stopped = true;
          throw new Error('process stopped');
        }
        return real(filter, update, options);
      }) as never);
      return () => stopped;
    };

    // A friend referral needs 2 bags. The first delivery counted them and
    // stopped before claiming the completion: the redelivery claims it, once.
    it('a referral that reached its count before the delivery stopped completes on the redelivery', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      const event = completed(userId, orderId, merchantId, 2);
      const stopped = stopOnceAtCompletion('friendReferrals');

      await listener.handleOrderCompletedLegacy(event);
      expect(stopped()).toBe(true);
      await listener.handleOrderCompletedLegacy(event);

      const referrer = await stored(referrerId);
      const friend = ((referrer['friendReferrals'] ?? []) as Row[])[0] ?? {};
      expect(friend).toMatchObject({ friendBagCount: 2, status: 'completed' });
      expect(await rowsWithCode(referrerId, 'FRIEND_REFERRAL')).toHaveLength(1);
    });

    // A business referral needs 14 orders. This order is the 14th: the first
    // delivery counted it and stopped before the completion, the redelivery
    // completes it without counting the order again.
    it('a business referral that reached its count before the delivery stopped completes on the redelivery', async () => {
      const { userId, referrerId, merchantId, orderId } = await setUp();
      await accounts.updateOne(
        { userId: new Types.ObjectId(referrerId) },
        { $set: { 'businessReferrals.0.businessOrderCount': 13 } },
      );
      const event = completed(userId, orderId, merchantId, 1);
      const stopped = stopOnceAtCompletion('businessReferrals');

      await listener.handleOrderCompletedLegacy(event);
      expect(stopped()).toBe(true);
      await listener.handleOrderCompletedLegacy(event);

      const referrer = await stored(referrerId);
      const business = ((referrer['businessReferrals'] ?? []) as Row[])[0] ?? {};
      expect(business).toMatchObject({ businessOrderCount: 14, status: 'completed' });
      expect(await rowsWithCode(referrerId, 'BUSINESS_REFERRAL')).toHaveLength(1);
    });
  });
});
