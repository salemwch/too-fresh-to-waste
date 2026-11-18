/**
 * The donation pool never ends (owner, 2026-11-18): its five goals run in
 * order, a funded goal opens the next with the overflow, and after MEDICINE
 * the next round starts again at TSHIRTS. Against a real MongoDB replica set,
 * because every pool movement is transactional.
 *
 * What these tests pin down:
 *
 * - funding MEDICINE opens TSHIRTS of the next round, overflow included;
 * - no pool is created at boot; a write opens the next pool when none is
 *   ACTIVE, continuing from the newest stored one (a funded goal, or a round
 *   left waiting by the old SEASON_COMPLETE stop), never back at round 1;
 * - each caller that needs a pool goes through that opener: an order's
 *   donation, a points donation, the admin's pool settings;
 * - a goal whose successor failed to save stays fundable, and the next
 *   donation finishes the rotation;
 * - the next goal's target is the price the admin set for it;
 * - a points donation is one transaction: points, pool and TFTW's ledger row.
 *
 * Money is conserved throughout: the pools hold exactly what was donated, and
 * the DONATION ledger rows add up to the same total.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { DonationGoalCategory } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { LoyaltyService } from '../../loyalty/loyalty.service';
import {
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../../loyalty/schemas/loyalty-account.schema';
import type { LeaderboardNotificationService } from '../../loyalty/services/leaderboard-notification.service';
import type { OrderDocument } from '../../orders/schemas/order.schema';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../payments/schemas/platform-transaction.schema';
import { GOAL_SEQUENCE } from '../constants/goal-sequence.constant';
import { DonationsService } from '../donations.service';
import { DEFAULT_CATEGORY_PRICES } from '../interfaces/donation.interface';
import {
  DonationPoolSchema,
  DonationPoolStatus,
  type DonationPool,
  type DonationPoolDocument,
} from '../schemas/donation-pool.schema';
import {
  DonationPoolSnapshotSchema,
  type DonationPoolSnapshotDocument,
} from '../schemas/donation-pool-snapshot.schema';
import { UserDonationSchema, type UserDonationDocument } from '../schemas/user-donation.schema';

const MONGO_URI = requireMongoTestUri();

const { TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES, MEDICINE } = DonationGoalCategory;

/** The default target of a goal, as the opener computes it with no price set. */
const defaultTarget = (category: DonationGoalCategory): number =>
  DEFAULT_CATEGORY_PRICES[category].itemPrice * DEFAULT_CATEGORY_PRICES[category].targetCount;

