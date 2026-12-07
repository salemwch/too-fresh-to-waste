/**
 * Every route that sends an offer card says whether its price is reduced
 * (`priceReduced`, owner 2026-12-06), over real HTTP against a real MongoDB.
 * The card label is computed by `isPriceReduced` from `status`, `pricing`
 * and `dynamicPricing.startPrice` / `stoppedAt`; a list pipeline that drops
 * those fields in its `$project` (`PRICE_REDUCED_PROJECTION`) still compiles
 * and answers `false` for every offer, so only a request through each
 * pipeline proves the label can show.
 *
 * One shop holds one offer per case (`CASES`), each with the answer every
 * card must give, and a second copy of the on-sale cases starting tomorrow
 * for `/offers/pickup-tomorrow`. Each route is held to exactly the offers it
 * lists and the flag of each: a route that drops an offer, lists one it
 * should not, or answers the wrong flag fails. Every card's flag is a
 * boolean, never absent.
 *
 * Offers that are not on sale (sold out, expired, paused) are never listed by
 * the discovery routes (GET /offers without a status, /nearby, /recommended,
 * /featured, /urgent, /pickup-today, /pickup-tomorrow, /establishment/:id for
 * a customer, /expiring, and the proximity search and map, which filter on
 * ACTIVE and on stock). They come back through GET /offers?status= (sold out
 * and expired, the statuses a customer may ask for), GET /favorites and
 * GET /offers/my-offers, and answer `false` there.
 *
 * GET /offers/:id sends the stored offer, not a card, with the same flag
 * (the offer screen shows the label too). Routes that never send
 * `priceReduced`: the PATCH /offers/:id family sends the offer document it
 * wrote; `/offers/my-offers/shortcuts` sends shortcut rows.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/offers/__tests__/offer-card-price-reduced
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
} from '../../establishments/schemas/establishment.schema';
import { FavoritesController } from '../../favorites/favorites.controller';
import { FavoritesService } from '../../favorites/favorites.service';
import { FavoriteListSchema } from '../../favorites/schemas/favorite-list.schema';
import { FavoriteSchema } from '../../favorites/schemas/favorite.schema';
import { ProximitySearchController } from '../../geolocation/controllers/proximity-search.controller';
import { ProximitySearchService } from '../../geolocation/services/proximity-search.service';
import { OffersController } from '../offers.controller';
import { OffersService } from '../offers.service';
import { OfferSchema, OfferStatus } from '../schemas/offer.schema';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

const HOUR_MS = 60 * 60 * 1000;
const AT = { latitude: 36.8, longitude: 10.18 };
/** The price each dynamic offer's day started at (level 0). */
const START = 8;

interface Case {
  status: OfferStatus;
  price: number;
  /** Stored as given; `undefined` leaves the field out (a fixed-price offer). */
  dynamicPricing?: Json;
  /** What every card of this offer must say. */
  reduced: boolean;
}

/** A dynamic pricing block as the sweep stores it, stepped to `level`. */
const dynamic = (level: number, extra: Json = {}): Json => ({
  startPrice: START,
  deepestDiscount: 70,
  levels: [8, 6.95, 5.6, 4.2, 2.4],
  level,
  checkpoint: level,
  ...extra,
});

const CASES = {
  /** Lowered by the sweep below the day's start: the only "reduced" shape. */
  reduced: { status: OfferStatus.ACTIVE, price: 5.6, dynamicPricing: dynamic(2), reduced: true },
  /** One whole millime under the start is below it. */
  oneMillimeBelow: {
    status: OfferStatus.ACTIVE,
    price: 7.999,
    dynamicPricing: dynamic(1),
    reduced: true,
  },
  /** A stored `stoppedAt: null` is not a stop: only a date is. */
  stoppedNull: {
    status: OfferStatus.ACTIVE,
    price: 5.6,
    dynamicPricing: dynamic(2, { stoppedAt: null }),
    reduced: true,
  },
  /** Level 0: still at the price the day started at. */
  atStart: { status: OfferStatus.ACTIVE, price: START, dynamicPricing: dynamic(0), reduced: false },
  /** The shop set the price by hand: the sweep did not lower it. */
  stoppedByHand: {
    status: OfferStatus.ACTIVE,
    price: 5.6,
    dynamicPricing: dynamic(2, { stoppedAt: new Date() }),
    reduced: false,
  },
  /** A fixed-price offer, no `dynamicPricing` at all. */
  fixedPrice: { status: OfferStatus.ACTIVE, price: 5.6, reduced: false },
  /** Below the start by less than a millime: the same whole-millime price. */
  subMillime: {
    status: OfferStatus.ACTIVE,
    price: 7.9996,
    dynamicPricing: dynamic(1),
    reduced: false,
  },
  /** `dynamicPricing` with no `startPrice`: no day start to compare to. */
  malformed: {
    status: OfferStatus.ACTIVE,
    price: 5.6,
    dynamicPricing: { deepestDiscount: 70, level: 2, checkpoint: 2 },
    reduced: false,
  },
  /** Below the start but no longer on sale. */
  soldOut: {
    status: OfferStatus.SOLD_OUT,
    price: 5.6,
    dynamicPricing: dynamic(2),
    reduced: false,
  },
  expired: { status: OfferStatus.EXPIRED, price: 5.6, dynamicPricing: dynamic(2), reduced: false },
  paused: { status: OfferStatus.PAUSED, price: 5.6, dynamicPricing: dynamic(2), reduced: false },
} satisfies Record<string, Case>;
type CaseKey = keyof typeof CASES;
const CASE_KEYS = Object.keys(CASES) as CaseKey[];
const ON_SALE = CASE_KEYS.filter(k => CASES[k].status === OfferStatus.ACTIVE);

