/**
 * Points transactions carry a reason code, against a real MongoDB replica set.
 *
 * `reason` is English text the backend writes, and the app showed it as-is, so
 * French and Arabic readers read English. Each new transaction now also stores
 * `reasonCode` (what it was for) and `reasonParams` (the numbers in it), which
 * the app translates.
 *
 * This is the expand step: `reason` is still written, in English, because
 * older app versions read it, and rows stored before this keep only `reason`
 * (no backfill). Both halves are asserted here.
 *
 * The codes are asserted as the literal strings stored, because those strings
 * are the contract with the apps (`PointReasonCode` in packages/shared).
 * Every service, listener and controller below is the real one; only the
 * collaborators outside the points ledger (donation pool, leaderboard cache,
 * community goal, voting) are stubbed.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderCompletedEvent } from '../../common/events';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { MonthlyBagGoalService } from '../../community-goal/community-goal.service';
import type { DonationsService } from '../../donations/donations.service';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import type { OrderDocument } from '../../orders/schemas/order.schema';
import type { ReferredIdentityDocument } from '../schemas/referred-identity.schema';
import type { UserDocument } from '../../users/schemas/user.schema';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import type { VotingService } from '../../voting/voting.service';
import type { AddPointsDto } from '../dto/loyalty-account.dto';
import { OrderEventsListener } from '../listeners/order-events.listener';
import { LoyaltyController } from '../loyalty.controller';
import { LoyaltyService } from '../loyalty.service';
import {
  BusinessReferralStatus,
  FriendReferralStatus,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GAMIFICATION_CONSTANTS, GamificationService } from '../services/gamification.service';
import type { HeroWallService } from '../services/hero-wall.service';
import type { LeaderboardNotificationService } from '../services/leaderboard-notification.service';
import type { PrizeClaimService } from '../services/prize-claim.service';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

/** A stored row, read as data: the test must compile against the old schema too. */
type Row = Record<string, unknown>;

