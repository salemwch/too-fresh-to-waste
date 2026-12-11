/**
 * The five goals are open together (owner, 2026-12-11): one ACTIVE pool per
 * goal, each its own goal's round. Every credit goes through one loop, against
 * a real MongoDB replica set because every pool movement is transactional.
 *
 * What these tests pin down:
 *
 * - CHOSEN: the customer's goal; what fills a round goes to that goal's next
 *   round, opened in the same transaction;
 * - AUTO: the first goal in GOAL_SEQUENCE order among those in the lowest
 *   round, the rule applied again to an overflow;
 * - at most MAX_GOALS_FUNDED_PER_ROTATION pools funded per credit;
 * - no pool is created at boot; a goal with no ACTIVE pool is opened by the
 *   write that needs it, at the round after its newest pool, and two such
 *   writes open one pool;
 * - each pool a gift reaches counts its contributor once, points gifts too;
 * - a round's target is the price the admin set for it;
 * - a points donation is one transaction: points, pool, contributor and TFTW's
 *   ledger row;
 * - each goal's category snapshot follows its current round.
 *
 * Money is conserved throughout: the pools hold exactly what was allocated.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/donations/__tests__/donation-pool-rounds
 */

import { DonationGoalCategory } from '@foodwaste/shared';
import { ConflictException, Logger } from '@nestjs/common';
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
import { DonationsService, MAX_GOALS_FUNDED_PER_ROTATION } from '../donations.service';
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
import {
  PoolContributorSchema,
  type PoolContributorDocument,
} from '../schemas/pool-contributor.schema';
import {
  DonationAllocation,
  UserDonationSchema,
  type UserDonationDocument,
} from '../schemas/user-donation.schema';

const MONGO_URI = requireMongoTestUri();

const { TSHIRTS, PANTS, SHOES, CHILDREN_STUDIES, MEDICINE } = DonationGoalCategory;

/** The default target of a goal, as the opener computes it with no price set. */
const defaultTarget = (category: DonationGoalCategory): number =>
  DEFAULT_CATEGORY_PRICES[category].itemPrice * DEFAULT_CATEGORY_PRICES[category].targetCount;

const TWO_DAYS_AGO = () => new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);