/** `today.<case>` sells now; `tomorrow.<case>` sells tomorrow (on-sale cases only). */
type Day = 'today' | 'tomorrow';
const OFFERS = new Map<string, { set: Day; key: CaseKey }>();
const offerId = new Map<string, Types.ObjectId>();
for (const [set, keys] of [
  ['today', CASE_KEYS],
  ['tomorrow', ON_SALE],
] as const) {
  for (const key of keys) {
    const id = new Types.ObjectId();
    OFFERS.set(id.toHexString(), { set, key });
    offerId.set(`${set}.${key}`, id);
  }
}

/** The flag each of `keys` in `set` must carry, keyed `<set>.<case>`. */
const expected = (set: Day, keys: readonly CaseKey[]): Record<string, boolean> =>
  Object.fromEntries(keys.map(k => [`${set}.${k}`, CASES[k].reduced]));

const TODAY_ON_SALE = expected('today', ON_SALE);
const TOMORROW_ON_SALE = expected('tomorrow', ON_SALE);
const BOTH_ON_SALE = { ...TODAY_ON_SALE, ...TOMORROW_ON_SALE };

/**
 * Each card's flag, keyed `<set>.<case>`. Fails on a card whose flag is not
 * a boolean (absent included), and on an offer the fixture does not know.
 */
function flagsOf(cards: Json[], idOf: (card: Json) => unknown): Record<string, unknown> {
  return Object.fromEntries(
    cards.map(card => {
      const id = String(idOf(card));
      const offer = OFFERS.get(id);
      if (offer === undefined) {
        throw new Error(`unknown offer ${id}`);
      }
      const label = `${offer.set}.${offer.key}`;
      expect({ [label]: typeof card['priceReduced'] }).toEqual({ [label]: 'boolean' });
      return [label, card['priceReduced']];
    }),
  );
}