describe('Points transaction reason codes - against a real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let seasons: Model<VotingCycleDocument>;
  let loyalty: LoyaltyService;
  let gamification: GamificationService;
  let listener: OrderEventsListener;
  let controller: LoyaltyController;

  const accountFor = async (fields: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
    const userId = new Types.ObjectId();
    await accounts.create({ userId, ...fields });
    return userId;
  };

  const historyOf = async (userId: Types.ObjectId): Promise<Row[]> => {
    const doc = await accounts.findOne({ userId }).lean();
    return (doc?.pointsHistory ?? []) as unknown as Row[];
  };

  const lastRowOf = async (userId: Types.ObjectId): Promise<Row | undefined> => {
    const rows = await historyOf(userId);
    return rows.at(-1);
  };

  /** An order.completed with no deliveryMode: the shape queued before it existed. */
  const pickup = (userId: Types.ObjectId, bags: number) =>
    new OrderCompletedEvent(
      new Types.ObjectId().toHexString(),
      userId.toHexString(),
      new Types.ObjectId().toHexString(),
      new Types.ObjectId().toHexString(),
      30,
      new Date(),
      { itemCount: bags },
    );

  const completed = (userId: Types.ObjectId, bags: number, deliveryMode: 'pickup' | 'delivery') =>
    new OrderCompletedEvent(
      new Types.ObjectId().toHexString(),
      userId.toHexString(),
      new Types.ObjectId().toHexString(),
      new Types.ObjectId().toHexString(),
      30,
      new Date(),
      { itemCount: bags, deliveryMode },
    );

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `point_reason_codes_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    accounts = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    await accounts.init();
    // No cycle is ever stored here: no season, so the streak caps never reset.
    seasons = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
  }, 60_000);

  beforeEach(async () => {
    await accounts.deleteMany({});

    const donations = {
      getActivePool: jest.fn().mockResolvedValue({ _id: new Types.ObjectId() }),
      donationPoolModel: { findByIdAndUpdate: jest.fn().mockResolvedValue(null) },
    };
    loyalty = new LoyaltyService(
      accounts,
      {} as unknown as Model<OrderDocument>,
      donations as unknown as DonationsService,
      {} as unknown as LeaderboardCacheService,
      {} as unknown as LeaderboardNotificationService,
    );
    gamification = new GamificationService(
      accounts,
      {} as unknown as Model<ReferredIdentityDocument>,
      {} as unknown as Model<UserDocument>,
      loyalty,
      {} as unknown as CronLockService,
      seasons,
    );
    listener = new OrderEventsListener(
      loyalty,
      gamification,
      {
        incrementBagCount: jest.fn().mockResolvedValue(undefined),
      } as unknown as MonthlyBagGoalService,
      {
        incrementMerchantScore: jest.fn().mockResolvedValue(undefined),
      } as unknown as LeaderboardCacheService,
      {
        incrementSeasonBagProgress: jest.fn().mockResolvedValue(undefined),
      } as unknown as VotingService,
    );
    controller = new LoyaltyController(
      loyalty,
      gamification,
      {} as unknown as PrizeClaimService,
      {} as unknown as HeroWallService,
    );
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

  afterAll(async () => {
    Logger.overrideLogger(['log', 'error', 'warn', 'debug', 'verbose']);
    await connection.dropDatabase();
    await connection.close();
  });

  describe('order pickup', () => {
    it.each([1, 3])('stores the code and the bag count for %i bag(s)', async bags => {
      const userId = await accountFor();

      await listener.handleOrderCompletedLegacy(pickup(userId, bags));

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        type: 'earned',
        reasonCode: 'ORDER_PICKUP',
        reason: `Order pickup completed - ${bags} bag(s)`,
        bagCount: bags,
      });
      expect(row?.['reasonParams']).toEqual({ bags });
    });

    it.each([1, 3])(
      'codes a delivered order as a delivery for %i bag(s), not a pickup',
      async bags => {
        const userId = await accountFor();

        await listener.handleOrderCompletedLegacy(completed(userId, bags, 'delivery'));

        const row = await lastRowOf(userId);
        expect(row).toMatchObject({
          type: 'earned',
          reasonCode: 'ORDER_DELIVERY',
          reason: `Order delivered - ${bags} bag(s)`,
          bagCount: bags,
        });
        expect(row?.['reasonParams']).toEqual({ bags });
      },
    );

    it('codes a delivered order the same when it arrives through RabbitMQ', async () => {
      const userId = await accountFor();

      // Exactly what the broker delivers: the event after a JSON round trip.
      await listener.handleOrderCompletedRabbitMQ(
        JSON.parse(JSON.stringify(completed(userId, 2, 'delivery'))) as object,
      );

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({ reasonCode: 'ORDER_DELIVERY', reasonParams: { bags: 2 } });
    });

    it('codes an order marked pickup as a pickup', async () => {
      const userId = await accountFor();

      await listener.handleOrderCompletedLegacy(completed(userId, 2, 'pickup'));

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'ORDER_PICKUP',
        reason: 'Order pickup completed - 2 bag(s)',
      });
    });

    it('codes the row on the fallback path that creates the account first', async () => {
      const userId = new Types.ObjectId();

      await listener.handleOrderCompletedLegacy(pickup(userId, 2));

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'ORDER_PICKUP',
        reason: 'Order pickup completed - 2 bag(s)',
      });
      expect(row?.['reasonParams']).toEqual({ bags: 2 });
    });

    it('sends the code and params in the account GET /loyalty/account returns', async () => {
      const userId = await accountFor();
      await listener.handleOrderCompletedLegacy(pickup(userId, 3));

      // What the controller hands to the response: the document, serialised.
      const account = await loyalty.getLoyaltyAccountWithBagCount(userId.toHexString());
      const sent = JSON.parse(JSON.stringify(account)) as { pointsHistory: Row[] };

      expect(sent.pointsHistory.at(-1)).toMatchObject({
        reason: 'Order pickup completed - 3 bag(s)',
        reasonCode: 'ORDER_PICKUP',
        reasonParams: { bags: 3 },
      });
    });
  });

  describe('account creation', () => {
    it('codes the welcome bonus, with no params', async () => {
      const userId = new Types.ObjectId();

      await loyalty.createLoyaltyAccount({ userId: userId.toHexString() });

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({ reasonCode: 'WELCOME_BONUS', reason: 'Welcome bonus' });
      expect(row).not.toHaveProperty('reasonParams');
    });

    it("codes the referrer's signup referral bonus", async () => {
      const referrer = await accountFor();
      const userId = new Types.ObjectId();

      await loyalty.createLoyaltyAccount({
        userId: userId.toHexString(),
        referredBy: referrer.toHexString(),
      });

      const row = await lastRowOf(referrer);
      expect(row).toMatchObject({ reasonCode: 'REFERRAL_BONUS', reason: 'Referral bonus' });
      expect(row).not.toHaveProperty('reasonParams');
    });
  });

  describe('gamification', () => {
    it('codes the daily login streak with the day reached', async () => {
      const now = new Date();
      const userId = await accountFor({
        loginStreak: {
          currentStreak: 4,
          lastLoginDate: new Date(now.getTime() - 30 * HOUR_MS),
          longestStreak: 4,
        },
      });

      const result = await gamification.recordDailyLogin(userId.toHexString());

      expect(result).toEqual({ streakDays: 5, pointsAwarded: 2 });
      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'DAILY_LOGIN_STREAK',
        reason: 'Daily login streak - Day 5',
      });
      expect(row?.['reasonParams']).toEqual({ day: 5 });
    });

    it('codes a review award, keeping its order id', async () => {
      const userId = await accountFor();
      const orderId = new Types.ObjectId();

      const result = await payReview(userId.toHexString(), orderId.toHexString());

      expect(result.awarded).toBe(true);
      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'REVIEW_SUBMITTED',
        reason: 'Review submitted for order',
        orderId,
      });
      expect(row).not.toHaveProperty('reasonParams');
    });

    it('codes a completed purchase streak with its bags and days', async () => {
      const userId = await accountFor();
      const bags = GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED;

      const result = await gamification.updatePurchaseStreak(userId.toHexString(), bags);

      expect(result.completed).toBe(true);
      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'PURCHASE_STREAK',
        reason: `Purchase streak completed: ${bags} bags in 15 days`,
      });
      expect(row?.['reasonParams']).toEqual({
        bags,
        days: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_DAYS,
      });
    });

    it('codes a completed friend referral with the bags the friend bought', async () => {
      const friend = new Types.ObjectId();
      const bags = GAMIFICATION_CONSTANTS.FRIEND_REFERRAL_BAGS_REQUIRED;
      const referrer = await accountFor({
        friendReferrals: [
          {
            friendUserId: friend,
            referredAt: new Date(Date.now() - DAY_MS),
            expiresAt: new Date(Date.now() + DAY_MS),
            friendBagCount: 0,
            status: FriendReferralStatus.PENDING,
            pointsAwarded: 0,
          },
        ],
      });

      await gamification.updateFriendBagCount(friend.toHexString(), bags, new Date());

      const row = await lastRowOf(referrer);
      expect(row).toMatchObject({
        reasonCode: 'FRIEND_REFERRAL',
        reason: `Friend referral completed: Friend bought ${bags} bags`,
      });
      expect(row?.['reasonParams']).toEqual({ bags });
    });

    it('codes a completed business referral with the bags the business sold', async () => {
      const business = new Types.ObjectId();
      const bags = GAMIFICATION_CONSTANTS.BUSINESS_REFERRAL_ORDERS_REQUIRED;
      const referrer = await accountFor({
        businessReferrals: [
          {
            businessUserId: business,
            referredAt: new Date(Date.now() - DAY_MS),
            expiresAt: new Date(Date.now() + DAY_MS),
            businessOrderCount: 0,
            status: BusinessReferralStatus.PENDING,
            pointsAwarded: 0,
          },
        ],
      });

      await gamification.updateBusinessOrderCount(business.toHexString(), bags, new Date());

      const row = await lastRowOf(referrer);
      expect(row).toMatchObject({
        reasonCode: 'BUSINESS_REFERRAL',
        reason: `Business referral completed: Business sold ${bags} bags`,
      });
      expect(row?.['reasonParams']).toEqual({ bags });
    });
  });

  describe('free text', () => {
    it('codes admin points as an adjustment and keeps the typed reason as typed', async () => {
      const userId = await accountFor();
      const dto: AddPointsDto = { amount: 25, reason: 'Geste commercial - retrait en retard' };

      await controller.addPoints(userId.toHexString(), dto);

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        reasonCode: 'ADMIN_ADJUSTMENT',
        reason: 'Geste commercial - retrait en retard',
      });
      expect(row).not.toHaveProperty('reasonParams');
    });

    it('codes a donation with no message, keeping the English default', async () => {
      const userId = await accountFor({ totalPoints: 500, availablePoints: 500 });

      await loyalty.donatePoints(userId.toHexString(), { amount: 100, isAnonymous: false });

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        type: 'donated',
        reasonCode: 'DONATION',
        reason: 'Donated to community food relief',
      });
      expect(row).not.toHaveProperty('reasonParams');
    });

    it("codes a donation with the donor's message apart, keeping the message as typed", async () => {
      const userId = await accountFor({ totalPoints: 500, availablePoints: 500 });

      await loyalty.donatePoints(userId.toHexString(), {
        amount: 100,
        isAnonymous: false,
        message: 'Pour les familles de Sfax',
      });

      const row = await lastRowOf(userId);
      expect(row).toMatchObject({
        type: 'donated',
        reasonCode: 'DONATION_MESSAGE',
        reason: 'Pour les familles de Sfax',
      });
    });

    it.each([[''], ['   '], ['\n\t ']])(
      'codes a donation whose message is %j as one with no message, so no app shows an empty quote',
      async message => {
        const userId = await accountFor({ totalPoints: 500, availablePoints: 500 });

        await loyalty.donatePoints(userId.toHexString(), {
          amount: 100,
          isAnonymous: false,
          message,
        });

        const row = await lastRowOf(userId);
        expect(row).toMatchObject({
          type: 'donated',
          reasonCode: 'DONATION',
          reason: 'Donated to community food relief',
        });
      },
    );
  });

  describe('rows stored before codes existed (no backfill)', () => {
    const legacyRow = {
      amount: 10,
      type: 'earned',
      reason: 'Order pickup completed - 1 bag(s)',
      createdAt: new Date('2026-01-10T10:00:00.000Z'),
    };

    /** Written past Mongoose, exactly as the old schema stored a row. */
    const storeLegacyRow = async (userId: Types.ObjectId): Promise<void> => {
      await accounts.collection.updateOne({ userId }, {
        $push: { pointsHistory: legacyRow },
      } as never);
    };

    it('reads an old row without inventing a code or params', async () => {
      const userId = await accountFor();
      await storeLegacyRow(userId);

      const account = await loyalty.getLoyaltyAccount(userId.toHexString());

      const [row] = (account.toJSON() as unknown as { pointsHistory: Row[] }).pointsHistory;
      expect(row).toMatchObject({ reason: legacyRow.reason });
      expect(row).not.toHaveProperty('reasonCode');
      expect(row).not.toHaveProperty('reasonParams');
    });

    it('codes a new award and leaves the old row as it was', async () => {
      const userId = await accountFor();
      await storeLegacyRow(userId);

      await listener.handleOrderCompletedLegacy(pickup(userId, 2));

      const [old, fresh] = await historyOf(userId);
      expect(old).toEqual(legacyRow);
      expect(fresh).toMatchObject({ reasonCode: 'ORDER_PICKUP', reasonParams: { bags: 2 } });
    });
  });
});
