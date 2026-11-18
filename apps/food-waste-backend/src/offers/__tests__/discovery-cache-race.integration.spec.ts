/**
 * The featured and urgent lists show an offer edit on the next read, even when
 * a read was building its page while the edit ran. Real Redis, real MongoDB,
 * real HTTP.
 *
 * The race (review 2026-11-18): a read misses the cache and builds its page
 * from the database; an edit commits and invalidates the lists, with nothing
 * cached yet to remove; the read then stores the page it built before the
 * edit. With a prefix purge as the only invalidation, every later read was
 * served that page, with the old card copy, until the TTL (120 s featured,
 * 60 s urgent).
 *
 * The read is held open by wrapping the list's database fetch: the fetch runs
 * for real, then waits until the test has made the edit and the edit's
 * invalidation (fired without being awaited) has reached Redis.
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD (`test:db:local` starts the
 * local Redis) and MONGO_TEST_URI.
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService, cacheGenerationKey } from '../../common/services/cache.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { RedisService } from '../../redis/redis.service';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

import type { TestingModule } from '@nestjs/testing';

const MONGO_URI = requireMongoTestUri();
const HOUR_MS = 60 * 60 * 1000;

type Fetcher = 'fetchFeaturedOffers' | 'fetchExpiringOffers';

/** Each cached discovery list: its route, its database fetch, and its cache namespace. */
const LISTS: ReadonlyArray<{ name: string; path: string; fetcher: Fetcher; namespace: string }> = [
  {
    name: 'featured',
    path: '/offers/featured?limit=10',
    fetcher: 'fetchFeaturedOffers',
    namespace: 'offers:featured:',
  },
  {
    name: 'urgent',
    path: '/offers/urgent?hoursUntilExpiry=5&limit=10',
    fetcher: 'fetchExpiringOffers',
    namespace: 'offers:urgent:',
  },
];

interface Caller {
  userId: string;
  role: UserRole;
}

/**
 * Records every promise the cache service hands out, in call order, so a test
 * can wait for the calls an offer write made without naming them: the write
 * fires its invalidation without awaiting it.
 */
function trackCacheCalls(cache: CacheService): {
  mark: () => number;
  settledSince: (mark: number) => Promise<void>;
} {
  const calls: Array<Promise<unknown>> = [];
  const target = cache as unknown as Record<string, unknown>;
  for (const name of Object.getOwnPropertyNames(CacheService.prototype)) {
    const method = target[name];
    if (name === 'constructor' || typeof method !== 'function') {
      continue;
    }
    target[name] = (...args: unknown[]): unknown => {
      const result: unknown = (method as (...a: unknown[]) => unknown).apply(cache, args);
      if (result instanceof Promise) {
        calls.push(result);
      }
      return result;
    };
  }
  return {
    mark: () => calls.length,
    settledSince: async mark => {
      await Promise.allSettled(calls.slice(mark));
    },
  };
}

