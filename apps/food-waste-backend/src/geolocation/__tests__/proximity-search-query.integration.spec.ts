/**
 * The proximity search routes' query strings, over real HTTP against a real
 * MongoDB, with the app's Express settings (the `simple` query parser), its
 * validation pipe, filter and envelope.
 *
 * What was wrong (query-parameter-sanitization, step 3):
 * - `onlyActive` widened the search to every shop not REJECTED: anyone could
 *   list PENDING, SUSPENDED and INACTIVE shops by sending `onlyActive=false`
 *   (in the query, or `options.onlyActive` in the body of `POST all`).
 * - `establishmentTypes` / `offerCategories` were typed `string[]`, so one
 *   value arrived as a bare string and became `{ $in: "bakery" }`: a 500.
 * - `radius` and `limit` reached `$geoNear` / `$limit` as NaN, 0, negative,
 *   fractional or unbounded values.
 *
 * Real: ProximitySearchController, ProximitySearchService, MongoDB with the
 * schema's 2dsphere index. Stand-in: the JWT guard (lets every call through).
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/geolocation/__tests__/proximity-search-query
 */
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { EN } from '../../common/errors/catalog/en';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { applyExpressSettings } from '../../common/utils/express-settings.util';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { Offer, OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { ProximitySearchController } from '../controllers/proximity-search.controller';
import { ProximitySearchService } from '../services/proximity-search.service';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

/** Sousse centre; every shop below is within a few hundred metres of it. */
const SOUSSE = { latitude: 35.8256, longitude: 10.6084 };
const CENTER_QUERY = `latitude=${SOUSSE.latitude}&longitude=${SOUSSE.longitude}`;
const SEARCH_BODY = { center: SOUSSE, radius: 5_000, limit: 20 };

const ACTIVE_BAKERY = 'Active Bakery';
const ACTIVE_CAFE = 'Active Cafe';
const VISIBLE = [ACTIVE_BAKERY, ACTIVE_CAFE].sort();

interface ShopSeed {
  name: string;
  type: EstablishmentType;
  status: EstablishmentStatus;
  /** Metres north of the centre, so results come back in a known order. */
  north: number;
  offer: { title: string; category: string };
}

const SHOPS: readonly ShopSeed[] = [
  {
    name: ACTIVE_BAKERY,
    type: EstablishmentType.BAKERY,
    status: EstablishmentStatus.ACTIVE,
    north: 100,
    offer: { title: 'Pizza bag', category: 'pizza' },
  },
  {
    name: ACTIVE_CAFE,
    type: EstablishmentType.CAFE,
    status: EstablishmentStatus.ACTIVE,
    north: 400,
    offer: { title: 'Dessert bag', category: 'dessert' },
  },
  {
    name: 'Pending Bakery',
    type: EstablishmentType.BAKERY,
    status: EstablishmentStatus.PENDING,
    north: 200,
    offer: { title: 'Pending pizza', category: 'pizza' },
  },
  {
    name: 'Suspended Bakery',
    type: EstablishmentType.BAKERY,
    status: EstablishmentStatus.SUSPENDED,
    north: 250,
    offer: { title: 'Suspended pizza', category: 'pizza' },
  },
  {
    name: 'Inactive Bakery',
    type: EstablishmentType.BAKERY,
    status: EstablishmentStatus.INACTIVE,
    north: 300,
    offer: { title: 'Inactive pizza', category: 'pizza' },
  },
];

/** ~111 km per degree of latitude. */
const latitudeNorth = (metres: number): number => SOUSSE.latitude + metres / 111_000;

describe('proximity search query parameters (HTTP, real MongoDB)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;
  let offerId: Types.ObjectId;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `proximity_search_query_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    const establishments = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const offers = connection.model(Offer.name, OfferSchema) as unknown as Model<OfferDocument>;
    // $geoNear refuses to run without the 2dsphere index the schema declares.
    await establishments.syncIndexes();

    const seeded = SHOPS.map(shop => ({
      shop,
      shopId: new Types.ObjectId(),
      offerId: new Types.ObjectId(),
    }));
    offerId = seeded[0]?.offerId ?? new Types.ObjectId();
    await establishments.collection.insertMany(
      seeded.map(({ shop, shopId }, i) => ({
        _id: shopId,
        name: shop.name,
        description: 'Fresh food',
        ownerId: new Types.ObjectId(),
        type: shop.type,
        status: shop.status,
        isActive: true,
        address: {
          street: `${i + 1} Avenue Habib Bourguiba`,
          city: 'Sousse',
          postalCode: '4000',
          country: 'TN',
          coordinates: {
            type: 'Point',
            coordinates: [SOUSSE.longitude, latitudeNorth(shop.north)],
          },
        },
      })),
    );
    await offers.collection.insertMany(
      seeded.map(({ shop, shopId, offerId: id }) => ({
        _id: id,
        title: shop.offer.title,
        establishmentId: shopId,
        status: 'active',
        isActive: true,
        categories: [shop.offer.category],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        totalQuantity: 5,
        reservedQuantity: 0,
        soldQuantity: 0,
        availableFrom: new Date(Date.now() - 3_600_000),
        availableUntil: new Date(Date.now() + 3 * 3_600_000),
      })),
    );

    const service = new ProximitySearchService(establishments, offers);
    const moduleRef = await Test.createTestingModule({
      controllers: [ProximitySearchController],
      providers: [{ provide: ProximitySearchService, useValue: service }],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue({ canActivate: () => true })
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    applyExpressSettings(app.getHttpAdapter().getInstance());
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

  async function call(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<{ status: number; json: Json }> {
    const res = await fetch(base + path, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, json: (await res.json()) as Json };
  }

  /** The `item.name` (shops) or `item.title` (offers) of each result, sorted. */
  function names(json: Json, field: 'name' | 'title' = 'name'): string[] {
    const data = json['data'] as Array<{ item: Json }>;
    return data.map(result => String(result.item[field])).sort();
  }

  function fieldErrors(json: Json): Array<{ field: string; code: string }> {
    return (json['errors'] as Array<{ field: string; code: string }>).map(e => ({
      field: e.field,
      code: e.code,
    }));
  }

  describe('fix 1: a search only ever shows ACTIVE shops', () => {
    const ONLY_ACTIVE = ['', '?onlyActive=false', '?onlyActive=0', '?onlyActive=true'];

    it.each(ONLY_ACTIVE)('POST /proximity-search/establishments%s', async query => {
      const { status, json } = await call(
        'POST',
        `/proximity-search/establishments${query}`,
        SEARCH_BODY,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(VISIBLE);
    });

    it.each(ONLY_ACTIVE)('POST /proximity-search/map-establishments%s', async query => {
      const { status, json } = await call(
        'POST',
        `/proximity-search/map-establishments${query}`,
        SEARCH_BODY,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(VISIBLE);
    });

    it.each(ONLY_ACTIVE)('POST /proximity-search/offers%s', async query => {
      const { status, json } = await call('POST', `/proximity-search/offers${query}`, SEARCH_BODY);

      expect(status).toBe(200);
      expect(names(json, 'title')).toEqual(['Dessert bag', 'Pizza bag']);
    });

    it.each(ONLY_ACTIVE.map(q => q.replace('?', '&')))(
      'GET /proximity-search/quick-search?…%s',
      async query => {
        const { status, json } = await call(
          'GET',
          `/proximity-search/quick-search?${CENTER_QUERY}&radius=5000${query}`,
        );

        expect(status).toBe(200);
        expect(names(json)).toEqual(VISIBLE);
      },
    );

    it('POST /proximity-search/all lists only ACTIVE shops and their offers', async () => {
      const { status, json } = await call('POST', '/proximity-search/all', {
        searchParams: SEARCH_BODY,
        options: {},
      });

      expect(status).toBe(200);
      const data = json['data'] as { establishments: Json[]; offers: Json[] };
      expect(names({ data: data.establishments })).toEqual(VISIBLE);
      expect(names({ data: data.offers }, 'title')).toEqual(['Dessert bag', 'Pizza bag']);
    });

    it.each([false, true])(
      'POST /proximity-search/all refuses options.onlyActive=%s (no longer an option)',
      async onlyActive => {
        const { status, json } = await call('POST', '/proximity-search/all', {
          searchParams: SEARCH_BODY,
          options: { onlyActive },
        });

        expect(status).toBe(400);
        expect(fieldErrors(json)).toEqual([
          { field: 'options.onlyActive', code: 'VALIDATION_NOT_ALLOWED' },
        ]);
      },
    );
  });

  describe('fix 2: type and category lists accept one value, a comma list or a repeated key', () => {
    it.each([
      ['one value', '?establishmentTypes=bakery', [ACTIVE_BAKERY]],
      ['a comma list', '?establishmentTypes=bakery,cafe', VISIBLE],
      ['a repeated key', '?establishmentTypes=bakery&establishmentTypes=cafe', VISIBLE],
      ['spaces around values', '?establishmentTypes=%20cafe%20', [ACTIVE_CAFE]],
      ['an unknown value beside a known one', '?establishmentTypes=unicorn,cafe', [ACTIVE_CAFE]],
      ['only unknown values: ignored, no filter', '?establishmentTypes=unicorn', VISIBLE],
      ['an operator-looking key: not the parameter', '?establishmentTypes[$ne]=x', VISIBLE],
    ])('POST establishments, %s', async (_label, query, expected) => {
      const { status, json } = await call(
        'POST',
        `/proximity-search/establishments${query}`,
        SEARCH_BODY,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(expected);
    });

    it.each([
      ['one value', '?establishmentTypes=cafe', [ACTIVE_CAFE]],
      ['a repeated key', '?establishmentTypes=cafe&establishmentTypes=bakery', VISIBLE],
    ])('POST map-establishments, %s', async (_label, query, expected) => {
      const { status, json } = await call(
        'POST',
        `/proximity-search/map-establishments${query}`,
        SEARCH_BODY,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(expected);
    });

    it.each([
      ['one value', '?offerCategories=pizza', ['Pizza bag']],
      ['a comma list', '?offerCategories=pizza,dessert', ['Dessert bag', 'Pizza bag']],
      [
        'a repeated key',
        '?offerCategories=dessert&offerCategories=pizza',
        ['Dessert bag', 'Pizza bag'],
      ],
      [
        'only unknown values: ignored, no filter',
        '?offerCategories=caviar',
        ['Dessert bag', 'Pizza bag'],
      ],
    ])('POST offers, %s', async (_label, query, expected) => {
      const { status, json } = await call('POST', `/proximity-search/offers${query}`, SEARCH_BODY);

      expect(status).toBe(200);
      expect(names(json, 'title')).toEqual(expected);
    });

    it.each([
      ['one value', '&categories=cafe', [ACTIVE_CAFE]],
      ['a comma list', '&categories=cafe,bakery', VISIBLE],
      ['a repeated key', '&categories=cafe&categories=bakery', VISIBLE],
      ['only unknown values: ignored, no filter', '&categories=unicorn', VISIBLE],
    ])('GET quick-search, %s', async (_label, query, expected) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=5000${query}`,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(expected);
    });
  });

  describe('fix 3: radius and limit are bounded numbers, or a 400', () => {
    const RADIUS_REFUSED: Array<[string, string]> = [
      ['abc', 'VALIDATION_NUMBER'],
      // Read as sent: a blank value is not a number (the global pipe used to
      // make it 0, which answered "at least 100").
      ['', 'VALIDATION_NUMBER'],
      ['NaN', 'VALIDATION_NUMBER'],
      ['Infinity', 'VALIDATION_NUMBER'],
      ['5000&radius=6000', 'VALIDATION_NUMBER'],
      ['0', 'VALIDATION_MIN'],
      ['-5000', 'VALIDATION_MIN'],
      ['99', 'VALIDATION_MIN'],
      ['50001', 'VALIDATION_MAX'],
    ];

    it.each(RADIUS_REFUSED)('quick-search refuses radius=%s (%s)', async (radius, code) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=${radius}`,
      );

      expect(status).toBe(400);
      expect(fieldErrors(json)).toEqual([{ field: 'radius', code }]);
    });

    it('quick-search requires a radius', async () => {
      const { status, json } = await call('GET', `/proximity-search/quick-search?${CENTER_QUERY}`);

      expect(status).toBe(400);
      expect(fieldErrors(json)).toEqual([{ field: 'radius', code: 'VALIDATION_REQUIRED' }]);
    });

    it.each([
      ['latitude=abc&longitude=10.6', 'latitude', 'VALIDATION_NUMBER'],
      ['latitude=90.5&longitude=10.6', 'latitude', 'VALIDATION_MAX'],
      ['latitude=-91&longitude=10.6', 'latitude', 'VALIDATION_MIN'],
      ['latitude=35.8&longitude=', 'longitude', 'VALIDATION_NUMBER'],
      ['latitude=35.8&longitude=180.1', 'longitude', 'VALIDATION_MAX'],
      ['latitude=35.8&longitude=-181', 'longitude', 'VALIDATION_MIN'],
      ['latitude=35.8', 'longitude', 'VALIDATION_REQUIRED'],
    ])('quick-search refuses %s: a translated field error on %s', async (center, field, code) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${center}&radius=5000`,
      );

      expect(status).toBe(400);
      expect(fieldErrors(json)).toEqual([{ field, code }]);
    });

    it.each([
      ['100', 200],
      ['50000', 200],
      ['1500.5', 200],
    ])('quick-search accepts radius=%s', async (radius, expected) => {
      const { status } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=${radius}`,
      );

      expect(status).toBe(expected);
    });

    it('quick-search radius bounds the search: 150 m reaches only the nearest shop', async () => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=150`,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual([ACTIVE_BAKERY]);
    });

    it.each([
      ['abc', 'VALIDATION_NUMBER'],
      ['0', 'VALIDATION_MIN'],
      ['-1', 'VALIDATION_MIN'],
      ['2.5', 'VALIDATION_INTEGER'],
      ['101', 'VALIDATION_MAX'],
      ['1&limit=2', 'VALIDATION_NUMBER'],
    ])('quick-search refuses limit=%s (%s)', async (limit, code) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=5000&limit=${limit}`,
      );

      expect(status).toBe(400);
      expect(fieldErrors(json)).toEqual([{ field: 'limit', code }]);
    });

    it.each([
      ['1', [ACTIVE_BAKERY]],
      ['100', VISIBLE],
    ])('quick-search limit=%s caps the results', async (limit, expected) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/quick-search?${CENTER_QUERY}&radius=5000&limit=${limit}`,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(expected);
    });

    it("says a bound in the caller's language", async () => {
      const res = await fetch(
        `${base}/proximity-search/quick-search?${CENTER_QUERY}&radius=50001`,
        { headers: { 'Accept-Language': 'en' } },
      );
      const json = (await res.json()) as Json;
      const [error] = json['errors'] as Array<{ message: string }>;

      expect(res.status).toBe(400);
      expect(error?.message).toBe(EN.VALIDATION_MAX.replace('{max}', '50000'));
    });

    it.each(RADIUS_REFUSED)(
      'nearby-establishments refuses radius=%s (%s)',
      async (radius, code) => {
        const { status, json } = await call(
          'GET',
          `/proximity-search/nearby-establishments/${offerId}?radius=${radius}`,
        );

        expect(status).toBe(400);
        expect(fieldErrors(json)).toEqual([{ field: 'radius', code }]);
      },
    );

    it.each([
      ['no radius (2 km default)', '', [ACTIVE_CAFE]],
      ['radius=150: nothing else that close', 'radius=150', []],
    ])('nearby-establishments with %s', async (_label, query, expected) => {
      const { status, json } = await call(
        'GET',
        `/proximity-search/nearby-establishments/${offerId}?${query}`,
      );

      expect(status).toBe(200);
      expect(names(json)).toEqual(expected);
    });
  });
});
