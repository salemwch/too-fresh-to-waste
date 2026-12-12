/**
 * `GET /donations/stats` is public and read on every home screen, so it is
 * cached briefly in Redis and its two aggregations are index-backed. Against
 * a real MongoDB replica set and a real Redis, over HTTP:
 *
 * - the answer is served from the cache (a write made behind the service's
 *   back is not seen), and the cache entry expires on its own;
 * - every write that moves the fund refreshes it at once: a gift recorded
 *   (the money waiting), a choice, the sweep, a points gift, a refund and an
 *   admin's price;
 * - Redis down: the answer comes from the database;
 * - the money waiting and the contributors of all time are read through an
 *   index (explain on the real server), not a collection scan.
 *
 * Needs REDIS_PASSWORD (the local docker Redis): `test:db:local` loads it.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/donations/__tests__/donation-stats-cache
 */
import { DonationGoalCategory, UserRole, GOAL_SEQUENCE } from '@foodwaste/shared';
import {
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
  Logger,
} from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService } from '../../common/services/cache.service';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { RedisService } from '../../redis/redis.service';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../payments/schemas/platform-transaction.schema';
import { DonationsController } from '../donations.controller';
import {
  DONATION_STATS_CACHE_NAMESPACE,
  DONATION_STATS_CACHE_TTL_SECONDS,
  DonationsService,
} from '../donations.service';
import { DEFAULT_CATEGORY_PRICES } from '../interfaces/donation.interface';
import { DonationPoolSchema, type DonationPoolDocument } from '../schemas/donation-pool.schema';
import {
  DonationPoolSnapshotSchema,
  type DonationPoolSnapshotDocument,
} from '../schemas/donation-pool-snapshot.schema';
import {
  PoolContributorSchema,
  type PoolContributorDocument,
} from '../schemas/pool-contributor.schema';
import { UserDonationSchema, type UserDonationDocument } from '../schemas/user-donation.schema';
import {
  CONTRIBUTORS_ALL_TIME_PIPELINE,
  PENDING_TOTAL_PIPELINE,
} from '../utils/fund-stats.pipelines';

const MONGO_URI = requireMongoTestUri();
const { TSHIRTS, PANTS, SHOES } = DonationGoalCategory;
const HOUR = 60 * 60 * 1000;

type Json = Record<string, unknown>;

