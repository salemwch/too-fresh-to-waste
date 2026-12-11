/**
 * The two GETs of the donation fund read and never write (owner, 2026-11-14:
 * a GET never creates a record): `GET /donations/stats` (public) and
 * `GET /admin/donations/pool`. Real MongoDB, real HTTP.
 *
 * Both used `getCurrentStats`, which creates a pool when none is ACTIVE. That
 * is the state between seasons: the last goal funded, the pool
 * SEASON_COMPLETE, the next season waiting for an admin. Every read in that
 * window created an ACTIVE pool hard-coded to season 1, and the next
 * donations went into it.
 */
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DonationGoalCategory } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { DonationsAdminController } from '../donations-admin.controller';
import { DonationsController } from '../donations.controller';
import { DonationsService } from '../donations.service';
import {
  DonationPoolSchema,
  DonationPoolStatus,
  type DonationPoolDocument,
} from '../schemas/donation-pool.schema';
import {
  DonationPoolSnapshotSchema,
  type DonationPoolSnapshotDocument,
} from '../schemas/donation-pool-snapshot.schema';

const MONGO_URI = requireMongoTestUri();

const ROUTES = [
  ['public', '/donations/stats'],
  ['admin', '/admin/donations/pool'],
] as const;

describe('The donation fund GETs read only (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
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
    const snapshotModel = connection.model(
      'DonationPoolSnapshot',
      DonationPoolSnapshotSchema,
    ) as unknown as Model<DonationPoolSnapshotDocument>;
    await Promise.all([poolModel.syncIndexes(), snapshotModel.syncIndexes()]);

    // The real constructor: it writes nothing (no pool at boot). The GETs read
    // only the pools and the snapshots; the other dependencies are never used.
    const service = new DonationsService(
      poolModel,
      snapshotModel,
      {} as never,
      {} as never,
      {} as never,
      {} as unknown as CronLockService,
      {} as never,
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
    await poolModel.deleteMany({});
  });

  const pool = async (over: Record<string, unknown>): Promise<Types.ObjectId> => {
    const created = await poolModel.create({
      currentAmount: 120,
      targetAmount: 480,
      mealCount: 0,
      contributorCount: 4,
      status: DonationPoolStatus.ACTIVE,
      cause: 'Community Food Relief',
      activeGoalCategory: DonationGoalCategory.TSHIRTS,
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

  const storedPools = async () => {
    const pools = await poolModel
      .find({}, { status: 1, season: 1, activeGoalCategory: 1 })
      .sort({ _id: 1 })
      .lean();
    return pools;
  };

  describe.each(ROUTES)('%s %s', (_who, path) => {
    it('no pool at all: 200 with data null, and no pool is created', async () => {
      const reply = await get(path);

      expect(reply).toEqual({ status: 200, data: null });
      expect(await poolModel.countDocuments()).toBe(0);
    });

    it('a season waiting for approval is shown as it is, and no season-1 pool appears', async () => {
      await pool({
        status: DonationPoolStatus.SEASON_COMPLETE,
        activeGoalCategory: DonationGoalCategory.MEDICINE,
        currentAmount: 480,
        goalIndex: 4,
      });
      const before = await storedPools();

      const reply = await get(path);

      expect(reply.status).toBe(200);
      expect(reply.data).toMatchObject({
        status: DonationPoolStatus.SEASON_COMPLETE,
        season: 3,
        activeGoalCategory: DonationGoalCategory.MEDICINE,
      });
      expect(await storedPools()).toEqual(before);
    });

    it('the newest waiting season is the one shown', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 2, goalIndex: 4 });
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 3, goalIndex: 4 });

      const reply = await get(path);

      expect(reply.data).toMatchObject({ season: 3 });
    });

    it('the active pool wins over a completed one, and the figures are its own', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, season: 2, goalIndex: 4 });
      await pool({ season: 3, currentAmount: 120, targetAmount: 480 });
      const before = await storedPools();

      const reply = await get(path);

      expect(reply.data).toMatchObject({
        status: DonationPoolStatus.ACTIVE,
        season: 3,
        totalDonations: 120,
        targetAmount: 480,
        progressPercentage: 25,
      });
      expect(await storedPools()).toEqual(before);
    });

    it('five goals open: the legacy fields describe the goal an unchosen gift would go to', async () => {
      // TSHIRTS and PANTS are a round ahead: the sequence rule picks SHOES.
      const ahead = [DonationGoalCategory.TSHIRTS, DonationGoalCategory.PANTS];
      for (const category of Object.values(DonationGoalCategory)) {
        await pool({
          activeGoalCategory: category,
          season: ahead.includes(category) ? 4 : 3,
          currentAmount: category === DonationGoalCategory.SHOES ? 60 : 10,
        });
      }
      const before = await storedPools();

      const reply = await get(path);

      expect(reply.data).toMatchObject({
        activeGoalCategory: DonationGoalCategory.SHOES,
        season: 3,
        totalDonations: 60,
      });
      expect(await storedPools()).toEqual(before);
    });

    it.each([DonationPoolStatus.FUNDED, DonationPoolStatus.ARCHIVED])(
      'a %s pool alone is not shown: data null, nothing created',
      async status => {
        await pool({ status, isArchived: status === DonationPoolStatus.ARCHIVED });

        const reply = await get(path);

        expect(reply.data).toBeNull();
        expect(await poolModel.countDocuments()).toBe(1);
      },
    );

    it('an archived completed season is not shown', async () => {
      await pool({ status: DonationPoolStatus.SEASON_COMPLETE, isArchived: true });

      expect((await get(path)).data).toBeNull();
    });
  });
});
