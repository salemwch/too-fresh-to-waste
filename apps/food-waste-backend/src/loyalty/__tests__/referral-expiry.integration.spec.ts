/**
 * Referral windows, against a real MongoDB replica set.
 *
 * A referral pays only if the friend buys, or the business sells, enough bags
 * before its `expiresAt`. Completion did not check that date: it trusted the
 * midnight sweep to have marked overdue referrals EXPIRED, and until the sweep
 * ran (or forever, on an instance asleep at every tick) an overdue referral
 * still paid. The business path also paid before claiming, from a document it
 * had read, so two sales confirmed together could both pay the bonus.
 *
 * The points ledger is LoyaltyService's concern and is counted, not run; every
 * referral read and write here is real.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  BusinessReferralStatus,
  FriendReferralStatus,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import { GAMIFICATION_CONSTANTS, GamificationService } from '../services/gamification.service';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';

const MONGO_URI = requireMongoTestUri();
const DAY_MS = 24 * 60 * 60 * 1000;
const FRIEND_BAGS = GAMIFICATION_CONSTANTS.FRIEND_REFERRAL_BAGS_REQUIRED;
const BUSINESS_BAGS = GAMIFICATION_CONSTANTS.BUSINESS_REFERRAL_ORDERS_REQUIRED;

describe('Referral windows - against a real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let seasons: Model<VotingCycleDocument>;
  let service: GamificationService;
  let addPoints: jest.Mock;
  let logError: jest.Mock;

  const referrerWith = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const userId = new Types.ObjectId();
    await accounts.collection.insertOne({
      userId,
      points: 0,
      friendReferrals: [],
      businessReferrals: [],
      friendReferralsCompleted: 0,
      businessReferralsCompleted: 0,
      ...fields,
    } as never);
    return userId;
  };

  const friendReferral = (friendUserId: Types.ObjectId, expiresInMs: number, bags = 0) => ({
    friendUserId,
    referredAt: new Date(Date.now() - DAY_MS),
    expiresAt: new Date(Date.now() + expiresInMs),
    friendBagCount: bags,
    status: FriendReferralStatus.PENDING,
    pointsAwarded: 0,
  });

  const businessReferral = (
    businessUserId: Types.ObjectId,
    expiresInMs: number,
    fields: Record<string, unknown> = {},
  ) => ({
    businessUserId,
    referredAt: new Date(Date.now() - DAY_MS),
    expiresAt: new Date(Date.now() + expiresInMs),
    businessOrderCount: 0,
    status: BusinessReferralStatus.PENDING,
    pointsAwarded: 0,
    ...fields,
  });

  const accountOf = async (userId: Types.ObjectId) => {
    const doc = await accounts.findOne({ userId }).lean();
    return doc;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `referral_expiry_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    accounts = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    // The stats read the season for the streak caps; none is stored here.
    seasons = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
  }, 60_000);

  beforeEach(async () => {
    await accounts.deleteMany({});
    addPoints = jest.fn().mockResolvedValue({});
    logError = jest.fn();
    service = Object.create(GamificationService.prototype) as GamificationService;
    Object.assign(service, {
      loyaltyModel: accounts,
      seasonModel: seasons,
      // The bonus credit, inside the claim's transaction.
      loyaltyService: {
        creditPointsInTransaction: addPoints,
        afterPointsCredited: jest.fn().mockResolvedValue(undefined),
      },
      logger: { log: jest.fn(), warn: jest.fn(), error: logError },
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('friend referral', () => {
    it('pays when the friend buys enough bags inside the window', async () => {
      const friend = new Types.ObjectId();
      const referrer = await referrerWith({ friendReferrals: [friendReferral(friend, DAY_MS)] });

      await service.updateFriendBagCount(friend.toHexString(), FRIEND_BAGS, new Date());

      expect(addPoints).toHaveBeenCalledTimes(1);
      expect((await accountOf(referrer))?.friendReferrals[0]).toMatchObject({
        status: FriendReferralStatus.COMPLETED,
      });
    });

    it('does not pay an overdue referral the sweep has not expired yet', async () => {
      const friend = new Types.ObjectId();
      const referrer = await referrerWith({
        friendReferrals: [friendReferral(friend, -DAY_MS, FRIEND_BAGS - 1)],
      });

      await service.updateFriendBagCount(friend.toHexString(), 1, new Date());

      expect(addPoints).not.toHaveBeenCalled();
      expect((await accountOf(referrer))?.friendReferrals[0]).toMatchObject({
        status: FriendReferralStatus.PENDING,
        friendBagCount: FRIEND_BAGS - 1,
      });
    });

    it('pays for bags bought before the deadline but processed after it', async () => {
      const friend = new Types.ObjectId();
      await referrerWith({ friendReferrals: [friendReferral(friend, -DAY_MS)] });

      await service.updateFriendBagCount(
        friend.toHexString(),
        FRIEND_BAGS,
        new Date(Date.now() - 2 * DAY_MS),
      );

      expect(addPoints).toHaveBeenCalledTimes(1);
    });

    it('pays once when the bags that cross the line are confirmed together', async () => {
      const friend = new Types.ObjectId();
      await referrerWith({ friendReferrals: [friendReferral(friend, DAY_MS, FRIEND_BAGS - 1)] });

      await Promise.all(
        Array.from({ length: 4 }, async () => {
          await service.updateFriendBagCount(friend.toHexString(), 1, new Date());
        }),
      );

      expect(addPoints).toHaveBeenCalledTimes(1);
    });
  });

  describe('business referral', () => {
    it('starts the 30-day window at the first sale', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [businessReferral(business, DAY_MS)],
      });
      const soldAt = new Date();

      await service.updateBusinessOrderCount(business.toHexString(), 1, soldAt);

      const referral = (await accountOf(referrer))?.businessReferrals[0];
      expect(referral).toMatchObject({ businessOrderCount: 1, firstSaleAt: soldAt });
      expect(referral?.expiresAt.getTime()).toBe(
        soldAt.getTime() + GAMIFICATION_CONSTANTS.BUSINESS_REFERRAL_EXPIRY_DAYS * DAY_MS,
      );
    });

    it('keeps the first sale and its window on later sales', async () => {
      const business = new Types.ObjectId();
      const firstSaleAt = new Date(Date.now() - 3 * DAY_MS);
      const expiresAt = new Date(Date.now() + 27 * DAY_MS);
      const referrer = await referrerWith({
        businessReferrals: [
          businessReferral(business, 0, { firstSaleAt, expiresAt, businessOrderCount: 2 }),
        ],
      });

      await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());

      expect((await accountOf(referrer))?.businessReferrals[0]).toMatchObject({
        businessOrderCount: 3,
        firstSaleAt,
        expiresAt,
      });
    });

    it('does not start a referral whose first sale came after the deadline', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [businessReferral(business, -DAY_MS)],
      });

      await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());

      const referral = (await accountOf(referrer))?.businessReferrals[0];
      expect(referral).toMatchObject({ businessOrderCount: 0 });
      expect(referral?.firstSaleAt).toBeUndefined();
    });

    it('pays when the business sells enough bags inside its window', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [
          businessReferral(business, DAY_MS, {
            firstSaleAt: new Date(Date.now() - DAY_MS),
            businessOrderCount: BUSINESS_BAGS - 1,
          }),
        ],
      });

      await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());

      expect(addPoints).toHaveBeenCalledTimes(1);
      const account = await accountOf(referrer);
      expect(account?.businessReferrals[0]).toMatchObject({
        status: BusinessReferralStatus.COMPLETED,
        businessOrderCount: BUSINESS_BAGS,
        pointsAwarded: GAMIFICATION_CONSTANTS.BUSINESS_REFERRAL_POINTS,
      });
      expect(account?.businessReferralsCompleted).toBe(1);
    });

    it('does not pay an overdue referral the sweep has not expired yet', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [
          businessReferral(business, -DAY_MS, {
            firstSaleAt: new Date(Date.now() - 31 * DAY_MS),
            businessOrderCount: BUSINESS_BAGS - 1,
          }),
        ],
      });

      await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());

      expect(addPoints).not.toHaveBeenCalled();
      expect((await accountOf(referrer))?.businessReferrals[0]).toMatchObject({
        status: BusinessReferralStatus.PENDING,
        businessOrderCount: BUSINESS_BAGS - 1,
      });
    });

    it('pays once when the sales that cross the line are confirmed together', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [
          businessReferral(business, DAY_MS, {
            firstSaleAt: new Date(Date.now() - DAY_MS),
            businessOrderCount: BUSINESS_BAGS - 1,
          }),
        ],
      });

      await Promise.all(
        Array.from({ length: 4 }, async () => {
          await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());
        }),
      );

      expect(addPoints).toHaveBeenCalledTimes(1);
      expect((await accountOf(referrer))?.businessReferralsCompleted).toBe(1);
    });

    it('counts concurrent sales without losing any', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [businessReferral(business, DAY_MS)],
      });

      await Promise.all(
        Array.from({ length: 5 }, async () => {
          await service.updateBusinessOrderCount(business.toHexString(), 1, new Date());
        }),
      );

      expect((await accountOf(referrer))?.businessReferrals[0]).toMatchObject({
        businessOrderCount: 5,
      });
    });
  });

  describe('around the edges', () => {
    it('judges an unreadable completion time as now', async () => {
      const friend = new Types.ObjectId();
      await referrerWith({ friendReferrals: [friendReferral(friend, DAY_MS)] });

      await service.updateFriendBagCount(friend.toHexString(), FRIEND_BAGS, new Date('not a date'));

      expect(addPoints).toHaveBeenCalledTimes(1);
    });

    it('records the friend referral as completed when the qualifying order was', async () => {
      const friend = new Types.ObjectId();
      const referrer = await referrerWith({ friendReferrals: [friendReferral(friend, DAY_MS)] });
      const pickedUpAt = new Date(Date.now() - 60 * 60 * 1000);

      await service.updateFriendBagCount(friend.toHexString(), FRIEND_BAGS, pickedUpAt);

      expect((await accountOf(referrer))?.friendReferrals[0]?.completedAt).toEqual(pickedUpAt);
    });

    it('moves the window back to an earlier sale processed after a later one', async () => {
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        businessReferrals: [businessReferral(business, DAY_MS)],
      });
      const earlier = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const later = new Date(Date.now() - 60 * 60 * 1000);

      await service.updateBusinessOrderCount(business.toHexString(), 1, later);
      await service.updateBusinessOrderCount(business.toHexString(), 1, earlier);

      const referral = (await accountOf(referrer))?.businessReferrals[0];
      expect(referral).toMatchObject({ businessOrderCount: 2, firstSaleAt: earlier });
      expect(referral?.expiresAt.getTime()).toBe(
        earlier.getTime() + GAMIFICATION_CONSTANTS.BUSINESS_REFERRAL_EXPIRY_DAYS * DAY_MS,
      );
    });

    // The claim and its payment commit together (W-A, 2026-10-26). A failed
    // payment used to leave the referral COMPLETED and unpaid, logged only.
    it('a bonus that fails to pay leaves the referral PENDING, throws for the retry, and the retry pays it once', async () => {
      addPoints.mockRejectedValueOnce(new Error('ledger down'));
      const friend = new Types.ObjectId();
      const referrer = await referrerWith({ friendReferrals: [friendReferral(friend, DAY_MS)] });

      await expect(
        service.updateFriendBagCount(friend.toHexString(), FRIEND_BAGS, new Date()),
      ).rejects.toThrow(`referrer ${referrer.toHexString()}: ledger down`);
      expect((await accountOf(referrer))?.friendReferrals[0]).toMatchObject({
        status: FriendReferralStatus.PENDING,
        friendBagCount: FRIEND_BAGS,
      });

      // The order's retry: the same order, so its bags are not counted again.
      await service.updateFriendBagCount(friend.toHexString(), 0, new Date());
      await service.updateFriendBagCount(friend.toHexString(), 0, new Date());

      expect((await accountOf(referrer))?.friendReferrals[0]).toMatchObject({
        status: FriendReferralStatus.COMPLETED,
        friendBagCount: FRIEND_BAGS,
      });
      expect(addPoints).toHaveBeenCalledTimes(2);
    });
  });

  describe('the expiry sweep', () => {
    const sweep = async () => {
      await (
        service as unknown as { runStaleReferralExpiry(): Promise<void> }
      ).runStaleReferralExpiry();
    };

    it('waits out the event delay before expiring, so an in-time sale still in flight counts', async () => {
      const friend = new Types.ObjectId();
      await referrerWith({ friendReferrals: [friendReferral(friend, -60 * 60 * 1000)] });

      await sweep();
      // The bags were bought two hours ago, before the deadline an hour ago.
      await service.updateFriendBagCount(
        friend.toHexString(),
        FRIEND_BAGS,
        new Date(Date.now() - 2 * 60 * 60 * 1000),
      );

      expect(addPoints).toHaveBeenCalledTimes(1);
    });

    it('expires a referral once its deadline is a full event delay behind', async () => {
      const friend = new Types.ObjectId();
      const business = new Types.ObjectId();
      const referrer = await referrerWith({
        friendReferrals: [friendReferral(friend, -2 * DAY_MS)],
        businessReferrals: [businessReferral(business, -2 * DAY_MS)],
      });

      await sweep();

      const account = await accountOf(referrer);
      expect(account?.friendReferrals[0]?.status).toBe(FriendReferralStatus.EXPIRED);
      expect(account?.businessReferrals[0]?.status).toBe(BusinessReferralStatus.EXPIRED);
    });

    it('does not show an overdue referral as pending while the sweep waits', async () => {
      const open = new Types.ObjectId();
      const overdue = new Types.ObjectId();
      const referrer = await referrerWith({
        referralCode: 'TEST',
        friendReferrals: [friendReferral(open, DAY_MS), friendReferral(overdue, -60 * 60 * 1000)],
        businessReferrals: [businessReferral(new Types.ObjectId(), -60 * 60 * 1000)],
      });

      const stats = await service.getGamificationStats(referrer.toHexString());

      expect(stats.friendReferrals.pending).toBe(1);
      expect(stats.friendReferrals.pendingDetails).toHaveLength(1);
      expect(stats.businessReferrals.pending).toBe(0);
    });
  });
});