describe('GET /donations/stats: cached briefly, refreshed by every write, index-backed (real MongoDB, real Redis, HTTP)', () => {
  let connection: Connection;
  let poolModel: Model<DonationPoolDocument>;
  let snapshotModel: Model<DonationPoolSnapshotDocument>;
  let donationModel: Model<UserDonationDocument>;
  let platformTxModel: Model<PlatformTransactionDocument>;
  let contributorModel: Model<PoolContributorDocument>;
  let redisService: RedisService;
  let cache: CacheService;
  /** The service on the real Redis. */
  let service: DonationsService;
  /** The same service over a Redis that cannot be reached. */
  let redisDown: DonationsService;
  /** The service the HTTP app answers with. */
  let current: DonationsService | undefined;
  let app: INestApplication | undefined;
  let base: string;

  const CUSTOMER = new Types.ObjectId();
  const OTHER = new Types.ObjectId();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = {
        email: 'caller@test.tn',
        userId: CUSTOMER.toString(),
        role: UserRole.CONSUMER,
      };
      return true;
    },
  };

  const serviceOver = (cacheService: CacheService): DonationsService =>
    new DonationsService(
      poolModel,
      snapshotModel,
      donationModel,
      platformTxModel,
      { add: jest.fn().mockResolvedValue(undefined) } as never,
      { runExclusive: jest.fn() } as unknown as CronLockService,
      contributorModel,
      cacheService,
    );

  beforeAll(async () => {
    Logger.overrideLogger(false);
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `donation_stats_cache_${process.pid}_${Date.now()}`,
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

    const config = {
      NODE_ENV: 'test',
      REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
      REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
      REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
    };
    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
      ],
      controllers: [DonationsController],
      providers: [
        CacheService,
        RedisService,
        {
          provide: DonationsService,
          // Delegates to `current`, so one app serves both caches.
          useValue: new Proxy(
            {},
            {
              get: (_target, property) => {
                // Nest probes the value (`then`) before any service exists.
                if (!current) {
                  return undefined;
                }
                const value = (current as unknown as Record<PropertyKey, unknown>)[property];
                return typeof value === 'function' ? value.bind(current) : value;
              },
            },
          ),
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    redisService = moduleRef.get(RedisService);
    cache = moduleRef.get(CacheService);
    // CacheService fails silent: without Redis every "served from the cache"
    // test below would fail for the wrong reason, and the invalidation ones
    // pass for it. Fail here instead.
    expect(redisService.isConnected()).toBe(true);

    service = serviceOver(cache);
    const unreachable = {
      getClient: async () => {
        await Promise.resolve();
        throw new Error('Redis is down');
      },
    } as unknown as RedisService;
    redisDown = serviceOver(new CacheService(unreachable));
  }, 120_000);

  afterAll(async () => {
    if (cache) {
      await cache.invalidateNamespace(DONATION_STATS_CACHE_NAMESPACE);
    }
    await app?.close();
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    current = service;
    await Promise.all([
      poolModel.deleteMany({}),
      snapshotModel.deleteMany({}),
      donationModel.collection.deleteMany({}),
      platformTxModel.deleteMany({}),
      contributorModel.deleteMany({}),
    ]);
    // The five goals open (empty, default prices): with none the answer is null.
    await service.updateGoalSettings(
      GOAL_SEQUENCE.map(category => ({ category, ...DEFAULT_CATEGORY_PRICES[category] })),
    );
    // Nothing a previous test (or a local server) cached.
    await cache.invalidateNamespace(DONATION_STATS_CACHE_NAMESPACE);
  });

  /** An order gift of `userId`, completed `hoursAgo` hours ago. */
  const record = async (amount: number, userId = CUSTOMER, hoursAgo = 1) => {
    const donation = await service.createDonation({
      userId,
      orderId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      amount,
      completedAt: new Date(Date.now() - hoursAgo * HOUR),
    });
    return donation;
  };

  const stats = async (): Promise<Json> => {
    const res = await fetch(`${base}/donations/stats`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Json };
    return body.data;
  };
  const goal = (data: Json, category: DonationGoalCategory): Json =>
    (data['goals'] as Json[]).find(g => g['category'] === category) ?? {};
  const choose = async (category: DonationGoalCategory): Promise<number> => {
    const res = await fetch(`${base}/donations/me/choice`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ category }),
    });
    return res.status;
  };

  describe('served from the cache', () => {
    it('a second read does not see a write made behind the service’s back', async () => {
      await record(0.4);
      await choose(PANTS);
      expect(goal(await stats(), PANTS)['currentAmount']).toBe(0.4);

      // Not through the service: nothing refreshes the cache.
      await poolModel.updateOne({ activeGoalCategory: PANTS }, { $set: { currentAmount: 7 } });

      expect(goal(await stats(), PANTS)['currentAmount']).toBe(0.4);
    });

    it(`the entry expires on its own, within ${DONATION_STATS_CACHE_TTL_SECONDS} s`, async () => {
      await stats();

      const redis = await redisService.getClient();
      const keys: string[] = [];
      for await (const key of redis.scanIterator({ MATCH: `${DONATION_STATS_CACHE_NAMESPACE}*` })) {
        keys.push(...(Array.isArray(key) ? key : [key]));
      }
      expect(keys).toHaveLength(1);
      const ttl = await redis.ttl(keys[0] as string);
      expect(ttl).toBeGreaterThan(0);
      expect(ttl).toBeLessThanOrEqual(DONATION_STATS_CACHE_TTL_SECONDS);
    });
  });

  describe('every write that moves the fund refreshes it', () => {
    it('a gift recorded: the money waiting', async () => {
      expect((await stats())['pendingAmount']).toBe(0);

      await record(0.25);

      expect((await stats())['pendingAmount']).toBe(0.25);
    });

    it('a choice: the goal holds it, nothing waits', async () => {
      await record(0.3);
      expect((await stats())['pendingAmount']).toBe(0.3);

      expect(await choose(SHOES)).toBe(200);

      const after = await stats();
      expect(after['pendingAmount']).toBe(0);
      expect(goal(after, SHOES)).toMatchObject({ currentAmount: 0.3, contributorCount: 1 });
      expect(after['totalContributors']).toBe(1);
    });

    it('the sweep: an unchosen gift goes to the AUTO goal', async () => {
      await record(0.2, CUSTOMER, 30);
      expect((await stats())['pendingAmount']).toBe(0.2);

      expect(await service.runChoiceSweep()).toBe(1);

      const after = await stats();
      expect(after['pendingAmount']).toBe(0);
      expect(goal(after, TSHIRTS)['currentAmount']).toBe(0.2);
    });

    it('a closed account: its waiting gifts allocated at once', async () => {
      await record(0.2);
      expect((await stats())['pendingAmount']).toBe(0.2);

      expect(await service.allocatePendingForUser(CUSTOMER)).toBe(1);

      const after = await stats();
      expect(after['pendingAmount']).toBe(0);
      expect(goal(after, TSHIRTS)['currentAmount']).toBe(0.2);
    });

    it('a points gift', async () => {
      await stats();

      const debit = async (): Promise<string> => {
        await Promise.resolve();
        return 'debited';
      };
      await service.donateFromPoints(2, debit, { userId: OTHER, category: PANTS });

      expect(goal(await stats(), PANTS)).toMatchObject({ currentAmount: 2, contributorCount: 1 });
    });

    it('a refund: the money and the contributor come back out', async () => {
      const gift = await record(0.5);
      await choose(PANTS);
      expect(goal(await stats(), PANTS)).toMatchObject({ currentAmount: 0.5, contributorCount: 1 });

      expect(await service.reverseForOrder(gift.orderId, 'refunded')).toBe('POOL_REDUCED');

      const after = await stats();
      expect(goal(after, PANTS)).toMatchObject({ currentAmount: 0, contributorCount: 0 });
      expect(after['totalContributors']).toBe(0);
    });

    it('a refund of a gift still waiting: the money waiting', async () => {
      const gift = await record(0.5);
      expect((await stats())['pendingAmount']).toBe(0.5);

      expect(await service.reverseForOrder(gift.orderId, 'refunded')).toBe('NOT_ALLOCATED');

      expect((await stats())['pendingAmount']).toBe(0);
    });

    it('an admin’s price', async () => {
      await record(0.5);
      await choose(PANTS);
      expect(goal(await stats(), PANTS)['itemPrice']).toBe(15);

      await service.updateGoalSettings([{ category: PANTS, itemPrice: 4, targetCount: 10 }]);

      expect(goal(await stats(), PANTS)).toMatchObject({ itemPrice: 4, targetAmount: 40 });
    });
  });

  it('Redis down: the answer comes from the database', async () => {
    await record(0.4);
    await choose(PANTS);
    current = redisDown;

    const first = await stats();
    await poolModel.updateOne({ activeGoalCategory: PANTS }, { $set: { currentAmount: 3 } });
    const second = await stats();

    expect(goal(first, PANTS)['currentAmount']).toBe(0.4);
    // Nothing cached: the database, each time.
    expect(goal(second, PANTS)['currentAmount']).toBe(3);
  });

  describe('index-backed (explain on the real server)', () => {
    const plan = async (explained: unknown): Promise<string> => {
      const text = JSON.stringify(await Promise.resolve(explained));
      return text;
    };

    it('the money waiting is read through the PENDING gifts’ index, not a collection scan', async () => {
      await record(0.1);
      await record(0.2, OTHER);

      const text = await plan(donationModel.aggregate(PENDING_TOTAL_PIPELINE).explain());

      expect(text).toContain('pending_gifts_by_deadline');
      expect(text).not.toContain('COLLSCAN');
    });

    it('the contributors of all time are read through the contributors’ user index, not a collection scan', async () => {
      await contributorModel.insertMany([
        { poolId: new Types.ObjectId(), userId: CUSTOMER },
        { poolId: new Types.ObjectId(), userId: CUSTOMER },
        { poolId: new Types.ObjectId(), userId: OTHER },
      ]);

      const text = await plan(contributorModel.aggregate(CONTRIBUTORS_ALL_TIME_PIPELINE).explain());

      expect(text).toContain('contributors_by_user');
      expect(text).not.toContain('COLLSCAN');
      const [row] = await contributorModel.aggregate<{ count: number }>(
        CONTRIBUTORS_ALL_TIME_PIPELINE,
      );
      expect(row?.count).toBe(2);
    });
  });
});
