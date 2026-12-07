/**
 * `GET /offers/my-offers` searches, filters and sorts every offer of the
 * caller's shops on the server, over real HTTP against a real MongoDB.
 *
 * The merchant dashboard used to load one page of 10 offers and filter that
 * page in the browser, so an offer on page 2 was never found by its name.
 * The route now takes `search`, `type`, `sortBy` and `sortOrder`, validated
 * strictly, and narrows only inside the shops the caller works on.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import mongoose, { Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { GlobalSanitizationMiddleware } from '../../common/middleware/global-sanitization.middleware';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
} from '../../establishments/schemas/establishment.schema';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** Shop A's filler offers: with the target and the ties, page 1 of 10 is full. */
const FILLERS = 14;

describe('GET /offers/my-offers searches every offer of the shop (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let caller: Caller;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const manager = new Types.ObjectId();
  /** The owner's two shops, and another merchant's. */
  const shopA = new Types.ObjectId();
  const shopC = new Types.ObjectId();
  const shopB = new Types.ObjectId();

  const ids = {
    /** Shop A's oldest offer: page 2 when the list is newest first. */
    croissantA: new Types.ObjectId(),
    croissantB: new Types.ObjectId(),
    croissantC: new Types.ObjectId(),
    deletedCroissant: new Types.ObjectId(),
    expiredBrik: new Types.ObjectId(),
    activeBrik: new Types.ObjectId(),
    mealBrik: new Types.ObjectId(),
    cheapPizza: new Types.ObjectId(),
    dearPizza: new Types.ObjectId(),
    regexTitle: new Types.ObjectId(),
    ties: [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()],
  };
  /** The Surprise Bag listing the active brik was put on sale from. */
  const listing = new Types.ObjectId();
  const hex = (...list: Types.ObjectId[]) => list.map(i => i.toHexString()).sort();

  const as = (
    role: UserRole,
    userId: Types.ObjectId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const OWNER = as(UserRole.MERCHANT, owner);
  const OTHER = as(UserRole.MERCHANT, otherMerchant);
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, shopA);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `my_offers_search_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const offerModel = connection.model('Offer', OfferSchema);
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const service = Object.create(OffersService.prototype) as OffersService;
    Object.assign(service, {
      offerModel,
      connection,
      establishmentsService,
      cacheService: {
        getOrSetInNamespace: async (
          _namespace: string,
          _key: string,
          load: () => Promise<unknown>,
        ) => {
          const value = await load();
          return value;
        },
      },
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
    // As in AppModule: the query reaches the route through the sanitizer.
    const sanitizer = new GlobalSanitizationMiddleware(new SanitizationUtil());
    app.use((req: Request, res: Response, next: NextFunction) => sanitizer.use(req, res, next));
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();

    const address = {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    };
    const shop = (_id: Types.ObjectId, ownerId: Types.ObjectId, name: string) => ({
      _id,
      ownerId,
      name,
      type: 'bakery',
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      address,
    });
    await establishmentModel.collection.insertMany([
      shop(shopA, owner, 'Shop A'),
      shop(shopC, owner, 'Shop C'),
      shop(shopB, otherMerchant, 'Shop B'),
    ] as never[]);

    const now = Date.now();
    /** `age` minutes old: a larger age is older, so later in a newest-first list. */
    const offer = (_id: Types.ObjectId, title: string, age: number, extra: Json = {}) => ({
      _id,
      title,
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: shopA,
      type: 'surprise_bag',
      status: OfferStatus.EXPIRED,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/offer.jpg'],
      pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(now - 3 * HOUR_MS),
      availableUntil: new Date(now - HOUR_MS),
      createdAt: new Date(now - age * MINUTE_MS),
      ...extra,
    });
    const tieTime = new Date(now - 500 * MINUTE_MS);
    await offerModel.collection.insertMany([
      ...Array.from({ length: FILLERS }, (_, i) =>
        offer(new Types.ObjectId(), `Panier du jour ${i + 1}`, i + 1),
      ),
      offer(ids.croissantA, 'Croissant beurre', 1000),
      offer(ids.croissantB, 'Croissant beurre', 1, {
        merchantId: otherMerchant,
        establishmentId: shopB,
      }),
      offer(ids.croissantC, 'Croissant amande', 2, { establishmentId: shopC }),
      offer(ids.deletedCroissant, 'Croissant ancien', 3, { isDeleted: true }),
      offer(ids.expiredBrik, 'Brik thon', 20),
      offer(ids.activeBrik, 'Brik oeuf', 21, {
        status: OfferStatus.ACTIVE,
        availableUntil: new Date(now + 3 * HOUR_MS),
        listingId: listing,
      }),
      offer(ids.mealBrik, 'Brik menu', 22, { type: 'meal_deal' }),
      // Newer, cheaper, smaller discount, later end than the royale: every
      // sort field orders the two the opposite way to at least one other.
      offer(ids.cheapPizza, 'Pizza margherita', 30, {
        pricing: { originalPrice: 10, discountedPrice: 4, discountPercentage: 60, currency: 'TND' },
        availableUntil: new Date(now - HOUR_MS),
      }),
      offer(ids.dearPizza, 'Pizza royale', 31, {
        pricing: {
          originalPrice: 30,
          discountedPrice: 12,
          discountPercentage: 70,
          currency: 'TND',
        },
        availableUntil: new Date(now - 2 * HOUR_MS),
      }),
      offer(ids.regexTitle, 'Promo a+(b) .*', 40),
      ...ids.ties.map(id => offer(id, 'Sac égalité', 0, { createdAt: tieTime })),
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function list(
    query: string,
    who: Caller,
  ): Promise<{ ids: string[]; ordered: string[]; total: unknown }> {
    caller = who;
    const path = `/offers/my-offers?${query}`;
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    await assertFetchContract('GET', path, res);
    const json = (await res.json()) as Json;
    const rows = json['data'] as Json[];
    const ordered = rows.map(r => String(r['id']));
    return { ids: [...ordered].sort(), ordered, total: (json['meta'] as Json)['total'] };
  }

  async function status(query: string, who: Caller = OWNER): Promise<number> {
    caller = who;
    const res = await fetch(`${base}/offers/my-offers?${query}`);
    return res.status;
  }

  describe('finds an offer beyond the first page', () => {
    it('without a search, the oldest offer of shop A is not on page 1', async () => {
      const { ids: got } = await list(`limit=10&establishmentId=${shopA.toHexString()}`, OWNER);
      expect(got).not.toContain(ids.croissantA.toHexString());
    });

    it('searching its name from page 1 finds it, and only it, in shop A', async () => {
      const { ids: got, total } = await list(
        `page=1&limit=10&search=croissant&establishmentId=${shopA.toHexString()}`,
        OWNER,
      );
      expect(got).toEqual(hex(ids.croissantA));
      expect(total).toBe(1);
    });

    it('a deleted offer is never found', async () => {
      const { ids: got } = await list('limit=50&search=ancien', OWNER);
      expect(got).toEqual([]);
    });
  });

  describe('searches only inside the shops the caller works on', () => {
    it("the owner of two shops finds both shops' matches, never another merchant's", async () => {
      const { ids: got } = await list('limit=50&search=croissant', OWNER);
      expect(got).toEqual(hex(ids.croissantA, ids.croissantC));
    });

    it('naming one of their shops narrows the search to it', async () => {
      const { ids: got } = await list(
        `limit=50&search=croissant&establishmentId=${shopC.toHexString()}`,
        OWNER,
      );
      expect(got).toEqual(hex(ids.croissantC));
    });

    it('another merchant finds only their own match', async () => {
      const { ids: got } = await list('limit=50&search=croissant', OTHER);
      expect(got).toEqual(hex(ids.croissantB));
    });

    it("naming another merchant's shop finds nothing", async () => {
      const { ids: got, total } = await list(
        `limit=50&search=croissant&establishmentId=${shopA.toHexString()}`,
        OTHER,
      );
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });

    it('a location manager finds only the assigned shop', async () => {
      const { ids: got } = await list('limit=50&search=croissant', MANAGER);
      expect(got).toEqual(hex(ids.croissantA));
    });

    it('a location manager naming their own shop finds it', async () => {
      const { ids: got } = await list(
        `limit=50&search=croissant&establishmentId=${shopA.toHexString()}`,
        MANAGER,
      );
      expect(got).toEqual(hex(ids.croissantA));
    });

    // Owner decision 2026-11-08: naming a shop that is not theirs gives an
    // empty list, as it does an owner, rather than their own shop's offers.
    it.each([
      ['a shop of the same owner', shopC],
      ["another merchant's shop", shopB],
    ])('a location manager naming %s finds nothing', async (_name, shop) => {
      const { ids: got, total } = await list(
        `limit=50&search=croissant&establishmentId=${shop.toHexString()}`,
        MANAGER,
      );
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });
  });

  describe('combines the search with the other filters', () => {
    it('status', async () => {
      const { ids: got } = await list('limit=50&search=brik&status=active', OWNER);
      expect(got).toEqual(hex(ids.activeBrik));
    });

    it('type', async () => {
      const { ids: got } = await list('limit=50&search=brik&type=meal_deal', OWNER);
      expect(got).toEqual(hex(ids.mealBrik));
    });

    // Every sort the route accepts, and the defaults: no field is newest
    // first, no order is descending, an order alone sorts by creation time.
    it.each([
      ['', [ids.cheapPizza, ids.dearPizza]],
      ['sortBy=pricing.discountedPrice&sortOrder=asc', [ids.cheapPizza, ids.dearPizza]],
      ['sortBy=pricing.discountedPrice&sortOrder=desc', [ids.dearPizza, ids.cheapPizza]],
      ['sortBy=pricing.discountedPrice', [ids.dearPizza, ids.cheapPizza]],
      ['sortBy=pricing.discountPercentage&sortOrder=asc', [ids.cheapPizza, ids.dearPizza]],
      ['sortBy=pricing.discountPercentage&sortOrder=desc', [ids.dearPizza, ids.cheapPizza]],
      ['sortBy=availableUntil&sortOrder=asc', [ids.dearPizza, ids.cheapPizza]],
      ['sortBy=availableUntil&sortOrder=desc', [ids.cheapPizza, ids.dearPizza]],
      ['sortBy=createdAt&sortOrder=asc', [ids.dearPizza, ids.cheapPizza]],
      ['sortBy=createdAt&sortOrder=desc', [ids.cheapPizza, ids.dearPizza]],
      ['sortOrder=asc', [ids.dearPizza, ids.cheapPizza]],
      ['sortOrder=desc', [ids.cheapPizza, ids.dearPizza]],
    ] as const)('sort "%s"', async (sort, expected) => {
      const { ordered } = await list(`limit=50&search=pizza&${sort}`, OWNER);
      expect(ordered).toEqual(expected.map(i => i.toHexString()));
    });

    // Ties fall back to `_id` in the same direction as the sort. The default
    // order of equal keys would not change with the direction, so the
    // ascending case is the one a missing or one-way tie-break gets wrong.
    it.each([
      ['sortBy=createdAt&sortOrder=asc', 'asc'],
      ['sortBy=createdAt&sortOrder=desc', 'desc'],
      ['sortOrder=asc', 'asc'],
      ['', 'desc'],
    ] as const)('equal keys under "%s" come in %s id order', async (sort, direction) => {
      const { ordered } = await list(`limit=50&search=egalite&${sort}`, OWNER);
      const byId = hex(...ids.ties);
      expect(ordered).toEqual(direction === 'asc' ? byId : [...byId].reverse());
    });
  });

  // The shared words search drops punctuation as every search box does, and
  // escapes what is left: an unbalanced `(` or `[`, or a lone `\`, would make
  // MongoDB reject a raw pattern (a 500).
  it.each(['(', '[', '\\', 'a+(b', 'promo (', '{1000000}'])(
    'regex characters are never run as a pattern: %s',
    async term => {
      expect(await status(`limit=50&search=${encodeURIComponent(term)}`)).toBe(200);
    },
  );

  it('a word next to regex characters still finds its offer', async () => {
    const { ids: got } = await list(`limit=50&search=${encodeURIComponent('promo (')}`, OWNER);
    expect(got).toEqual(hex(ids.regexTitle));
  });

  // Through GlobalSanitizationMiddleware, as in AppModule. On Express 5 its
  // query rewrite never reaches the route (`req.query` re-parses the URL on
  // each read), so search text arrives as typed and the words search treats
  // brackets as punctuation. Were the middleware made to strip tags from the
  // query, "<croissant>" would become "", and an empty search lists every
  // offer: these fail first.
  describe('a search typed with angle brackets keeps its words', () => {
    it('<croissant> finds the croissants, and only them', async () => {
      const { ids: got } = await list(
        `limit=50&search=${encodeURIComponent('<croissant>')}`,
        OWNER,
      );
      expect(got).toEqual(hex(ids.croissantA, ids.croissantC));
    });

    it('a bracketed word that matches nothing finds nothing, not everything', async () => {
      const { ids: got, total } = await list(
        `limit=50&search=${encodeURIComponent('<introuvable>')}`,
        OWNER,
      );
      expect(got).toEqual([]);
      expect(total).toBe(0);
    });
  });

  // The behaviour merchants see. On its own it does not prove the `_id`
  // tie-break: on an unchanged collection MongoDB returns ties in a fixed
  // order, so this passes without it (checked 2026-11-07). "equal keys under
  // ..." above is the test that fails without it.
  it('pages through offers created at the same instant, each exactly once', async () => {
    const seen: string[] = [];
    for (let page = 1; page <= ids.ties.length; page += 1) {
      const { ordered } = await list(`page=${page}&limit=1&search=egalite`, OWNER);
      seen.push(...ordered);
    }
    expect([...seen].sort()).toEqual(hex(...ids.ties));
  });

  describe('refuses a parameter it does not know or a value out of range (400)', () => {
    it.each([
      ['a search over 100 characters', `search=${'a'.repeat(101)}`],
      ['an unknown status', 'status=gone'],
      ['an operator smuggled as the status', 'status[$ne]=draft'],
      ['an unknown sort field', 'sortBy=title'],
      ['an unknown sort order', 'sortBy=createdAt&sortOrder=sideways'],
      ['an unknown type', 'type=box'],
      ['an unknown parameter', 'merchantId=abc'],
      ['page 0', 'page=0'],
      ['a negative page', 'page=-1'],
      ['an empty page', 'page='],
      ['a page that is not a number', 'page=abc'],
      ['a fractional page', 'page=1.5'],
      ['limit 0', 'limit=0'],
      ['a negative limit', 'limit=-5'],
    ])('%s', async (_name, query) => {
      expect(await status(query)).toBe(400);
    });

    it('the bounds themselves are allowed: page 1, limit 1 and limit 100', async () => {
      expect(await status('page=1&limit=1')).toBe(200);
      expect(await status('limit=100')).toBe(200);
    });

    // @LimitQuery: a page size over the cap is answered with the cap, and
    // `meta` says so, so the client pages on the size it really got.
    it('a limit over 100 is answered with 100, and meta says 100', async () => {
      caller = OWNER;
      const res = await fetch(`${base}/offers/my-offers?limit=101`);
      expect(res.status).toBe(200);
      expect(((await res.json()) as Json)['meta']).toMatchObject({ limit: 100 });
    });

    it('a malformed shop id is still INVALID_ID', async () => {
      caller = OWNER;
      const res = await fetch(`${base}/offers/my-offers?establishmentId=nope`);
      const json = (await res.json()) as Json;
      expect(res.status).toBe(400);
      expect(JSON.stringify(json)).toContain('INVALID_ID');
    });
  });

  it('names the Surprise Bag listing an offer came from, and nothing for one made by hand', async () => {
    caller = OWNER;
    const path = '/offers/my-offers?limit=50&search=brik';
    const res = await fetch(`${base}${path}`);
    expect(res.status).toBe(200);
    await assertFetchContract('GET', path, res);
    const rows = ((await res.json()) as Json)['data'] as Json[];
    const card = (id: Types.ObjectId) => rows.find(r => r['id'] === id.toHexString());

    // The web marks it "Daily bag" from this, and the id is the listing's, as a string.
    expect(card(ids.activeBrik)?.['listingId']).toBe(listing.toHexString());
    expect(card(ids.expiredBrik)).toBeDefined();
    expect(card(ids.expiredBrik)).not.toHaveProperty('listingId');
  });
});
