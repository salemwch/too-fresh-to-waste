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
 * for real, then waits until the test has made the edit. The edit answers
 * only once its invalidation reached Redis (review 2026-11-18: it used to be
 * fired without being awaited, so a read sent right after the answer could
 * still be served the old page), so the tests wait for nothing but the answer.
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

/** How long a slowed invalidation takes to reach Redis: far above an edit's own round-trip. */
const SLOW_REDIS_MS = 500;

describe('Discovery lists show an edit made while a read was building its page (real Redis, MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<never>;
  let module: TestingModule;
  let cache: CacheService;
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
  async function put(title: string, fields: Record<string, unknown> = {}): Promise<Types.ObjectId> {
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
      ...fields,
    } as never);
    return _id;
  }

  /** A bag on dynamic pricing at its day start, 8.000 of 20.000, nothing booked. */
  const DYNAMIC = {
    dynamicPricing: {
      startPrice: 8,
      deepestDiscount: 70,
      levels: [8, 7.5, 7, 6.5, 6],
      level: 0,
      checkpoint: 0,
    },
  };
  const AT_START = {
    level: 0,
    checkpoint: 0,
    price: 8,
    stock: { totalQuantity: 5, reservedQuantity: 0, soldQuantity: 0 },
  };
  const ONE_DOWN = { level: 1, checkpoint: 1, price: 7.5, originalPrice: 20 };

  /** Each card's price and "Price reduced" label as a consumer sees them on `path`. */
  async function pricesOn(path: string): Promise<Array<{ price: number; priceReduced: unknown }>> {
    caller = CONSUMER;
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      data: Array<{ pricing: { discountedPrice: number }; priceReduced?: unknown }>;
    };
    return body.data.map(card => ({
      price: card.pricing.discountedPrice,
      priceReduced: card.priceReduced,
    }));
  }

  /** The card titles a consumer is shown on `path`. */
  async function titlesOn(path: string): Promise<string[]> {
    caller = CONSUMER;
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { data: Array<{ title: string }> };
    return body.data.map(card => card.title);
  }

  /** The owner renames the offer; resolves on the edit's answer, and waits for nothing else. */
  async function rename(id: Types.ObjectId, title: string): Promise<void> {
    caller = OWNER;
    const res = await fetch(`${base}/offers/${id.toHexString()}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title }),
    });
    expect(res.status).toBe(200);
  }

  /**
   * Makes every list invalidation take `SLOW_REDIS_MS` before it reaches
   * Redis, as a loaded Redis would. `settled` waits for the ones started, so
   * none outlives the test; `restore` puts the real method back.
   */
  function slowInvalidations(): { settled: () => Promise<void>; restore: () => void } {
    const started: Array<Promise<void>> = [];
    const real = cache.invalidateNamespace.bind(cache);
    const spy = jest.spyOn(cache, 'invalidateNamespace').mockImplementation(async namespace => {
      const run = (async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_REDIS_MS));
        await real(namespace);
      })();
      started.push(run);
      await run;
    });
    return {
      settled: async () => {
        await Promise.allSettled(started);
      },
      restore: () => spy.mockRestore(),
    };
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

  it('an edit answers, and the lists show it, while Redis cannot be reached', async () => {
    // CacheService logs a Redis failure and never rejects, so the awaited
    // invalidation cannot turn a committed edit into an error.
    const unreachable = new CacheService({
      getClient: jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
    } as unknown as RedisService);
    const warn = jest
      .spyOn((unreachable as unknown as { logger: { warn: () => void } }).logger, 'warn')
      .mockImplementation(() => undefined);
    const target = service as unknown as { cacheService: CacheService };
    target.cacheService = unreachable;
    try {
      const id = await put('Panier du matin');
      await rename(id, 'Panier du soir');

      for (const list of LISTS) {
        expect(await titlesOn(list.path)).toEqual(['Panier du soir']);
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('GENERATION bump failed'));
    } finally {
      target.cacheService = cache;
    }
  });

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

    it('shows an edit to a read sent right after its answer, however slow Redis is to take the invalidation', async () => {
      const id = await put('Panier du matin');
      expect(await titlesOn(list.path)).toEqual(['Panier du matin']); // cached
      const slow = slowInvalidations();
      try {
        await rename(id, 'Panier du soir');

        // No wait: an edit that answered before its invalidation reached
        // Redis left the cached page on the current generation.
        expect(await titlesOn(list.path)).toEqual(['Panier du soir']);
      } finally {
        await slow.settled();
        slow.restore();
      }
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

  /**
   * A dynamic pricing step (`OffersService.writeDynamicPricingStep`) clears
   * exactly the two cached lists, and only when the price moved: they are the
   * only cached reads that copy an offer's price (the shop detail and place
   * caches hold no offer).
   */
  describe('a dynamic pricing step', () => {
    it('clears the featured and urgent lists, once each, and nothing else', async () => {
      const id = await put('Panier du soir', DYNAMIC);
      const invalidate = jest.spyOn(cache, 'invalidateNamespace');
      try {
        await expect(service.writeDynamicPricingStep(id, AT_START, ONE_DOWN)).resolves.toBe(true);

        expect(invalidate.mock.calls.map(([namespace]) => namespace).sort()).toEqual(
          LISTS.map(list => list.namespace).sort(),
        );
      } finally {
        invalidate.mockRestore();
      }
    });

    const QUIET_STEPS: Array<{
      kind: string;
      from: typeof AT_START;
      to: typeof ONE_DOWN;
      written: boolean;
      offer?: Record<string, unknown>;
    }> = [
      {
        kind: 'a level held at the price before it',
        from: AT_START,
        to: { level: 1, checkpoint: 1, price: 8, originalPrice: 20 },
        written: true,
      },
      {
        kind: 'a fifth recorded on pace',
        from: AT_START,
        to: { level: 0, checkpoint: 1, price: 8, originalPrice: 20 },
        written: true,
      },
      {
        kind: 'a step judged on a price changed since',
        from: { ...AT_START, price: 9 },
        to: ONE_DOWN,
        written: false,
      },
      {
        kind: 'a step judged on stock changed since',
        from: { ...AT_START, stock: { ...AT_START.stock, reservedQuantity: 1 } },
        to: ONE_DOWN,
        written: false,
      },
      {
        kind: 'a step on a bag the shop priced by hand',
        from: AT_START,
        to: ONE_DOWN,
        written: false,
        offer: { dynamicPricing: { ...DYNAMIC.dynamicPricing, stoppedAt: new Date() } },
      },
      ...[OfferStatus.SOLD_OUT, OfferStatus.PAUSED, OfferStatus.EXPIRED].map(status => ({
        kind: `a step on a bag ${status}`,
        from: AT_START,
        to: ONE_DOWN,
        written: false,
        offer: { status },
      })),
    ];

    it.each(QUIET_STEPS)('$kind clears nothing', async ({ from, to, written, offer }) => {
      const id = await put('Panier du soir', { ...DYNAMIC, ...offer });
      const invalidate = jest.spyOn(cache, 'invalidateNamespace');
      try {
        await expect(service.writeDynamicPricingStep(id, from, to)).resolves.toBe(written);

        expect(invalidate).not.toHaveBeenCalled();
        if (!written) {
          const stored = await offerModel.collection.findOne({ _id: id } as never);
          expect(stored).toMatchObject({
            pricing: { discountedPrice: 8 },
            dynamicPricing: { level: 0, checkpoint: 0 },
          });
        }
      } finally {
        invalidate.mockRestore();
      }
    });

    describe.each(LISTS)('on the $name list', list => {
      it('a cached page shows the lower price and the label on the next read', async () => {
        const id = await put('Panier du soir', DYNAMIC);
        expect(await pricesOn(list.path)).toEqual([{ price: 8, priceReduced: false }]); // cached

        await service.writeDynamicPricingStep(id, AT_START, ONE_DOWN);

        expect(await pricesOn(list.path)).toEqual([{ price: 7.5, priceReduced: true }]);
      });

      it('a page built before the step and stored after it is not served afterwards', async () => {
        const id = await put('Panier du soir', DYNAMIC);
        const held = holdNextBuild(list.fetcher);

        const slowRead = pricesOn(list.path);
        await held.built; // the slow read has its page, at the start price
        await service.writeDynamicPricingStep(id, AT_START, ONE_DOWN);
        held.release(); // ...and stores it after the step's invalidation

        expect(await slowRead).toEqual([{ price: 8, priceReduced: false }]);
        expect(await pricesOn(list.path)).toEqual([{ price: 7.5, priceReduced: true }]);
      });

      it('a step whose invalidation is slow to reach Redis still shows on a read sent after it', async () => {
        const id = await put('Panier du soir', DYNAMIC);
        expect(await pricesOn(list.path)).toEqual([{ price: 8, priceReduced: false }]); // cached
        const slow = slowInvalidations();
        try {
          await service.writeDynamicPricingStep(id, AT_START, ONE_DOWN);

          expect(await pricesOn(list.path)).toEqual([{ price: 7.5, priceReduced: true }]);
        } finally {
          await slow.settled();
          slow.restore();
        }
      });
    });

    it('writes the step, and the lists show it, while Redis cannot be reached', async () => {
      const unreachable = new CacheService({
        getClient: jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
      } as unknown as RedisService);
      jest
        .spyOn((unreachable as unknown as { logger: { warn: () => void } }).logger, 'warn')
        .mockImplementation(() => undefined);
      const target = service as unknown as { cacheService: CacheService };
      target.cacheService = unreachable;
      try {
        const id = await put('Panier du soir', DYNAMIC);

        await expect(service.writeDynamicPricingStep(id, AT_START, ONE_DOWN)).resolves.toBe(true);

        for (const list of LISTS) {
          expect(await pricesOn(list.path)).toEqual([{ price: 7.5, priceReduced: true }]);
        }
      } finally {
        target.cacheService = cache;
      }
    });
  });
});