describe('Discovery lists show an edit made while a read was building its page (real Redis, MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<never>;
  let module: TestingModule;
  let cache: CacheService;
  let cacheCalls: ReturnType<typeof trackCacheCalls>;
  let service: OffersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;

  const owner = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };
  const CONSUMER: Caller = { userId: new Types.ObjectId().toHexString(), role: UserRole.CONSUMER };

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  /** Removes every page of both lists, so each test starts from a cache miss. */
  const clearLists = async (): Promise<void> => {
    await Promise.all(
      LISTS.map(async list => {
        await cache.delByPrefix(list.namespace);
      }),
    );
  };

  /** Deletes a list's generation, as a Redis that restarted empty would have lost it. */
  const loseGeneration = async (namespace: string): Promise<void> => {
    await cache.del(cacheGenerationKey(namespace));
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `discovery_cache_race_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    await connection
      .collection('users')
      .insertOne({ _id: owner, role: 'merchant', firstName: 'Amel', lastName: 'Owner' });
    await establishmentModel.collection.insertOne({
      _id: shop,
      ownerId: owner,
      name: 'Boulangerie A',
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      subscriptionStatus: 'paid',
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
    } as never);

    module = await Test.createTestingModule({
      providers: [
        RedisService,
        CacheService,
        {
          provide: ConfigService,
          useValue: new ConfigService({
            REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
            REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
            REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
          }),
        },
      ],
    }).compile();
    await module.init(); // RedisService connects in onModuleInit
    expect(module.get(RedisService).isConnected()).toBe(true);
    cache = module.get(CacheService);
    cacheCalls = trackCacheCalls(cache);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      connection,
      establishmentsService,
      cacheService: cache,
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: { warn: jest.fn(), log: jest.fn(), error: jest.fn(), debug: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController],
      providers: [
        { provide: OffersService, useValue: service },
        { provide: SupabaseStorageService, useValue: {} },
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    if (cache) {
      await clearLists();
      await Promise.all(
        LISTS.map(async list => {
          await loseGeneration(list.namespace);
        }),
      );
    }
    await module?.close();
    await connection?.dropDatabase();
    await connection?.close();
  });

  beforeEach(async () => {
    await offerModel.collection.deleteMany({});
    await clearLists();
  });

  /** A featured offer on sale, ending in two hours: on both lists. */
  async function put(title: string): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const now = Date.now();
    await offerModel.collection.insertOne({
      _id,
      title,
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: shop,
      type: 'surprise_bag',
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      isFeaturedManual: true,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/offer.jpg'],
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(now - HOUR_MS),
      availableUntil: new Date(now + 2 * HOUR_MS),
      createdAt: new Date(),
    } as never);
    return _id;
  }

  /** The card titles a consumer is shown on `path`. */
  async function titlesOn(path: string): Promise<string[]> {
    caller = CONSUMER;
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ title: string }> };
    return body.data.map(card => card.title);
  }

  /** The owner renames the offer; resolves once the edit and its cache invalidation are done. */
  async function rename(id: Types.ObjectId, title: string): Promise<void> {
    caller = OWNER;
    const mark = cacheCalls.mark();
    const res = await fetch(`${base}/offers/${id.toHexString()}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(200);
    await cacheCalls.settledSince(mark);
  }

  /**
   * Holds the next build of a list: the database fetch runs, then waits for
   * `release` before the read goes on to store its page.
   */
  function holdNextBuild(fetcher: Fetcher): { built: Promise<void>; release: () => void } {
    const target = service as unknown as Record<Fetcher, (...args: unknown[]) => Promise<unknown>>;
    const real = target[fetcher];
    let markBuilt!: () => void;
    let release!: () => void;
    const built = new Promise<void>(resolve => {
      markBuilt = resolve;
    });
    const released = new Promise<void>(resolve => {
      release = resolve;
    });
    target[fetcher] = async (...args: unknown[]) => {
      Reflect.deleteProperty(target, fetcher); // only this build is held
      const page = await real.apply(service, args);
      markBuilt();
      await released;
      return page;
    };
    return { built, release };
  }

  describe.each(LISTS)('the $name list', list => {
    it('serves a repeat read from the cache, not the database', async () => {
      // Without this the race below could pass with no cache at all.
      const id = await put('Panier du matin');
      expect(await titlesOn(list.path)).toEqual(['Panier du matin']);

      // Written past the service: nothing invalidates the list.
      await offerModel.collection.updateOne(
        { _id: id } as never,
        {
          $set: { title: 'Panier du soir' },
        } as never,
      );

      expect(await titlesOn(list.path)).toEqual(['Panier du matin']);
    });

    it('shows an edit on the next read when a read built its page before the edit', async () => {
      const id = await put('Panier du matin');
      const held = holdNextBuild(list.fetcher);

      const slowRead = titlesOn(list.path);
      await held.built; // the slow read has its page, with the old title
      await rename(id, 'Panier du soir');
      held.release(); // ...and stores it after the edit's invalidation

      // Built before the edit, so it may show the old title itself.
      expect(await slowRead).toEqual(['Panier du matin']);
      expect(await titlesOn(list.path)).toEqual(['Panier du soir']);
    });

    it('does not bring back the page of the slow read once Redis lost the generation', async () => {
      // The slow read stores its old page under the generation it started on,
      // after the edit. A counter that restarted from nothing (0, or 1 after an
      // INCR) would be back on that generation and serve the page; a lost
      // generation is seeded from the clock, above every value it held.
      await loseGeneration(list.namespace);
      const id = await put('Panier du matin');
      const held = holdNextBuild(list.fetcher);
      const slowRead = titlesOn(list.path);
      await held.built;
      await rename(id, 'Panier du soir');
      held.release();
      expect(await slowRead).toEqual(['Panier du matin']);

      await loseGeneration(list.namespace);

      expect(await titlesOn(list.path)).toEqual(['Panier du soir']);
    });

    it('does not serve the page of the slow read when the edit found the generation lost', async () => {
      // Both edits find no generation. A bare INCR would start the counter at
      // 1 both times, so the slow read, which started on the first edit's 1,
      // would store its page on the generation the second edit moved to. An
      // edit seeds a lost generation from the clock first, as a read does.
      await loseGeneration(list.namespace);
      const id = await put('Panier du matin');
      await rename(id, 'Panier du midi');
      const held = holdNextBuild(list.fetcher);
      const slowRead = titlesOn(list.path);
      await held.built; // built on the first edit's generation
      await loseGeneration(list.namespace);
      await rename(id, 'Panier du soir');
      held.release();
      expect(await slowRead).toEqual(['Panier du midi']);

      expect(await titlesOn(list.path)).toEqual(['Panier du soir']);
    });
  });
});