describe('Offer cards say whether the price is reduced (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;

  const owner = new Types.ObjectId();
  const consumer = new Types.ObjectId();
  const admin = new Types.ObjectId();
  const shopId = new Types.ObjectId();

  /** The caller, picked per request by the `x-as` header (consumer by default). */
  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx
        .switchToHttp()
        .getRequest<{ user?: unknown; headers: Record<string, string | undefined> }>();
      const as = req.headers['x-as'];
      req.user =
        as === 'merchant'
          ? { userId: owner.toHexString(), role: UserRole.MERCHANT, email: 'm@test.tn' }
          : as === 'admin'
            ? { userId: admin.toHexString(), role: UserRole.ADMIN, email: 'a@test.tn' }
            : { userId: consumer.toHexString(), role: UserRole.CONSUMER, email: 'c@test.tn' };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_card_price_reduced_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const offerModel = connection.model('Offer', OfferSchema);
    const establishmentModel = connection.model(Establishment.name, EstablishmentSchema);
    const favoriteModel = connection.model('Favorite', FavoriteSchema);
    const favoriteListModel = connection.model('FavoriteList', FavoriteListSchema);
    // $geoNear refuses to run without the 2dsphere index the schema declares.
    await establishmentModel.syncIndexes();

    await connection.collection('users').insertOne({
      _id: owner,
      role: 'merchant',
      firstName: 'Amel',
      lastName: 'Owner',
    });
    await establishmentModel.collection.insertOne({
      _id: shopId,
      ownerId: owner,
      name: 'Boulangerie Prix',
      type: EstablishmentType.BAKERY,
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      address: {
        street: '1 Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [AT.longitude, AT.latitude] },
      },
    } as never);

    const now = Date.now();
    const tomorrowStart = TimezoneUtil.getStartOfDay(new Date(now + 24 * HOUR_MS)).getTime();
    const windows: Record<Day, { availableFrom: Date; availableUntil: Date }> = {
      today: {
        availableFrom: new Date(now - HOUR_MS),
        availableUntil: new Date(now + 4 * HOUR_MS),
      },
      tomorrow: {
        availableFrom: new Date(tomorrowStart + 10 * HOUR_MS),
        availableUntil: new Date(tomorrowStart + 14 * HOUR_MS),
      },
    };
    await offerModel.collection.insertMany(
      [...OFFERS].map(([hex, { set, key }]) => {
        const c: Case = CASES[key];
        return {
          _id: new Types.ObjectId(hex),
          title: `Panier ${set} ${key}`,
          description: 'Invendus du jour.',
          merchantId: owner,
          establishmentId: shopId,
          type: 'surprise_bag',
          status: c.status,
          isActive: true,
          isDeleted: false,
          // Every list's own filter, so each lists every offer it may.
          isFeaturedManual: true,
          categories: ['bakery'],
          pricing: {
            originalPrice: 20,
            discountedPrice: c.price,
            discountPercentage: 72,
            currency: 'TND',
          },
          ...(c.dynamicPricing === undefined ? {} : { dynamicPricing: c.dynamicPricing }),
          totalQuantity: 5,
          soldQuantity: c.status === OfferStatus.SOLD_OUT ? 5 : 0,
          reservedQuantity: 0,
          images: [],
          pickupTimeSlots: [
            { startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 },
          ],
          ...windows[set],
          createdAt: new Date(),
        };
      }) as never[],
    );
    await connection.collection('favorites').insertMany([
      // The category signal `recommended` ranks by.
      {
        userId: consumer,
        type: 'category',
        itemName: 'bakery',
        isActive: true,
        addedAt: new Date(),
      },
      ...CASE_KEYS.map(key => ({
        userId: consumer,
        type: 'offer',
        itemId: offerId.get(`today.${key}`),
        isActive: true,
        addedAt: new Date(),
      })),
    ]);

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const offersService = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offersService, {
      offerModel,
      connection,
      establishmentsService,
      // No cache: each request runs the query.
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
    const favoritesService = new FavoritesService(
      favoriteModel as never,
      favoriteListModel as never,
      offerModel as never,
      establishmentModel as never,
      { emit: jest.fn().mockResolvedValue(undefined) } as never,
    );
    const proximityService = new ProximitySearchService(
      establishmentModel as never,
      offerModel as never,
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [OffersController, FavoritesController, ProximitySearchController],
      providers: [
        { provide: OffersService, useValue: offersService },
        { provide: FavoritesService, useValue: favoritesService },
        { provide: ProximitySearchService, useValue: proximityService },
        { provide: SupabaseStorageService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(signedIn)
      .overrideGuard(UserThrottlerGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    base = await app.getUrl();
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  async function getData(path: string, contract: boolean, as?: string): Promise<unknown> {
    const res = await fetch(`${base}${path}`, as === undefined ? {} : { headers: { 'x-as': as } });
    if (contract) {
      await assertFetchContract('GET', path, res);
    }
    const json = (await res.json()) as Json;
    expect(res.status).toBe(200);
    return json['data'];
  }

  async function postData(path: string, body: Json, contract: boolean): Promise<unknown> {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (contract) {
      await assertFetchContract('POST', path, res);
    }
    const json = (await res.json()) as Json;
    expect(res.status).toBe(200);
    return json['data'];
  }

  const byId = (card: Json): unknown => card['id'];
  const NEAR = `latitude=${AT.latitude}&longitude=${AT.longitude}`;
  const BAKERY = `establishmentTypes=${EstablishmentType.BAKERY}`;

  it.each([
    // The three `findAll` pipelines: default, shop-type `$project`, `$geoNear` `$project`.
    ['GET /offers', '/offers?limit=50', TODAY_ON_SALE, true],
    ['GET /offers by shop type', `/offers?limit=50&${BAKERY}`, TODAY_ON_SALE, true],
    ['GET /offers near a point', `/offers?limit=50&${NEAR}`, TODAY_ON_SALE, true],
    [
      'GET /offers/establishment/:id (customer)',
      `/offers/establishment/${shopId.toHexString()}?limit=50`,
      TODAY_ON_SALE,
      true,
    ],
    ['GET /offers/nearby', `/offers/nearby?${NEAR}`, TODAY_ON_SALE, false],
    ['GET /offers/recommended', '/offers/recommended?limit=50', TODAY_ON_SALE, false],
    ['GET /offers/featured', '/offers/featured?limit=50', TODAY_ON_SALE, false],
    ['GET /offers/urgent', '/offers/urgent?hoursUntilExpiry=6&limit=50', TODAY_ON_SALE, true],
    [
      'GET /offers/urgent by shop type',
      `/offers/urgent?hoursUntilExpiry=6&limit=50&${BAKERY}`,
      TODAY_ON_SALE,
      true,
    ],
    ['GET /offers/pickup-today', '/offers/pickup-today?limit=50', TODAY_ON_SALE, false],
    ['GET /offers/pickup-tomorrow', '/offers/pickup-tomorrow?limit=50', TOMORROW_ON_SALE, false],
  ])(
    '%s: each card on sale says whether its price is reduced',
    async (_r, path, want, contract) => {
      const cards = (await getData(path, contract)) as Json[];

      expect(flagsOf(cards, byId)).toEqual(want);
    },
  );

  it.each([
    [OfferStatus.SOLD_OUT, '', 'soldOut'],
    [OfferStatus.SOLD_OUT, `&${BAKERY}`, 'soldOut'],
    [OfferStatus.SOLD_OUT, `&${NEAR}`, 'soldOut'],
    [OfferStatus.EXPIRED, '', 'expired'],
    [OfferStatus.EXPIRED, `&${BAKERY}`, 'expired'],
    [OfferStatus.EXPIRED, `&${NEAR}`, 'expired'],
  ] as const)(
    'GET /offers?status=%s%s: an offer no longer on sale is never reduced',
    async (status, filter, key) => {
      const path = `/offers?limit=50&status=${status}${filter}`;
      const cards = (await getData(path, true)) as Json[];

      expect(flagsOf(cards, byId)).toEqual(expected('today', [key]));
    },
  );

  it.each(
    CASE_KEYS.flatMap(key => (['consumer', 'merchant'] as const).map(as => [key, as] as const)),
  )(
    'GET /offers/:id (%s, as %s): the offer screen says whether its price is reduced',
    async (key, as) => {
      const id = offerId.get(`today.${key}`)?.toHexString();
      const offer = (await getData(`/offers/${String(id)}`, false, as)) as Json;

      expect(flagsOf([offer], byId)).toEqual(expected('today', [key]));
    },
  );

  it('GET /offers/expiring (admin): each card says whether its price is reduced', async () => {
    const page = (await getData('/offers/expiring?hours=6', true, 'admin')) as Json;

    expect(flagsOf(page['data'] as Json[], byId)).toEqual(TODAY_ON_SALE);
  });

  it('GET /offers/my-offers (merchant): every offer of the shop, on sale or not', async () => {
    const cards = (await getData('/offers/my-offers?limit=50', true, 'merchant')) as Json[];

    expect(flagsOf(cards, byId)).toEqual({ ...expected('today', CASE_KEYS), ...TOMORROW_ON_SALE });
  });

  it('GET /favorites: each favourite offer, on sale or not', async () => {
    const data = (await getData('/favorites?type=offer&limit=50', false)) as Json;
    const cards = (data['favorites'] as Json[]).map(f => f['itemId'] as Json);

    expect(flagsOf(cards, byId)).toEqual(expected('today', CASE_KEYS));
  });

  it('POST /proximity-search/offers: each hit says whether its price is reduced', async () => {
    const hits = (await postData(
      '/proximity-search/offers',
      { center: AT, radius: 5000, limit: 50 },
      true,
    )) as Json[];

    expect(
      flagsOf(
        hits.map(h => h['item'] as Json),
        item => item['_id'],
      ),
    ).toEqual(BOTH_ON_SALE);
  });

  it('POST /proximity-search/all: each offer hit says whether its price is reduced', async () => {
    // The route documents its offers as bare objects, so no contract check here.
    const data = (await postData(
      '/proximity-search/all',
      {
        searchParams: { center: AT, radius: 5000, limit: 50 },
        options: { includeEstablishments: false, includeOffers: true },
      },
      false,
    )) as Json;

    expect(
      flagsOf(
        (data['offers'] as Json[]).map(h => h['item'] as Json),
        item => item['_id'],
      ),
    ).toEqual(BOTH_ON_SALE);
  });

  it("POST /proximity-search/map-establishments: the shop's offers each say whether the price is reduced", async () => {
    // The route documents no response body yet, so no contract check here.
    const hits = (await postData(
      '/proximity-search/map-establishments',
      { center: AT, radius: 5000, limit: 50 },
      false,
    )) as Json[];

    expect(hits).toHaveLength(1);
    const shop = hits[0]?.['item'] as Json;
    expect(flagsOf(shop['offers'] as Json[], o => o['_id'])).toEqual(BOTH_ON_SALE);
  });
});
