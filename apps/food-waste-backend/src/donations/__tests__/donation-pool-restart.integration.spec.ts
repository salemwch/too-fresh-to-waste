/**
 * The admin's restart names the round the admin was looking at
 * (`POST /admin/donations/pool/reset`, body `{ season }`), and only that
 * round is restarted (every goal opens the next round). Without it, two
 * admins restarting together both restarted: two rounds were added and the
 * history kept an empty one.
 * Real MongoDB (replica set), real HTTP and validation.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/donations/__tests__/donation-pool-restart
 */
import { type INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DonationGoalCategory } from '@foodwaste/shared';
import mongoose, { Connection, Model } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { DonationsAdminController } from '../donations-admin.controller';
import { GOAL_SEQUENCE } from '../constants/goal-sequence.constant';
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
const PATH = '/admin/donations/pool/reset';

type Json = Record<string, unknown>;

describe('The admin restart names the round it restarts (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let app: INestApplication | undefined;
  let base: string;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_pool_restart_${process.pid}_${Date.now()}`,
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
    await Promise.all([poolModel.syncIndexes(), snapshotModel.syncIndexes()]);

    // The restart reads and writes only the pools and the snapshots; the
    // other dependencies are never used.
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
      controllers: [DonationsAdminController],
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
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 120_000);

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await Promise.all([poolModel.deleteMany({}), snapshotModel.deleteMany({})]);
  });

  const pool = async (over: Json): Promise<void> => {
    await poolModel.create({
      currentAmount: 120,
      targetAmount: 480,
      mealCount: 0,
      contributorCount: 4,
      status: DonationPoolStatus.ACTIVE,
      cause: 'Community Food Relief',
      activeGoalCategory: DonationGoalCategory.PANTS,
      startDate: new Date(),
      season: 3,
      goalIndex: 1,
      completedGoals: [DonationGoalCategory.TSHIRTS],
      isArchived: false,
      ...over,
    });
  };

  /** 2xx answers are held to `openapi.json` before the test reads them. */
  const restart = async (body?: Json): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}${PATH}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    await assertFetchContract('POST', PATH, res.clone());
    return { status: res.status, body: (await res.json()) as Json };
  };

  const stored = async () => {
    const pools = await poolModel
      .find({}, { status: 1, season: 1, activeGoalCategory: 1, isArchived: 1 })
      .sort({ _id: 1 })
      .lean();
    return pools;
  };

  const activePools = () => poolModel.find({ status: DonationPoolStatus.ACTIVE }).lean();
  /** The rounds of the ACTIVE pools after a restart: every goal, at `round`. */
  const everyGoalAt = (round: number) => GOAL_SEQUENCE.map(() => round);

  it('a restart of the round shown opens every goal at the next round', async () => {
    await pool({ season: 3 });

    const reply = await restart({ season: 3 });

    expect(reply.status).toBe(200);
    expect(reply.body['data']).toMatchObject({
      season: 4,
      activeGoalCategory: DonationGoalCategory.TSHIRTS,
      totalDonations: 0,
    });
    const active = await activePools();
    expect(active.map(p => p.season)).toEqual(everyGoalAt(4));
  });

  it('a round stored as SEASON_COMPLETE is shown, and its restart goes through', async () => {
    await pool({
      status: DonationPoolStatus.SEASON_COMPLETE,
      activeGoalCategory: DonationGoalCategory.MEDICINE,
      goalIndex: 4,
      season: 2,
    });

    const reply = await restart({ season: 2 });

    expect(reply.status).toBe(200);
    expect(reply.body['data']).toMatchObject({ season: 3 });
  });

  it('two restarts of the same round at once: one restarts, the other answers 409', async () => {
    await pool({ season: 3 });

    const replies = await Promise.all([restart({ season: 3 }), restart({ season: 3 })]);

    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
    expect(replies.find(r => r.status === 409)?.body['code']).toBe('CONFLICT');
    // One round added, not two: no empty round in the history.
    expect((await activePools()).map(p => p.season)).toEqual(everyGoalAt(4));
    expect(await poolModel.countDocuments({ season: 5 })).toBe(0);
  });

  it.each([
    ['no pool at all', async () => {}],
    [
      'only archived pools and their prices',
      async () => {
        await pool({ season: 3, status: DonationPoolStatus.ARCHIVED, isArchived: true });
        await snapshotModel.create({
          category: DonationGoalCategory.TSHIRTS,
          itemPrice: 1,
          targetCount: 5,
          totalAmount: 0,
        });
      },
    ],
  ])(
    'nothing shown (%s), two restarts at once: one opens a round, the other answers 409',
    async (_, arrange) => {
      await arrange();

      const replies = await Promise.all([restart({}), restart({})]);

      expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
      expect(replies.find(r => r.status === 409)?.body['code']).toBe('CONFLICT');
      expect(await activePools()).toHaveLength(GOAL_SEQUENCE.length);
    },
  );

  it('a restart overtaken by another right after its round check answers 409', async () => {
    await pool({ season: 3 });
    const exec = mongoose.Query.prototype.exec;
    let overtaking: Promise<{ status: number }> | undefined;
    // The first restart has checked the round shown; the other one runs to
    // the end before the first reads the newest pool (its next read, sorted).
    jest.spyOn(mongoose.Query.prototype, 'exec').mockImplementation(async function (
      this: mongoose.Query<unknown, unknown>,
    ) {
      const newestRead =
        this.model.collection.name === poolModel.collection.name &&
        // `op` is set on every query at runtime; Mongoose's types leave it out.
        (this as unknown as { op?: string }).op === 'findOne' &&
        this.getOptions().sort !== undefined;
      if (newestRead && overtaking === undefined) {
        overtaking = restart({ season: 3 });
        await overtaking;
      }
      const result: unknown = await exec.call(this);
      return result;
    });

    const overtaken = await restart({ season: 3 });

    expect([(await overtaking)?.status, overtaken.status]).toEqual([200, 409]);
    expect((await activePools()).map(p => p.season)).toEqual(everyGoalAt(4));
  });

  it('the newest pool stored with no round number counts as round 1: its restart opens round 2', async () => {
    await poolModel.collection.insertOne({
      currentAmount: 0,
      targetAmount: 480,
      mealCount: 0,
      contributorCount: 0,
      status: DonationPoolStatus.ACTIVE,
      cause: 'Community Food Relief',
      activeGoalCategory: DonationGoalCategory.PANTS,
      startDate: new Date(),
      goalIndex: 1,
      completedGoals: [DonationGoalCategory.TSHIRTS],
      isArchived: false,
      createdAt: new Date(),
    });

    const replies = await Promise.all([restart({ season: 1 }), restart({ season: 1 })]);

    expect(replies.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await activePools()).map(p => p.season)).toEqual(everyGoalAt(2));
  });

  it('a restart of a round no longer shown answers 409 CONFLICT and changes nothing', async () => {
    await pool({ season: 3, status: DonationPoolStatus.ARCHIVED, isArchived: true });
    await pool({ season: 4, activeGoalCategory: DonationGoalCategory.TSHIRTS, goalIndex: 0 });
    const before = await stored();

    const reply = await restart({ season: 3 });

    expect(reply.status).toBe(409);
    expect(reply.body['code']).toBe('CONFLICT');
    expect(await stored()).toEqual(before);
  });

  it('nothing shown and no round named: the restart opens round 1', async () => {
    const reply = await restart({});

    expect(reply.status).toBe(200);
    expect(reply.body['data']).toMatchObject({
      season: 1,
      activeGoalCategory: DonationGoalCategory.TSHIRTS,
    });
  });

  it.each([
    ['names no round (a client from before the change)', undefined],
    ['names no round, empty body', {}],
  ])('a round is shown and the restart %s: 409, nothing changes', async (_, body) => {
    await pool({ season: 3 });
    const before = await stored();

    const reply = await restart(body);

    expect(reply.status).toBe(409);
    expect(await stored()).toEqual(before);
  });

  it('nothing shown but a round named: 409, nothing is opened', async () => {
    await pool({ season: 3, status: DonationPoolStatus.ARCHIVED, isArchived: true });
    const before = await stored();

    const reply = await restart({ season: 3 });

    expect(reply.status).toBe(409);
    expect(await stored()).toEqual(before);
  });

  it.each([0, -1, 1.5, '3'])('a round of %p answers 400 and changes nothing', async season => {
    await pool({ season: 3 });
    const before = await stored();

    const reply = await restart({ season });

    expect(reply.status).toBe(400);
    expect(await stored()).toEqual(before);
  });
});
