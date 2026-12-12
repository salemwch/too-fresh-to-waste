/**
 * The two GETs of the donation fund read and never write (owner, 2026-11-14:
 * a GET never creates a record): `GET /donations/stats` (public) and
 * `GET /admin/donations/pool`. Real MongoDB, real HTTP, every 2xx body held
 * to `openapi.json` (`assertFetchContract`).
 *
 * Five goals are open at once (owner, 2026-12-11), so both answer each goal
 * in sequence order (`goals[]`), the money still waiting for its goal
 * (`pendingAmount`), where an unchosen gift would go now
 * (`autoGoalCategory`) and the all-time totals. The public one keeps the
 * single-pool fields, read from the AUTO goal's ACTIVE pool, for the app
 * versions already installed, and answers `data: null` while no pool is
 * shown; the admin one always lists the five goals.
 */
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { passThroughCache } from '../../../test/helpers/pass-through-cache';
import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DonationsAdminController } from '../donations-admin.controller';
import { DonationsController } from '../donations.controller';
import { DonationsService } from '../donations.service';
import { DEFAULT_CATEGORY_PRICES } from '../interfaces/donation.interface';
import {
  DonationPoolSchema,
  DonationPoolStatus,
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

const PUBLIC = '/donations/stats';
const ADMIN = '/admin/donations/pool';

type Json = Record<string, unknown>;

describe('The donation fund GETs read only (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let contributorModel: Model<PoolContributorDocument>;
  let app: INestApplication | undefined;
  let base: string;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_stats_read_only_${process.pid}_${Date.now()}`,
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
    contributorModel = connection.model(
      'PoolContributor',
      PoolContributorSchema,
    ) as unknown as Model<PoolContributorDocument>;
    await Promise.all([
      poolModel.syncIndexes(),
      snapshotModel.syncIndexes(),
      donationModel.syncIndexes(),
      contributorModel.syncIndexes(),
    ]);

    // The real constructor: it writes nothing (no pool at boot). The GETs read
    // the pools, the snapshots, the gifts and the contributors; the queue, the
    // ledger and the cron lock are never used.
    const service = new DonationsService(
      poolModel,
      snapshotModel,
      donationModel,
      {} as never,
      {} as never,
      {} as unknown as CronLockService,
      contributorModel,
      passThroughCache(),
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [DonationsController, DonationsAdminController],
      providers: [{ provide: DonationsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .overrideGuard(AdminOnlyGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterAll(async () => {
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await Promise.all([
      poolModel.deleteMany({}),
      snapshotModel.deleteMany({}),
      donationModel.collection.deleteMany({}),
      contributorModel.deleteMany({}),
    ]);
  });

  const pool = async (over: Record<string, unknown>): Promise<Types.ObjectId> => {
    const created = await poolModel.create({
      currentAmount: 120,
      targetAmount: 480,
      mealCount: 0,
      contributorCount: 4,
      status: DonationPoolStatus.ACTIVE,
      cause: 'Community Food Relief',
      activeGoalCategory: TSHIRTS,
      startDate: new Date(),
      season: 3,
      goalIndex: 0,
      completedGoals: [],
      isArchived: false,
      ...over,
    });
    return created._id as Types.ObjectId;
  };

  const get = async (path: string): Promise<{ status: number; data: unknown }> => {
    const res = await fetch(`${base}${path}`);
    await assertFetchContract('GET', path, res.clone());
    const body = (await res.json()) as { data: unknown };
    return { status: res.status, data: body.data };
  };

  /** Everything a read could write: pools, snapshots, gifts, contributors. */
  const stored = async () => {
    const [pools, snapshots, gifts, contributors] = await Promise.all([
      poolModel.find().sort({ _id: 1 }).lean(),
      snapshotModel.find().sort({ _id: 1 }).lean(),
      donationModel.collection.find().sort({ _id: 1 }).toArray(),
      contributorModel.find().sort({ _id: 1 }).lean(),
    ]);
    return { pools, snapshots, gifts, contributors };
  };

  describe('the single-pool fields (installed app versions)', () => {
    it('no pool at all: 200 with data null, and nothing is created', async () => {
      const reply = await get(PUBLIC);

      expect(reply).toEqual({ status: 200, data: null });
      expect(await poolModel.countDocuments()).toBe(0);
      expect(await snapshotModel.countDocuments()).toBe(0);
    });

    it('a season waiting for approval is shown as it is, and no season-1 pool appears', async () => {
      await pool({
        status: DonationPoolStatus.SEASON_COMPLETE,
        activeGoalCategory: MEDICINE,
        currentAmount: 480,
        goalIndex: 4,
      });
      const before = await stored();

      const reply = await get(PUBLIC);

      expect(reply.status).toBe(200);
      expect(reply.data).toMatchObject({
        status: DonationPoolStatus.SEASON_COMPLETE,
        season: 3,
        activeGoalCategory: MEDICINE,
      });
      expect(await stored()).toEqual(before);
    });

    it('the newest waiting season is the one shown', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 2, goalIndex: 4 });
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 3, goalIndex: 4 });

      const reply = await get(PUBLIC);

      expect(reply.data).toMatchObject({ season: 3 });
    });

    it('the active pool wins over a completed one, and the figures are its own', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 2, goalIndex: 4 });
      await pool({ season: 3, currentAmount: 120, targetAmount: 480 });
      const before = await stored();

      const reply = await get(PUBLIC);

      expect(reply.data).toMatchObject({
        status: DonationPoolStatus.ACTIVE,
        season: 3,
        totalDonations: 120,
        targetAmount: 480,
        progressPercentage: 25,
      });
      expect(await stored()).toEqual(before);
    });

    it('five goals open: the legacy fields describe the goal an unchosen gift would go to', async () => {
      // TSHIRTS and PANTS are a round ahead: the sequence rule picks SHOES.
      const ahead = [TSHIRTS, PANTS];
      for (const category of Object.values(DonationGoalCategory)) {
        await pool({
          activeGoalCategory: category,
          season: ahead.includes(category) ? 4 : 3,
          currentAmount: category === SHOES ? 60 : 10,
        });
      }
      const before = await stored();

      const reply = await get(PUBLIC);

      expect(reply.data).toMatchObject({
        activeGoalCategory: SHOES,
        autoGoalCategory: SHOES,
        season: 3,
        totalDonations: 60,
      });
      expect(await stored()).toEqual(before);
    });

    it.each([DonationPoolStatus.FUNDED, DonationPoolStatus.ARCHIVED])(
      'a %s pool alone is not shown: data null, nothing created',
      async status => {
        await pool({ status, isArchived: status === DonationPoolStatus.ARCHIVED });

        const reply = await get(PUBLIC);

        expect(reply.data).toBeNull();
        expect(await poolModel.countDocuments()).toBe(1);
      },
    );

    it('an archived completed season is not shown', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, isArchived: true });

      expect((await get(PUBLIC)).data).toBeNull();
    });
  });

  describe('five goals, the money waiting, the all-time totals', () => {
    const U1 = new Types.ObjectId();
    const U2 = new Types.ObjectId();
    const U3 = new Types.ObjectId();
    const U4 = new Types.ObjectId();

    /** A stored gift (written raw: a read must not care how it was written). */
    const giftRow = (userId: Types.ObjectId, amount: number, over: Json = {}) => ({
      _id: new Types.ObjectId(),
      userId,
      orderId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      amount,
      currency: 'TND',
      contributedAt: new Date(),
      isAnonymous: false,
      badgesEarned: [],
      moneySaved: 0,
      isDeleted: false,
      reversedAt: null,
      ...over,
    });

    const EXPECTED_GOALS = [
      {
        category: TSHIRTS,
        round: 2,
        currentAmount: 50,
        targetAmount: 3000,
        itemPrice: 10,
        targetCount: 300,
        itemsFunded: 5,
        percent: 1.67,
        contributorCount: 2,
        roundsCompleted: 1,
      },
      {
        category: PANTS,
        round: 3,
        currentAmount: 4,
        targetAmount: 10,
        itemPrice: 1,
        targetCount: 10,
        itemsFunded: 4,
        percent: 40,
        contributorCount: 1,
        roundsCompleted: 2,
      },
      {
        category: SHOES,
        round: 1,
        currentAmount: 30.5,
        targetAmount: 4000,
        itemPrice: 20,
        targetCount: 200,
        itemsFunded: 1,
        percent: 0.76,
        contributorCount: 0,
        roundsCompleted: 0,
      },
      {
        category: CHILDREN_STUDIES,
        round: 1,
        currentAmount: 0,
        targetAmount: 3750,
        itemPrice: 25,
        targetCount: 150,
        itemsFunded: 0,
        percent: 0,
        contributorCount: 0,
        roundsCompleted: 0,
      },
      {
        category: MEDICINE,
        round: 2,
        currentAmount: 12,
        targetAmount: 2500,
        itemPrice: 5,
        targetCount: 500,
        itemsFunded: 2,
        percent: 0.48,
        contributorCount: 0,
        roundsCompleted: 0,
      },
    ];

    beforeEach(async () => {
      await snapshotModel.insertMany(
        Object.values(DonationGoalCategory).map(category => ({
          category,
          totalAmount: 0,
          totalItems: 0,
          itemPrice: category === PANTS ? 1 : DEFAULT_CATEGORY_PRICES[category].itemPrice,
          targetCount: category === PANTS ? 10 : DEFAULT_CATEGORY_PRICES[category].targetCount,
        })),
      );
      const tshirts = await pool({
        activeGoalCategory: TSHIRTS,
        season: 2,
        currentAmount: 50,
        targetAmount: 3000,
        contributorCount: 2,
      });
      await pool({
        activeGoalCategory: TSHIRTS,
        season: 1,
        status: DonationPoolStatus.FUNDED,
        currentAmount: 3000,
        targetAmount: 3000,
      });
      const pants = await pool({
        activeGoalCategory: PANTS,
        season: 3,
        currentAmount: 4,
        targetAmount: 10,
        contributorCount: 1,
      });
      await pool({
        activeGoalCategory: PANTS,
        season: 1,
        status: DonationPoolStatus.FUNDED,
        currentAmount: 10,
        targetAmount: 10,
      });
      // Funded, then archived by the monthly archival: still a round completed.
      await pool({
        activeGoalCategory: PANTS,
        season: 2,
        status: DonationPoolStatus.ARCHIVED,
        isArchived: true,
        currentAmount: 10,
        targetAmount: 10,
      });
      await pool({
        activeGoalCategory: SHOES,
        season: 1,
        currentAmount: 30.5,
        targetAmount: 4000,
        contributorCount: 0,
      });
      await pool({
        activeGoalCategory: CHILDREN_STUDIES,
        season: 1,
        currentAmount: 0,
        targetAmount: 3750,
        contributorCount: 0,
      });
      // Archived half-way by the old restart: its money was given, the round
      // was never completed.
      await pool({
        activeGoalCategory: MEDICINE,
        season: 1,
        status: DonationPoolStatus.ARCHIVED,
        isArchived: true,
        currentAmount: 7,
        targetAmount: 2500,
      });
      await pool({
        activeGoalCategory: MEDICINE,
        season: 2,
        currentAmount: 12,
        targetAmount: 2500,
        contributorCount: 0,
      });

      await contributorModel.insertMany([
        { poolId: tshirts, userId: U1 },
        { poolId: pants, userId: U1 },
        { poolId: pants, userId: U2 },
        // U3's gift below predates the choice: migration 20261212-01 wrote its row.
        { poolId: tshirts, userId: U3 },
      ]);
      await donationModel.collection.insertMany([
        // Waiting: 0.3 + 0.25 of U4.
        giftRow(U4, 0.3, { allocation: DonationAllocation.PENDING, choiceDeadline: new Date() }),
        giftRow(U4, 0.25, { allocation: DonationAllocation.PENDING, choiceDeadline: new Date() }),
        // Refunded while waiting: no longer waiting.
        giftRow(U4, 1, {
          allocation: DonationAllocation.PENDING,
          choiceDeadline: new Date(),
          reversedAt: new Date(),
        }),
        // Allocated: given, not waiting. U1 counted once whatever the pools.
        giftRow(U1, 0.5, { allocation: DonationAllocation.CHOSEN }),
        // Allocated before the choice existed.
        giftRow(U3, 0.2, { donationPoolId: tshirts, goalCategoryAtContribution: TSHIRTS }),
      ]);
    });

    it.each([PUBLIC, ADMIN])(
      'GET %s: each goal in sequence order, its round, money, items and contributors',
      async path => {
        const before = await stored();

        const reply = await get(path);

        expect(reply.status).toBe(200);
        expect((reply.data as Json)['goals']).toEqual(EXPECTED_GOALS);
        expect(reply.data).toMatchObject({
          // 0.3 + 0.25; the refunded gift and the allocated ones are not waiting.
          pendingAmount: 0.55,
          // The lowest round is 1 (SHOES, CHILDREN_STUDIES): the first is SHOES.
          autoGoalCategory: SHOES,
          // What every pool holds: 3000 + 50 + 10 + 10 + 4 + 30.5 + 0 + 7 + 12.
          totalGivenToGoals: 3123.5,
          // The contributor rows, each customer once: U1, U2 and U3; U4 has
          // only gifts still waiting, so no row.
          totalContributors: 3,
          currency: 'TND',
        });
        expect(await stored()).toEqual(before);
      },
    );

    it('the public answer keeps the single-pool fields of the AUTO goal', async () => {
      const reply = await get(PUBLIC);

      expect(reply.data).toMatchObject({
        activeGoalCategory: SHOES,
        season: 1,
        totalDonations: 30.5,
        targetAmount: 4000,
        status: DonationPoolStatus.ACTIVE,
      });
    });

    it('a goal with no ACTIVE pool shows the round its opener would give it, empty, and is not opened', async () => {
      await poolModel.deleteOne({
        activeGoalCategory: CHILDREN_STUDIES,
        status: DonationPoolStatus.ACTIVE,
      });
      await pool({
        activeGoalCategory: CHILDREN_STUDIES,
        season: 2,
        status: DonationPoolStatus.FUNDED,
        currentAmount: 3750,
        targetAmount: 3750,
      });
      const before = await stored();

      const reply = await get(ADMIN);

      expect(((reply.data as Json)['goals'] as Json[])[3]).toEqual({
        category: CHILDREN_STUDIES,
        round: 3,
        currentAmount: 0,
        targetAmount: 3750,
        itemPrice: 25,
        targetCount: 150,
        itemsFunded: 0,
        percent: 0,
        contributorCount: 0,
        roundsCompleted: 1,
      });
      expect(await stored()).toEqual(before);
    });
  });

  it('a round counts as completed only when it left ACTIVE having reached a real target', async () => {
    // Left ACTIVE over its target by the 20-round cap: still the current
    // round, not a completed one.
    await pool({ activeGoalCategory: PANTS, season: 1, currentAmount: 9, targetAmount: 9 });
    // Stored with no target (old data): not a completed round, whatever its
    // status.
    await pool({
      activeGoalCategory: SHOES,
      season: 1,
      status: DonationPoolStatus.ARCHIVED,
      isArchived: true,
      currentAmount: 0,
      targetAmount: 0,
    });
    await pool({ activeGoalCategory: SHOES, season: 2, currentAmount: 0, targetAmount: 4000 });

    const goals = (((await get(ADMIN)).data as Json)['goals'] as Json[]).slice(1, 3);

    expect(goals.map(g => [g['category'], g['round'], g['roundsCompleted']])).toEqual([
      [PANTS, 1, 0],
      [SHOES, 2, 0],
    ]);
    expect(goals[0]).toMatchObject({ percent: 100 });
  });

  it('a goal whose stored price is not positive shows nothing funded, never NaN', async () => {
    // Written raw: the admin form refuses a price of 0, older data may hold one.
    await snapshotModel.collection.insertOne({
      category: MEDICINE,
      itemPrice: 0,
      targetCount: 0,
      targetAmount: 0,
      totalAmount: 0,
      itemsFunded: 0,
      percent: 0,
    });

    const medicine = (((await get(ADMIN)).data as Json)['goals'] as Json[])[4];

    expect(medicine).toEqual({
      category: MEDICINE,
      round: 1,
      currentAmount: 0,
      targetAmount: 0,
      itemPrice: 0,
      targetCount: 0,
      itemsFunded: 0,
      percent: 0,
      contributorCount: 0,
      roundsCompleted: 0,
    });
  });

  it('the admin view on an empty database: the five goals at round 1, empty, and nothing created', async () => {
    const reply = await get(ADMIN);

    expect(reply.status).toBe(200);
    const data = reply.data as Json;
    expect(data).toMatchObject({
      pendingAmount: 0,
      autoGoalCategory: TSHIRTS,
      totalGivenToGoals: 0,
      totalContributors: 0,
      currency: 'TND',
    });
    expect(data['goals']).toEqual(
      GOAL_SEQUENCE.map(category => ({
        category,
        round: 1,
        currentAmount: 0,
        targetAmount:
          DEFAULT_CATEGORY_PRICES[category].itemPrice *
          DEFAULT_CATEGORY_PRICES[category].targetCount,
        itemPrice: DEFAULT_CATEGORY_PRICES[category].itemPrice,
        targetCount: DEFAULT_CATEGORY_PRICES[category].targetCount,
        itemsFunded: 0,
        percent: 0,
        contributorCount: 0,
        roundsCompleted: 0,
      })),
    );
    expect(await poolModel.countDocuments()).toBe(0);
    expect(await snapshotModel.countDocuments()).toBe(0);
  });
});
