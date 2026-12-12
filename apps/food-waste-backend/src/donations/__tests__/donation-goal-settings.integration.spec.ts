/**
 * The admin's donation settings with five goals open at once (owner,
 * 2026-12-11), through real HTTP (guards, validation, error filter) against a
 * real MongoDB replica set, every 2xx body held to `openapi.json`:
 *
 * - `PATCH /admin/donations/pool` sets each goal's item price and count, and
 *   nothing else. The goal's current round takes the new target; a target
 *   its balance already reaches funds that round in the same transaction and
 *   opens the next with the rest.
 * - Moving "the active goal" and restarting a round meant something only while
 *   one goal was funded at a time: the fields are refused and the restart
 *   route is gone.
 * - `GET /admin/donations/history` lists the past rounds by goal.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/donations/__tests__/donation-goal-settings
 */
import { DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';
import { type INestApplication, Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { passThroughCache } from '../../../test/helpers/pass-through-cache';
import { AdminOnlyGuard } from '../../admin/guards/admin-only.guard';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import type { CronLockService } from '../../common/services/cron-lock.service';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../payments/schemas/platform-transaction.schema';
import { DonationsAdminController } from '../donations-admin.controller';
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
import {
  PoolContributorSchema,
  type PoolContributorDocument,
} from '../schemas/pool-contributor.schema';
import { UserDonationSchema, type UserDonationDocument } from '../schemas/user-donation.schema';

const MONGO_URI = requireMongoTestUri();
const { TSHIRTS, PANTS, SHOES, MEDICINE } = DonationGoalCategory;
const ADMIN_ID = new Types.ObjectId().toString();

type Json = Record<string, unknown>;

const defaultTarget = (category: DonationGoalCategory) =>
  DEFAULT_CATEGORY_PRICES[category].itemPrice * DEFAULT_CATEGORY_PRICES[category].targetCount;

describe('The admin’s per-goal donation settings (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let contributorModel: Model<PoolContributorDocument>;
  let service: DonationsService;
  let app: INestApplication | undefined;
  let base: string;

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_goal_settings_${process.pid}_${Date.now()}`,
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
    await Promise.all([
      poolModel.syncIndexes(),
      snapshotModel.syncIndexes(),
      donationModel.syncIndexes(),
      platformTxModel.syncIndexes(),
      contributorModel.syncIndexes(),
    ]);

    service = new DonationsService(
      poolModel,
      snapshotModel,
      donationModel,
      platformTxModel,
      { add: jest.fn().mockResolvedValue(undefined) } as never,
      { runExclusive: jest.fn() } as unknown as CronLockService,
      contributorModel,
      passThroughCache(),
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [DonationsAdminController],
      providers: [{ provide: DonationsService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({
        canActivate: (ctx: { switchToHttp: () => { getRequest: () => Json } }) => {
          ctx.switchToHttp().getRequest()['user'] = { userId: ADMIN_ID, role: 'admin' };
          return true;
        },
      })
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

  afterAll(async () => {
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    await Promise.all([
      poolModel.deleteMany({}),
      snapshotModel.deleteMany({}),
      donationModel.collection.deleteMany({}),
      platformTxModel.deleteMany({}),
      contributorModel.deleteMany({}),
    ]);
  });

  const call = async (
    method: HttpMethod,
    path: string,
    body?: unknown,
  ): Promise<{ status: number; body: Json }> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.status < 300) {
      await assertFetchContract(method, path, res.clone());
    }
    return { status: res.status, body: (await res.json()) as Json };
  };
  const patch = async (body: unknown) => {
    const reply = await call('PATCH', '/admin/donations/pool', body);
    return reply;
  };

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

  const poolsOf = (category: DonationGoalCategory) =>
    poolModel.find({ activeGoalCategory: category }).sort({ season: 1 }).lean();
  const activePools = () =>
    poolModel.find({ status: DonationPoolStatus.ACTIVE, isArchived: false }).lean();
  const snapshotOf = (category: DonationGoalCategory) => snapshotModel.findOne({ category }).lean();
  const poolsTotal = async () => {
    const pools = await poolModel.find().lean();
    return parseFloat(pools.reduce((sum, p) => sum + p.currentAmount, 0).toFixed(3));
  };
  const everything = async () => {
    const [pools, snapshots] = await Promise.all([
      poolModel.find().sort({ _id: 1 }).lean(),
      snapshotModel.find().sort({ _id: 1 }).lean(),
    ]);
    return { pools, snapshots };
  };

  describe('PATCH /admin/donations/pool: a goal’s price and count', () => {
    it('a target the balance already passes funds the round in the same write, the rest opens the next', async () => {
      await storeAllActive(2, { [PANTS]: { currentAmount: 9.5, contributorCount: 3 } });

      const reply = await patch({
        categoryPricing: [{ category: PANTS, itemPrice: 1, targetCount: 8 }],
      });

      expect(reply.status).toBe(200);
      const [round2, round3] = await poolsOf(PANTS);
      expect(round2).toMatchObject({
        season: 2,
        status: DonationPoolStatus.FUNDED,
        currentAmount: 8,
        targetAmount: 8,
        contributorCount: 3,
      });
      expect(round3).toMatchObject({
        season: 3,
        status: DonationPoolStatus.ACTIVE,
        currentAmount: 1.5,
        targetAmount: 8,
      });
      expect(await snapshotOf(PANTS)).toMatchObject({
        itemPrice: 1,
        targetCount: 8,
        targetAmount: 8,
        totalAmount: 1.5,
      });
      expect(await activePools()).toHaveLength(GOAL_SEQUENCE.length);
      expect(await poolsTotal()).toBe(9.5);
      // The answer is the five goals as they stand after the write.
      const goals = (reply.body['data'] as Json)['goals'] as Json[];
      expect(goals.map(g => g['category'])).toEqual([...GOAL_SEQUENCE]);
      expect(goals[1]).toMatchObject({
        category: PANTS,
        round: 3,
        currentAmount: 1.5,
        targetAmount: 8,
        itemPrice: 1,
        targetCount: 8,
        roundsCompleted: 1,
      });
    });

    it('a balance exactly at the new target: funded, and the next round opens empty', async () => {
      await storeAllActive(1, { [SHOES]: { currentAmount: 6 } });

      await patch({ categoryPricing: [{ category: SHOES, itemPrice: 2, targetCount: 3 }] });

      const [round1, round2] = await poolsOf(SHOES);
      expect(round1).toMatchObject({ status: DonationPoolStatus.FUNDED, currentAmount: 6 });
      expect(round2).toMatchObject({
        season: 2,
        status: DonationPoolStatus.ACTIVE,
        currentAmount: 0,
        targetAmount: 6,
      });
    });

    it('a balance several new targets deep funds each round and leaves the rest in the last', async () => {
      await storeAllActive(1, { [MEDICINE]: { currentAmount: 21 } });

      await patch({ categoryPricing: [{ category: MEDICINE, itemPrice: 1, targetCount: 5 }] });

      const pools = await poolsOf(MEDICINE);
      expect(pools.map(p => [p.season, p.status, p.currentAmount])).toEqual([
        [1, DonationPoolStatus.FUNDED, 5],
        [2, DonationPoolStatus.FUNDED, 5],
        [3, DonationPoolStatus.FUNDED, 5],
        [4, DonationPoolStatus.FUNDED, 5],
        [5, DonationPoolStatus.ACTIVE, 1],
      ]);
      expect(await poolsTotal()).toBe(21);
    });

    it('a balance more than 20 targets deep: 20 rounds funded, the rest waits ACTIVE for the next credit', async () => {
      await storeAllActive(1, { [MEDICINE]: { currentAmount: 25 } });

      await patch({ categoryPricing: [{ category: MEDICINE, itemPrice: 0.1, targetCount: 10 }] });

      const pools = await poolsOf(MEDICINE);
      expect(pools).toHaveLength(21);
      expect(pools.slice(0, 20).every(p => p.status === DonationPoolStatus.FUNDED)).toBe(true);
      expect(pools.slice(0, 20).every(p => p.currentAmount === 1)).toBe(true);
      expect(pools[20]).toMatchObject({
        season: 21,
        status: DonationPoolStatus.ACTIVE,
        currentAmount: 5,
        targetAmount: 1,
      });
      expect(await poolsTotal()).toBe(25);
    });

    it('a higher target: the current round takes it, nothing is funded', async () => {
      await storeAllActive(1, { [TSHIRTS]: { currentAmount: 40 } });

      await patch({ categoryPricing: [{ category: TSHIRTS, itemPrice: 12, targetCount: 400 }] });

      const [round1, ...later] = await poolsOf(TSHIRTS);
      expect(round1).toMatchObject({
        status: DonationPoolStatus.ACTIVE,
        currentAmount: 40,
        targetAmount: 4800,
      });
      expect(later).toEqual([]);
    });

    it('only the goals named change; several in one call', async () => {
      await storeAllActive(1);
      const before = await poolsOf(SHOES);

      await patch({
        categoryPricing: [
          { category: TSHIRTS, itemPrice: 11, targetCount: 100 },
          { category: MEDICINE, itemPrice: 6, targetCount: 50 },
        ],
      });

      expect((await poolsOf(TSHIRTS))[0]).toMatchObject({ targetAmount: 1100 });
      expect((await poolsOf(MEDICINE))[0]).toMatchObject({ targetAmount: 300 });
      expect(await poolsOf(SHOES)).toEqual(before);
    });

    it('a goal with no ACTIVE pool is opened at its new target', async () => {
      await storePool(PANTS, 2, DonationPoolStatus.FUNDED);

      await patch({ categoryPricing: [{ category: PANTS, itemPrice: 3, targetCount: 7 }] });

      const pools = await poolsOf(PANTS);
      expect(pools.map(p => [p.season, p.status, p.targetAmount])).toEqual([
        [2, DonationPoolStatus.FUNDED, defaultTarget(PANTS)],
        [3, DonationPoolStatus.ACTIVE, 21],
      ]);
    });

    it('a write that fails part way changes nothing: no price, no target, no funding', async () => {
      await storeAllActive(1, { [PANTS]: { currentAmount: 9 } });
      const before = await everything();
      // The second goal's funding fails after the first goal's price was written.
      const original = poolModel.updateOne.bind(poolModel);
      jest.spyOn(poolModel, 'updateOne').mockImplementation(((...args: unknown[]) => {
        const update = args[1] as Json | undefined;
        const set = update?.['$set'] as Json | undefined;
        if (set?.['status'] === DonationPoolStatus.FUNDED) {
          throw new Error('write lost');
        }
        return (original as (...a: unknown[]) => unknown)(...args);
      }) as never);

      const reply = await patch({
        categoryPricing: [
          { category: TSHIRTS, itemPrice: 11, targetCount: 100 },
          { category: PANTS, itemPrice: 1, targetCount: 8 },
        ],
      });

      expect(reply.status).toBe(500);
      jest.restoreAllMocks();
      expect(await everything()).toEqual(before);
    });

    it.each([
      [
        'the same goal twice',
        {
          categoryPricing: [
            { category: PANTS, itemPrice: 1, targetCount: 8 },
            { category: PANTS, itemPrice: 2, targetCount: 8 },
          ],
        },
      ],
      ['no goal', { categoryPricing: [] }],
      ['no categoryPricing', {}],
      ['a price of 0', { categoryPricing: [{ category: PANTS, itemPrice: 0, targetCount: 8 }] }],
      [
        'a fractional count',
        { categoryPricing: [{ category: PANTS, itemPrice: 1, targetCount: 1.5 }] },
      ],
      [
        'an unknown goal',
        { categoryPricing: [{ category: 'BOOKS', itemPrice: 1, targetCount: 8 }] },
      ],
      // The single-pool settings are gone: one goal is no longer "the" goal.
      ['the removed targetAmount', { targetAmount: 800 }],
      ['the removed cause', { cause: 'Winter relief' }],
      ['the removed activeGoalCategory', { activeGoalCategory: SHOES }],
      ['the removed targetDate', { targetDate: '2027-01-01T00:00:00.000Z' }],
    ])('%s: 400, nothing changes', async (_case, body) => {
      await storeAllActive(1, { [PANTS]: { currentAmount: 9 } });
      const before = await everything();

      const reply = await patch(body);

      expect(reply.status).toBe(400);
      expect(await everything()).toEqual(before);
    });
  });

  it('the round restart is gone: POST /admin/donations/pool/reset answers 404 and changes nothing', async () => {
    await storeAllActive(3);
    const before = await everything();

    const reply = await call('POST', '/admin/donations/pool/reset', { season: 3 });

    expect(reply.status).toBe(404);
    expect(await everything()).toEqual(before);
  });

  describe('GET /admin/donations/history', () => {
    it('the past rounds by goal in sequence order, newest round first; the open rounds are not history', async () => {
      await storeAllActive(3);
      await storePool(PANTS, 1, DonationPoolStatus.FUNDED, { contributorCount: 4 });
      await storePool(PANTS, 2, DonationPoolStatus.ARCHIVED, { contributorCount: 2 });
      await storePool(TSHIRTS, 1, DonationPoolStatus.SEASON_COMPLETE);
      const archivedAt = new Date('2026-11-01T00:00:00.000Z');
      await storePool(TSHIRTS, 2, DonationPoolStatus.ARCHIVED, {
        currentAmount: 12,
        archivedAt,
      });
      // Older round archived, newer one only funded: stored order, status
      // order and round order all disagree with newest first.
      await storePool(SHOES, 1, DonationPoolStatus.ARCHIVED);
      await storePool(SHOES, 2, DonationPoolStatus.FUNDED);

      const reply = await call('GET', '/admin/donations/history');

      expect(reply.status).toBe(200);
      const history = reply.body['data'] as Json[];
      expect(history.map(h => h['category'])).toEqual([TSHIRTS, PANTS, SHOES]);
      const [tshirts, pants, shoes] = history as [Json, Json, Json];
      expect((shoes['rounds'] as Json[]).map(r => r['round'])).toEqual([2, 1]);
      expect((tshirts['rounds'] as Json[]).map(r => [r['round'], r['status']])).toEqual([
        [2, DonationPoolStatus.ARCHIVED],
        [1, DonationPoolStatus.SEASON_COMPLETE],
      ]);
      expect((tshirts['rounds'] as Json[])[0]).toMatchObject({
        round: 2,
        currentAmount: 12,
        targetAmount: defaultTarget(TSHIRTS),
        archivedAt: archivedAt.toISOString(),
      });
      expect((pants['rounds'] as Json[]).map(r => [r['round'], r['contributorCount']])).toEqual([
        [2, 2],
        [1, 4],
      ]);
      expect((pants['rounds'] as Json[])[1]).toMatchObject({ archivedAt: null });
    });

    it('no past round: an empty list', async () => {
      await storeAllActive(1);

      const reply = await call('GET', '/admin/donations/history');

      expect(reply.body['data']).toEqual([]);
    });
  });
});