describe('Donation pool rounds - against a real MongoDB', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let accountModel: Model<LoyaltyAccountDocument>;
  let service: DonationsService;
  const queue = { add: jest.fn().mockResolvedValue(undefined) };

  const USER_ID = new Types.ObjectId();

  const build = (): DonationsService =>
    new DonationsService(
      poolModel,
      snapshotModel,
      donationModel,
      platformTxModel,
      queue as never,
      { runExclusive: jest.fn() } as unknown as CronLockService,
    );

  /** A stored pool, at the goal's position in the round. */
  const storePool = async (
    category: DonationGoalCategory,
    season: number,
    status: DonationPoolStatus,
    fields: Partial<DonationPool> = {},
  ) => {
    const goalIndex = GOAL_SEQUENCE.indexOf(category);
    const target = defaultTarget(category);
    const pool = await poolModel.create({
      currentAmount: status === DonationPoolStatus.ACTIVE ? 0 : target,
      targetAmount: target,
      status,
      activeGoalCategory: category,
      startDate: new Date(),
      season,
      goalIndex,
      completedGoals: GOAL_SEQUENCE.slice(0, goalIndex),
      isArchived: status === DonationPoolStatus.ARCHIVED,
      ...fields,
    });
    return pool;
  };

  const donate = async (amount: number) => {
    const donation = await service.createDonation({
      userId: USER_ID,
      orderId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      amount,
    });
    return donation;
  };

  const activePools = () =>
    poolModel.find({ status: DonationPoolStatus.ACTIVE, isArchived: false }).lean();

  /** What every pool holds, and what TFTW pledged: both are what was donated. */
  const poolsTotal = async () => {
    const pools = await poolModel.find().lean();
    return parseFloat(pools.reduce((sum, p) => sum + p.currentAmount, 0).toFixed(3));
  };
  const ledgerTotal = async () => {
    const rows = await platformTxModel.find({ type: 'DONATION' }).lean();
    return parseFloat(rows.reduce((sum, r) => sum + r.amount, 0).toFixed(3));
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_pool_rounds_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    poolModel = connection.model(
      'DonationPool',
      DonationPoolSchema,
    ) as unknown as Model<DonationPoolDocument>;
    snapshotModel = connection.model(
      'DonationPoolSnapshot',
      DonationPoolSnapshotSchema,
    ) as unknown as Model<DonationPoolSnapshotDocument>;
    donationModel = connection.model(
      'UserDonation',
      UserDonationSchema,
    ) as unknown as Model<UserDonationDocument>;
    platformTxModel = connection.model(
      'PlatformTransaction',
      PlatformTransactionSchema,
    ) as unknown as Model<PlatformTransactionDocument>;
    accountModel = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    // Collections and the single-active-pool index must exist before a
    // transaction writes to them.
    await Promise.all([
      poolModel.syncIndexes(),
      snapshotModel.syncIndexes(),
      donationModel.syncIndexes(),
      platformTxModel.syncIndexes(),
      accountModel.syncIndexes(),
    ]);
  }, 60_000);

  beforeEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      poolModel.deleteMany({}),
      snapshotModel.deleteMany({}),
      donationModel.deleteMany({}).setOptions({ includeDeleted: true }),
      platformTxModel.deleteMany({}),
      accountModel.deleteMany({}),
    ]);
    service = build();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('the round never ends', () => {
    it('funding MEDICINE opens TSHIRTS of the next round, with the overflow', async () => {
      await storePool(MEDICINE, 2, DonationPoolStatus.ACTIVE, { currentAmount: 2400 });

      await donate(150);

      const medicine = await poolModel.findOne({ activeGoalCategory: MEDICINE }).lean();
      expect(medicine).toMatchObject({ status: DonationPoolStatus.FUNDED, currentAmount: 2500 });
      const active = await activePools();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        activeGoalCategory: TSHIRTS,
        season: 3,
        goalIndex: 0,
        completedGoals: [],
        currentAmount: 50,
        targetAmount: defaultTarget(TSHIRTS),
      });
      expect(await poolsTotal()).toBe(2550);
      expect(await ledgerTotal()).toBe(150);
    });

    it("a new round starts the goals' totals at zero, keeps their prices and counts the overflow", async () => {
      await snapshotModel.insertMany(
        GOAL_SEQUENCE.map(category => ({
          category,
          totalAmount: 900,
          totalItems: 90,
          itemPrice: category === PANTS ? 3 : DEFAULT_CATEGORY_PRICES[category].itemPrice,
          targetCount: DEFAULT_CATEGORY_PRICES[category].targetCount,
        })),
      );
      await storePool(MEDICINE, 2, DonationPoolStatus.ACTIVE, { currentAmount: 2400 });

      await donate(150);

      const snapshots = await snapshotModel.find().lean();
      const byCategory = new Map(snapshots.map(s => [s.category, s]));
      expect(byCategory.get(TSHIRTS)).toMatchObject({ totalAmount: 50, totalItems: 20 });
      for (const category of [PANTS, SHOES, CHILDREN_STUDIES, MEDICINE]) {
        expect(byCategory.get(category)).toMatchObject({ totalAmount: 0, totalItems: 0 });
      }
      expect(byCategory.get(PANTS)).toMatchObject({ itemPrice: 3 });
    });

    it('a goal in the middle of a round opens the next goal of the same round', async () => {
      await storePool(PANTS, 4, DonationPoolStatus.ACTIVE, {
        currentAmount: defaultTarget(PANTS) - 1,
      });

      await donate(3);

      const [active] = await activePools();
      expect(active).toMatchObject({
        activeGoalCategory: SHOES,
        season: 4,
        goalIndex: 2,
        completedGoals: [TSHIRTS, PANTS],
        currentAmount: 2,
      });
    });
  });

  describe('the opener: a write opens the next pool when none is ACTIVE', () => {
    it('nothing is created when the service starts', async () => {
      build();
      // The old constructor created the pool without being awaited.
      await new Promise(resolve => setTimeout(resolve, 500));

      expect(await poolModel.countDocuments()).toBe(0);
      expect(await snapshotModel.countDocuments()).toBe(0);
    });

    it('an empty database: the first donation opens TSHIRTS of round 1', async () => {
      await donate(10);

      const pools = await poolModel.find().lean();
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({
        status: DonationPoolStatus.ACTIVE,
        activeGoalCategory: TSHIRTS,
        season: 1,
        goalIndex: 0,
        currentAmount: 10,
      });
      expect(await snapshotModel.countDocuments()).toBe(GOAL_SEQUENCE.length);
      expect(await snapshotModel.findOne({ category: TSHIRTS }).lean()).toMatchObject({
        totalAmount: 10,
      });
    });

    it('the newest pool is a funded MEDICINE of round 3: the donation opens TSHIRTS of round 4', async () => {
      await storePool(SHOES, 3, DonationPoolStatus.ARCHIVED);
      await storePool(MEDICINE, 3, DonationPoolStatus.FUNDED);

      const donation = await donate(10);

      const active = await activePools();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({
        activeGoalCategory: TSHIRTS,
        season: 4,
        currentAmount: 10,
      });
      expect(donation.donationPoolId.toString()).toBe(String(active[0]?._id));
      expect(donation.goalCategoryAtContribution).toBe(TSHIRTS);
    });

    it('a round left waiting by the old stop (SEASON_COMPLETE) is continued as a funded MEDICINE', async () => {
      await storePool(MEDICINE, 2, DonationPoolStatus.SEASON_COMPLETE);

      await donate(10);

      const [active] = await activePools();
      expect(active).toMatchObject({ activeGoalCategory: TSHIRTS, season: 3, currentAmount: 10 });
    });

    it('the admin pool settings with no ACTIVE pool continue the round, never round 1', async () => {
      await storePool(SHOES, 2, DonationPoolStatus.FUNDED);

      const stats = await service.updateActivePool({ cause: 'Winter clothes' });

      expect(stats).toMatchObject({
        activeGoalCategory: CHILDREN_STUDIES,
        season: 2,
        cause: 'Winter clothes',
      });
      expect(await activePools()).toHaveLength(1);
    });

    it('two donations on an empty database open one pool and both land in it', async () => {
      await Promise.all([donate(4), donate(6)]);

      const pools = await poolModel.find().lean();
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({ season: 1, currentAmount: 10 });
      expect(await ledgerTotal()).toBe(10);
    });
  });

  describe('rotation', () => {
    it('two donations that cross the target together: one successor, no money lost or doubled', async () => {
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 2990 });

      await Promise.all([donate(20), donate(30)]);

      const tshirts = await poolModel.findOne({ activeGoalCategory: TSHIRTS }).lean();
      expect(tshirts).toMatchObject({ status: DonationPoolStatus.FUNDED, currentAmount: 3000 });
      const active = await activePools();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ activeGoalCategory: PANTS, currentAmount: 40 });
      expect(await poolsTotal()).toBe(3040);
      expect(await ledgerTotal()).toBe(50);
    });

    it('a successor that fails to save leaves the goal fundable; the next donation finishes the rotation', async () => {
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 2990 });
      const save = jest
        .spyOn(poolModel.prototype, 'save')
        .mockRejectedValueOnce(new Error('successor write failed'));

      // The donation itself is recorded: the rotation is not the customer's failure.
      await expect(donate(20)).resolves.toBeDefined();
      expect(save).toHaveBeenCalled();
      const [stillActive] = await activePools();
      expect(stillActive).toMatchObject({ activeGoalCategory: TSHIRTS, currentAmount: 3010 });

      await donate(5);

      const active = await activePools();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ activeGoalCategory: PANTS, currentAmount: 15 });
      expect(await poolModel.findOne({ activeGoalCategory: TSHIRTS }).lean()).toMatchObject({
        status: DonationPoolStatus.FUNDED,
        currentAmount: 3000,
      });
      expect(await poolsTotal()).toBe(3015);
      expect(await ledgerTotal()).toBe(25);
    });

    it("the next goal's target is the price the admin set for it", async () => {
      await snapshotModel.create({
        category: PANTS,
        itemPrice: 2,
        targetCount: 10,
        targetAmount: 20,
      });
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 2990 });

      await donate(20);

      const [active] = await activePools();
      expect(active).toMatchObject({
        activeGoalCategory: PANTS,
        targetAmount: 20,
        currentAmount: 10,
      });
    });
  });

  describe('the admin', () => {
    it('moving the active goal moves its place in the round with it', async () => {
      await storePool(PANTS, 2, DonationPoolStatus.ACTIVE);

      const stats = await service.updateActivePool({ activeGoalCategory: CHILDREN_STUDIES });

      expect(stats).toMatchObject({
        activeGoalCategory: CHILDREN_STUDIES,
        goalIndex: 3,
        completedGoals: [TSHIRTS, PANTS, SHOES],
        season: 2,
      });
    });

    it('a restart archives every pool and opens TSHIRTS of the next round at default prices', async () => {
      await storePool(MEDICINE, 3, DonationPoolStatus.ARCHIVED);
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 40 });
      await snapshotModel.create({
        category: TSHIRTS,
        itemPrice: 1,
        targetCount: 5,
        totalAmount: 40,
      });

      const stats = await service.resetPool();

      expect(stats).toMatchObject({
        activeGoalCategory: TSHIRTS,
        season: 4,
        totalDonations: 0,
        targetAmount: defaultTarget(TSHIRTS),
      });
      expect(await activePools()).toHaveLength(1);
      expect(await poolModel.countDocuments({ isArchived: false })).toBe(1);
      // The goal stopped mid-way is in the history, with its money.
      const history = await service.getDonationHistory();
      const round1 = history.find(h => h.season === 1);
      expect(round1?.pools).toEqual([
        expect.objectContaining({
          activeGoalCategory: TSHIRTS,
          currentAmount: 40,
          status: 'archived',
        }),
      ]);
      expect(await snapshotModel.findOne({ category: TSHIRTS }).lean()).toMatchObject({
        totalAmount: 0,
        itemPrice: DEFAULT_CATEGORY_PRICES[TSHIRTS].itemPrice,
      });
    });
  });

  describe('a points donation', () => {
    let loyalty: LoyaltyService;

    beforeEach(() => {
      loyalty = new LoyaltyService(
        accountModel,
        {} as unknown as Model<OrderDocument>,
        service,
        {} as unknown as LeaderboardCacheService,
        {} as unknown as LeaderboardNotificationService,
      );
    });

    const account = async (points: number) => {
      await accountModel.create({ userId: USER_ID, availablePoints: points, totalPoints: points });
    };

    it('debits the points, credits the pool, books the ledger row and rotates a funded goal', async () => {
      await account(1000);
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 2995 });

      const result = await loyalty.donatePoints(USER_ID.toString(), {
        amount: 1000,
        isAnonymous: false,
      });

      expect(result).toMatchObject({ pointsDonated: 1000, donationAmount: 10, remainingPoints: 0 });
      const active = await activePools();
      expect(active).toHaveLength(1);
      expect(active[0]).toMatchObject({ activeGoalCategory: PANTS, currentAmount: 5 });
      const rows = await platformTxModel.find({ type: 'DONATION' }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ amount: 10 });
      expect(rows[0]?.orderId).toBeUndefined();
      expect(await poolsTotal()).toBe(3005);
    });

    it('a pool write that fails leaves the points and the pool as they were', async () => {
      await account(1000);
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 100 });
      jest
        .spyOn(poolModel, 'findOneAndUpdate')
        .mockRejectedValueOnce(new Error('pool write failed'));

      await expect(
        loyalty.donatePoints(USER_ID.toString(), { amount: 500, isAnonymous: false }),
      ).rejects.toThrow();

      expect(await accountModel.findOne({ userId: USER_ID }).lean()).toMatchObject({
        availablePoints: 1000,
      });
      expect(await poolModel.findOne({ activeGoalCategory: TSHIRTS }).lean()).toMatchObject({
        currentAmount: 100,
      });
      expect(await platformTxModel.countDocuments()).toBe(0);
    });

    it('with no ACTIVE pool, continues the round from the newest pool', async () => {
      await account(100);
      await storePool(MEDICINE, 5, DonationPoolStatus.FUNDED);

      await loyalty.donatePoints(USER_ID.toString(), { amount: 100, isAnonymous: false });

      const [active] = await activePools();
      expect(active).toMatchObject({ activeGoalCategory: TSHIRTS, season: 6, currentAmount: 1 });
    });
  });
});