describe('Donation goals and rounds - against a real MongoDB', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let contributorModel: Model<PoolContributorDocument>;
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
      contributorModel,
    );

  /** A stored pool of `category` at round `season`. */
  const storePool = async (
    category: DonationGoalCategory,
    season: number,
    status: DonationPoolStatus,
    fields: Partial<DonationPool> = {},
  ) => {
    const target = defaultTarget(category);
    const pool = await poolModel.create({
      currentAmount: status === DonationPoolStatus.ACTIVE ? 0 : target,
      targetAmount: target,
      status,
      activeGoalCategory: category,
      startDate: new Date(),
      season,
      goalIndex: GOAL_SEQUENCE.indexOf(category),
      completedGoals: [],
      isArchived: status === DonationPoolStatus.ARCHIVED,
      ...fields,
    });
    return pool;
  };

  /** Every goal's ACTIVE pool at `round`, except the ones `over` sets. */
  const storeAllActive = async (
    round: number,
    over: Partial<Record<DonationGoalCategory, Partial<DonationPool>>> = {},
  ) => {
    for (const category of GOAL_SEQUENCE) {
      await storePool(category, round, DonationPoolStatus.ACTIVE, over[category] ?? {});
    }
  };

  type SnapshotFields = Partial<{
    itemPrice: number;
    targetCount: number;
    totalAmount: number;
    totalItems: number;
  }>;

  /** Every goal's category snapshot: default price, no total, unless `fields` says otherwise. */
  const storeSnapshots = async (
    fields: Partial<Record<DonationGoalCategory, SnapshotFields>> = {},
  ) => {
    await snapshotModel.insertMany(
      GOAL_SEQUENCE.map(category => ({
        category,
        totalAmount: 0,
        totalItems: 0,
        itemPrice: DEFAULT_CATEGORY_PRICES[category].itemPrice,
        targetCount: DEFAULT_CATEGORY_PRICES[category].targetCount,
        ...fields[category],
      })),
    );
  };

  /** A recorded order gift, PENDING; `completedAt` two days ago makes it due for the sweep. */
  const record = async (amount: number, userId = USER_ID, completedAt?: Date) => {
    const donation = await service.createDonation({
      userId,
      orderId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      amount,
      ...(completedAt ? { completedAt } : {}),
    });
    return donation._id as Types.ObjectId;
  };

  /** A gift the customer gives to `category`. */
  const giveChosen = async (amount: number, category: DonationGoalCategory, userId = USER_ID) => {
    const id = await record(amount, userId);
    await service.chooseGoal(userId, category);
    return id;
  };

  /** A gift nobody chose a goal for: the sweep allocates it. */
  const giveAuto = async (amount: number, userId = USER_ID) => {
    const id = await record(amount, userId, TWO_DAYS_AGO());
    await service.runChoiceSweep();
    return id;
  };

  const gift = (id: Types.ObjectId) =>
    donationModel.findById(id).setOptions({ includeDeleted: true }).lean();

  const activeOf = (category: DonationGoalCategory) =>
    poolModel.findOne({ status: DonationPoolStatus.ACTIVE, activeGoalCategory: category }).lean();
  const poolsOf = (category: DonationGoalCategory) =>
    poolModel.find({ activeGoalCategory: category }).sort({ season: 1 }).lean();
  const activePools = () =>
    poolModel.find({ status: DonationPoolStatus.ACTIVE, isArchived: false }).lean();
  const snapshotTotal = async (category: DonationGoalCategory) =>
    (await snapshotModel.findOne({ category }).lean())?.totalAmount;

  /** What every pool holds: what was allocated. */
  const poolsTotal = async () => {
    const pools = await poolModel.find().lean();
    return parseFloat(pools.reduce((sum, p) => sum + p.currentAmount, 0).toFixed(3));
  };

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_pool_rounds_${process.pid}_${Date.now()}`,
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
    contributorModel = connection.model(
      'PoolContributor',
      PoolContributorSchema,
    ) as unknown as Model<PoolContributorDocument>;
    accountModel = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    // Collections and the one-ACTIVE-pool-per-goal index must exist before a
    // transaction writes to them.
    await Promise.all([
      poolModel.syncIndexes(),
      snapshotModel.syncIndexes(),
      donationModel.syncIndexes(),
      platformTxModel.syncIndexes(),
      contributorModel.syncIndexes(),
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
      contributorModel.deleteMany({}),
      accountModel.deleteMany({}),
    ]);
    service = build();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('a gift is recorded PENDING: no pool moves until it has its goal', () => {
    it('the order gift waits for its choice, 24 h from the completion, and no pool opens', async () => {
      const completedAt = new Date('2026-12-10T10:00:00Z');

      const id = await record(0.5, USER_ID, completedAt);

      expect(await gift(id)).toMatchObject({
        allocation: DonationAllocation.PENDING,
        choiceDeadline: new Date('2026-12-11T10:00:00Z'),
      });
      expect((await gift(id))?.donationPoolId).toBeUndefined();
      expect(await poolModel.countDocuments()).toBe(0);
    });

    it('nothing is created when the service starts', async () => {
      build();
      await new Promise(resolve => setImmediate(resolve));

      expect(await poolModel.countDocuments()).toBe(0);
      expect(await snapshotModel.countDocuments()).toBe(0);
    });
  });

  describe('CHOSEN: the customer’s goal, its overflow into that goal’s next round', () => {
    it('lands in the chosen goal only, and names its pool and goal', async () => {
      await storeAllActive(1);

      const id = await giveChosen(0.75, SHOES);

      const shoes = await activeOf(SHOES);
      expect(shoes).toMatchObject({ currentAmount: 0.75, season: 1 });
      expect(await gift(id)).toMatchObject({
        allocation: DonationAllocation.CHOSEN,
        donationPoolId: shoes?._id,
        goalCategoryAtContribution: SHOES,
        allocations: [{ poolId: shoes?._id, category: SHOES, amount: 0.75 }],
      });
      expect((await gift(id))?.allocatedAt).toBeInstanceOf(Date);
      expect(await poolsTotal()).toBe(0.75);
      expect(await snapshotTotal(SHOES)).toBe(0.75);
    });

    it('fills its round: FUNDED at the target, the next round of the same goal opens with the rest', async () => {
      await storeSnapshots({ SHOES: { totalAmount: 3999 } });
      await storeAllActive(1, { [SHOES]: { currentAmount: 3999 } });

      const id = await giveChosen(3, SHOES);

      const [round1, round2] = await poolsOf(SHOES);
      expect(round1).toMatchObject({
        season: 1,
        status: DonationPoolStatus.FUNDED,
        currentAmount: 4000,
      });
      expect(round2).toMatchObject({
        season: 2,
        status: DonationPoolStatus.ACTIVE,
        currentAmount: 2,
      });
      expect(await gift(id)).toMatchObject({
        donationPoolId: round1?._id,
        goalCategoryAtContribution: SHOES,
        allocations: [
          { poolId: round1?._id, category: SHOES, amount: 1 },
          { poolId: round2?._id, category: SHOES, amount: 2 },
        ],
      });
      // No other goal moved, and SHOES' snapshot follows its new round.
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0, season: 1 });
      expect(await snapshotTotal(SHOES)).toBe(2);
      expect(await poolsTotal()).toBe(4002);
    });

    it('a gift that fills several rounds funds each and leaves the rest in the last', async () => {
      await storeSnapshots({ PANTS: { itemPrice: 1, targetCount: 1 } });

      await giveChosen(3.5, PANTS);

      const pants = await poolsOf(PANTS);
      expect(pants.map(p => [p.season, p.status, p.currentAmount])).toEqual([
        [1, DonationPoolStatus.FUNDED, 1],
        [2, DonationPoolStatus.FUNDED, 1],
        [3, DonationPoolStatus.FUNDED, 1],
        [4, DonationPoolStatus.ACTIVE, 0.5],
      ]);
      expect(await poolsTotal()).toBe(3.5);
    });

    it('exactly its target: FUNDED, and the next round opens empty', async () => {
      await storeSnapshots({ MEDICINE: { itemPrice: 1, targetCount: 2 } });

      await giveChosen(2, MEDICINE);

      const medicine = await poolsOf(MEDICINE);
      expect(medicine.map(p => [p.season, p.status, p.currentAmount])).toEqual([
        [1, DonationPoolStatus.FUNDED, 2],
        [2, DonationPoolStatus.ACTIVE, 0],
      ]);
    });

    it(`past the cap funds exactly ${MAX_GOALS_FUNDED_PER_ROTATION} rounds; the next credit carries on`, async () => {
      await storeSnapshots({ TSHIRTS: { itemPrice: 0.1, targetCount: 1 } });

      await giveChosen(2.5, TSHIRTS);

      expect(await poolModel.countDocuments({ status: DonationPoolStatus.FUNDED })).toBe(
        MAX_GOALS_FUNDED_PER_ROTATION,
      );
      const last = await activeOf(TSHIRTS);
      // 20 x 0.1 funded; the rest stays on round 21, over its target.
      expect(last).toMatchObject({ season: 21, currentAmount: 0.5, targetAmount: 0.1 });
      expect(await poolsTotal()).toBe(2.5);

      await giveChosen(0.05, TSHIRTS);

      // Round 21 funded first (0.5 over 0.1), the rest walked on, at most 20 more.
      expect(await poolsTotal()).toBe(2.55);
      expect(await poolModel.countDocuments({ status: DonationPoolStatus.ACTIVE })).toBe(1);
      const now = await activeOf(TSHIRTS);
      expect(now?.season).toBe(26);
      expect(now?.currentAmount).toBe(0.05);
    });

    it('a pool already over its target (an admin’s lower price) is funded first, its rest carried', async () => {
      await storeSnapshots();
      await storePool(PANTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 50, targetAmount: 40 });

      const id = await giveChosen(1, PANTS);

      const [round1, round2] = await poolsOf(PANTS);
      expect(round1).toMatchObject({ status: DonationPoolStatus.FUNDED, currentAmount: 40 });
      expect(round2).toMatchObject({ season: 2, currentAmount: 11 });
      expect(await gift(id)).toMatchObject({
        allocations: [{ poolId: round2?._id, category: PANTS, amount: 1 }],
      });
      expect(await poolsTotal()).toBe(51);
    });
  });

  describe('AUTO: the first goal of the lowest round', () => {
    it('every goal in round 1: TSHIRTS', async () => {
      await storeAllActive(1);

      const id = await giveAuto(0.4);

      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0.4 });
      expect(await gift(id)).toMatchObject({
        allocation: DonationAllocation.AUTO,
        goalCategoryAtContribution: TSHIRTS,
      });
    });

    it('a goal chosen into round 2 waits: the gift goes to the first goal still in round 1', async () => {
      await storeAllActive(1, { [TSHIRTS]: { season: 2 }, [PANTS]: { season: 2 } });

      await giveAuto(0.4);

      expect(await activeOf(SHOES)).toMatchObject({ currentAmount: 0.4 });
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0 });
    });

    it('a goal left behind in an earlier round is filled first', async () => {
      await storeAllActive(3, { [MEDICINE]: { season: 2 } });

      await giveAuto(0.4);

      expect(await activeOf(MEDICINE)).toMatchObject({ currentAmount: 0.4 });
    });

    it('an overflow re-applies the rule: the rest goes to the next goal of the lowest round', async () => {
      await storeSnapshots({ TSHIRTS: { totalAmount: 2999 } });
      await storeAllActive(1, { [TSHIRTS]: { currentAmount: 2999 } });

      const id = await giveAuto(5);

      const [tshirts1, tshirts2] = await poolsOf(TSHIRTS);
      expect(tshirts1).toMatchObject({ status: DonationPoolStatus.FUNDED, currentAmount: 3000 });
      // TSHIRTS is in round 2 now, so the rest goes to PANTS, round 1.
      expect(tshirts2).toMatchObject({ season: 2, currentAmount: 0 });
      const pants = await activeOf(PANTS);
      expect(pants).toMatchObject({ season: 1, currentAmount: 4 });
      expect(await gift(id)).toMatchObject({
        donationPoolId: tshirts1?._id,
        allocations: [
          { poolId: tshirts1?._id, category: TSHIRTS, amount: 1 },
          { poolId: pants?._id, category: PANTS, amount: 4 },
        ],
      });
      expect(await snapshotTotal(TSHIRTS)).toBe(0);
      expect(await snapshotTotal(PANTS)).toBe(4);
      expect(await poolsTotal()).toBe(3004);
    });

    it('on an empty database opens only the goal it credits, round 1, and seeds every snapshot', async () => {
      await giveAuto(0.4);

      const pools = await poolModel.find().lean();
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({
        activeGoalCategory: TSHIRTS,
        season: 1,
        currentAmount: 0.4,
      });
      expect(await snapshotModel.countDocuments()).toBe(GOAL_SEQUENCE.length);
    });

    it('a goal with no ACTIVE pool counts at the round after its newest one', async () => {
      // TSHIRTS finished round 1 and has no ACTIVE pool: it would open round 2,
      // so the round-1 goals come first.
      await storePool(TSHIRTS, 1, DonationPoolStatus.FUNDED);
      await storePool(PANTS, 1, DonationPoolStatus.ACTIVE);

      await giveAuto(0.4);

      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 0.4 });
      expect(await activeOf(TSHIRTS)).toBeNull();
    });
  });

  describe('opening a goal with no ACTIVE pool', () => {
    it('the newest pool is a funded MEDICINE of round 3: a gift to MEDICINE opens its round 4', async () => {
      await storePool(MEDICINE, 3, DonationPoolStatus.FUNDED, { cause: 'Winter care' });

      await giveChosen(0.4, MEDICINE);

      expect(await activeOf(MEDICINE)).toMatchObject({
        season: 4,
        currentAmount: 0.4,
        cause: 'Winter care',
        goalIndex: GOAL_SEQUENCE.indexOf(MEDICINE),
      });
    });

    it('a round left waiting by the old stop (SEASON_COMPLETE) is followed by the next round', async () => {
      await storePool(MEDICINE, 2, DonationPoolStatus.SEASON_COMPLETE);

      await giveChosen(0.4, MEDICINE);

      expect(await activeOf(MEDICINE)).toMatchObject({ season: 3 });
    });

    it('two writers opening one goal at once: one pool, both gifts in it', async () => {
      const other = new Types.ObjectId();
      await record(0.4, USER_ID);
      await record(0.6, other);

      await Promise.all([
        build().chooseGoal(USER_ID, CHILDREN_STUDIES),
        build().chooseGoal(other, CHILDREN_STUDIES),
      ]);

      const pools = await poolsOf(CHILDREN_STUDIES);
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({ currentAmount: 1, contributorCount: 2 });
    });

    it("the round's target is the price the admin set for the goal", async () => {
      await storeSnapshots({ CHILDREN_STUDIES: { itemPrice: 2, targetCount: 10 } });

      await giveChosen(0.4, CHILDREN_STUDIES);

      expect(await activeOf(CHILDREN_STUDIES)).toMatchObject({ targetAmount: 20 });
    });

    it('a stored price of 0 is refused: no pool opens, and the gift keeps waiting', async () => {
      await storeSnapshots();
      // Below the schema's own minimum: only a write that skips validation stores it.
      await snapshotModel.collection.updateOne({ category: SHOES }, { $set: { itemPrice: 0 } });
      const id = await record(0.4);

      await expect(service.chooseGoal(USER_ID, SHOES)).rejects.toThrow();

      expect(await poolModel.countDocuments()).toBe(0);
      expect(await gift(id)).toMatchObject({ allocation: DonationAllocation.PENDING });
    });

    it('a missing category snapshot is created when its goal opens, holding its round', async () => {
      await giveChosen(0.4, PANTS);

      expect(await snapshotModel.findOne({ category: PANTS }).lean()).toMatchObject({
        itemPrice: DEFAULT_CATEGORY_PRICES[PANTS].itemPrice,
        totalAmount: 0.4,
      });
    });
  });

  describe('contributors, counted in the transaction that credits', () => {
    it('once per pool: two gifts of one customer count once, another customer counts too', async () => {
      await storeAllActive(1);

      await giveChosen(0.4, PANTS);
      await giveChosen(0.4, PANTS);
      await giveChosen(0.4, PANTS, new Types.ObjectId());

      expect(await activeOf(PANTS)).toMatchObject({ contributorCount: 2, currentAmount: 1.2 });
    });

    it('in each pool a gift reached', async () => {
      await storeSnapshots({ SHOES: { itemPrice: 1, targetCount: 1 } });

      await giveChosen(1.5, SHOES);

      const shoes = await poolsOf(SHOES);
      expect(shoes.map(p => p.contributorCount)).toEqual([1, 1]);
      expect(await contributorModel.countDocuments({ userId: USER_ID })).toBe(2);
    });

    it('a gift allocated AUTO counts too', async () => {
      await giveAuto(0.4);

      expect(await activeOf(TSHIRTS)).toMatchObject({ contributorCount: 1 });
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

    it('with a goal: debits the points, credits that goal, counts the donor, books the ledger row', async () => {
      await account(1000);
      await storeAllActive(1);

      const result = await loyalty.donatePoints(USER_ID.toString(), {
        amount: 1000,
        isAnonymous: false,
        category: MEDICINE,
      });

      expect(result).toMatchObject({ pointsDonated: 1000, donationAmount: 10, remainingPoints: 0 });
      expect(await activeOf(MEDICINE)).toMatchObject({ currentAmount: 10, contributorCount: 1 });
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 0 });
      const rows = await platformTxModel.find({ type: 'DONATION' }).lean();
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ amount: 10 });
      expect(rows[0]?.orderId).toBeUndefined();
    });

    it('without a goal (an app from before the choice): the sequence rule', async () => {
      await account(100);
      await storeAllActive(1, { [TSHIRTS]: { season: 2 } });

      await loyalty.donatePoints(USER_ID.toString(), { amount: 100, isAnonymous: false });

      expect(await activeOf(PANTS)).toMatchObject({ currentAmount: 1, contributorCount: 1 });
    });

    it('fills a round: funded, its next round opened with the rest', async () => {
      await account(1000);
      await storeAllActive(1, { [TSHIRTS]: { currentAmount: 2995 } });

      await loyalty.donatePoints(USER_ID.toString(), {
        amount: 1000,
        isAnonymous: false,
        category: TSHIRTS,
      });

      expect(await activeOf(TSHIRTS)).toMatchObject({ season: 2, currentAmount: 5 });
      expect(await poolsTotal()).toBe(3005);
    });

    it('a pool write that fails leaves the points, the pool and the contributors as they were', async () => {
      await account(1000);
      await storeAllActive(1, { [TSHIRTS]: { currentAmount: 100 } });
      jest.spyOn(poolModel, 'updateOne').mockRejectedValueOnce(new Error('pool write failed'));

      await expect(
        loyalty.donatePoints(USER_ID.toString(), {
          amount: 500,
          isAnonymous: false,
          category: TSHIRTS,
        }),
      ).rejects.toThrow();

      expect(await accountModel.findOne({ userId: USER_ID }).lean()).toMatchObject({
        availablePoints: 1000,
      });
      expect(await activeOf(TSHIRTS)).toMatchObject({ currentAmount: 100, contributorCount: 0 });
      expect(await platformTxModel.countDocuments()).toBe(0);
      expect(await contributorModel.countDocuments()).toBe(0);
    });

    it('a debit that answers null moves nothing: no credit, no ledger row, no funding', async () => {
      // At its target: any credit would fund it.
      await storePool(TSHIRTS, 1, DonationPoolStatus.ACTIVE, { currentAmount: 3000 });

      const result = await service.donateFromPoints(
        10,
        async () => {
          const tooFewPoints = await Promise.resolve(null);
          return tooFewPoints;
        },
        { userId: USER_ID },
      );

      expect(result).toBeNull();
      const pools = await poolModel.find().lean();
      expect(pools).toHaveLength(1);
      expect(pools[0]).toMatchObject({ status: DonationPoolStatus.ACTIVE, currentAmount: 3000 });
      expect(await platformTxModel.countDocuments()).toBe(0);
    });

    it('57 points are exactly 0.57 TND in the pool, its snapshot and the ledger', async () => {
      await account(57);

      await loyalty.donatePoints(USER_ID.toString(), {
        amount: 57,
        isAnonymous: false,
        category: SHOES,
      });

      expect((await activeOf(SHOES))?.currentAmount).toBe(0.57);
      expect(await snapshotTotal(SHOES)).toBe(0.57);
      const rows = await platformTxModel.find({ type: 'DONATION' }).lean();
      expect(rows.map(r => r.amount)).toEqual([0.57]);
    });
  });

  describe('the admin (legacy single-pool routes, read from the AUTO goal’s pool)', () => {
    it.each([800, 1000])(
      'a target set to %d, at or below what the goal holds, funds it at once',
      async target => {
        await storeAllActive(2, { [TSHIRTS]: { currentAmount: 1000 } });

        await service.updateActivePool({ targetAmount: target });

        const [round2, round3] = await poolsOf(TSHIRTS);
        expect(round2).toMatchObject({
          status: DonationPoolStatus.FUNDED,
          currentAmount: target,
          targetAmount: target,
        });
        expect(round3).toMatchObject({ season: 3, currentAmount: 1000 - target });
        expect(await activePools()).toHaveLength(GOAL_SEQUENCE.length);
        expect(await poolsTotal()).toBe(1000);
      },
    );

    it('moving the shown pool to a goal that has its own ACTIVE pool: 409, nothing moves', async () => {
      await storeAllActive(1);
      const before = await activePools();

      const error: unknown = await service
        .updateActivePool({ activeGoalCategory: SHOES })
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(await activePools()).toEqual(before);
    });

    it('a restart archives every pool and opens every goal at the next round, default prices', async () => {
      await storeSnapshots({ PANTS: { itemPrice: 1, targetCount: 1 } });
      await storeAllActive(3, { [PANTS]: { currentAmount: 0.5 } });
      await storePool(TSHIRTS, 2, DonationPoolStatus.FUNDED);

      await service.resetPool(3);

      const active = await activePools();
      expect(active.map(p => [p.activeGoalCategory, p.season]).sort()).toEqual(
        GOAL_SEQUENCE.map(c => [c, 4]).sort(),
      );
      expect(await poolModel.countDocuments({ isArchived: true })).toBe(GOAL_SEQUENCE.length + 1);
      expect(await activeOf(PANTS)).toMatchObject({ targetAmount: defaultTarget(PANTS) });
    });
  });
});
