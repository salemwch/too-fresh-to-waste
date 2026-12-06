/**
 * Every response that feeds an offer card carries the shop's own first photo
 * and its type, over real HTTP against a real MongoDB (DESIGN.md §13.18,
 * owner 2026-12-06): a card shows the offer's photo, else the shop's photo,
 * else a cover drawn from the shop's type and name (`offerVisual` in
 * `packages/shared`). The lists had the shop's `type` and first image in
 * their pipelines and dropped both on the way out, so a card with no offer
 * photo could only fall back to the owner's profile picture.
 *
 * What each route must answer, per shop:
 * - a shop whose first photo is a URL: that URL as the shop's `image`;
 * - a shop with no photos, an empty list, or an empty / blank first entry:
 *   no `image` at all (a later photo is not promoted, as `firstImageOf`);
 * - the shop's `type` either way;
 * - the offer's own first photo unchanged in the card's `image`, and the
 *   owner's picture still in `establishment.profileImage`, never as `image`.
 *
 * Routes: GET /offers (plain, shop-type filter and location paths),
 * /offers/nearby, /offers/recommended, /offers/pickup-today, /offers/:id,
 * GET /favorites, POST /proximity-search/offers and /map-establishments.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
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
const SHOP_PHOTO = 'https://img.test/shop.jpg';
const OFFER_PHOTO = 'https://img.test/offer.jpg';
const OWNER_PHOTO = 'https://img.test/owner.jpg';

/** One shop per way of having, or not having, a first photo. */
const SHOPS = {
  photo: {
    id: new Types.ObjectId(),
    name: 'Boulangerie Photo',
    type: EstablishmentType.BAKERY,
    images: [SHOP_PHOTO, 'https://img.test/shop-2.jpg'] as unknown,
  },
  noField: {
    id: new Types.ObjectId(),
    name: 'Cafe Sans Champ',
    type: EstablishmentType.CAFE,
    images: undefined as unknown,
  },
  emptyList: {
    id: new Types.ObjectId(),
    name: 'Epicerie Vide',
    type: EstablishmentType.GROCERY_STORE,
    images: [] as unknown,
  },
  emptyFirst: {
    id: new Types.ObjectId(),
    name: 'Patisserie Premier Vide',
    type: EstablishmentType.PASTRY_SHOP,
    images: ['', 'https://img.test/later.jpg'] as unknown,
  },
  blankFirst: {
    id: new Types.ObjectId(),
    name: 'Traiteur Blanc',
    type: EstablishmentType.TAKEAWAY,
    images: ['   ', 'https://img.test/later.jpg'] as unknown,
  },
};
type ShopKey = keyof typeof SHOPS;
const SHOP_KEYS = Object.keys(SHOPS) as ShopKey[];

/** The offer of each shop; only the photo shop's offer has a photo of its own. */
const OFFERS: Record<ShopKey, Types.ObjectId> = {
  photo: new Types.ObjectId(),
  noField: new Types.ObjectId(),
  emptyList: new Types.ObjectId(),
  emptyFirst: new Types.ObjectId(),
  blankFirst: new Types.ObjectId(),
};

/** What a card must say about its shop, by shop. */
const EXPECTED: Record<ShopKey, Json> = {
  photo: { image: SHOP_PHOTO, type: EstablishmentType.BAKERY },
  noField: { type: EstablishmentType.CAFE },
  emptyList: { type: EstablishmentType.GROCERY_STORE },
  emptyFirst: { type: EstablishmentType.PASTRY_SHOP },
  blankFirst: { type: EstablishmentType.TAKEAWAY },
};

const shopOfOffer = (offerId: unknown): ShopKey => {
  const key = SHOP_KEYS.find(k => OFFERS[k].toHexString() === String(offerId));
  if (key === undefined) {
    throw new Error(`unknown offer ${String(offerId)}`);
  }
  return key;
};

/** A shop's `image` and `type` as the response gave them; an absent `image` stays absent. */
const shopFields = (shop: Json): Json => ({
  ...('image' in shop ? { image: shop['image'] } : {}),
  type: shop['type'],
});

describe('Offer cards carry the shop photo and type (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let app: INestApplication;
  let base: string;

  const owner = new Types.ObjectId();
  const consumer = new Types.ObjectId();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { userId: consumer.toHexString(), role: UserRole.CONSUMER, email: 'c@test.tn' };
      return true;
    },
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `offer_card_shop_photo_${Date.now()}`,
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
      profileImage: OWNER_PHOTO,
    });
    await establishmentModel.collection.insertMany(
      SHOP_KEYS.map((key, i) => ({
        _id: SHOPS[key].id,
        ownerId: owner,
        name: SHOPS[key].name,
        type: SHOPS[key].type,
        ...(SHOPS[key].images === undefined ? {} : { images: SHOPS[key].images }),
        status: EstablishmentStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        address: {
          street: `${i + 1} Rue de Marseille`,
          city: 'Tunis',
          postalCode: '1000',
          country: 'TN',
          coordinates: { type: 'Point', coordinates: [AT.longitude, AT.latitude] },
        },
      })) as never[],
    );

    const now = Date.now();
    await offerModel.collection.insertMany(
      SHOP_KEYS.map(key => ({
        _id: OFFERS[key],
        title: `Panier ${SHOPS[key].name}`,
        description: 'Invendus du jour.',
        merchantId: owner,
        establishmentId: SHOPS[key].id,
        type: 'surprise_bag',
        status: OfferStatus.ACTIVE,
        isActive: true,
        isDeleted: false,
        categories: ['bakery'],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        totalQuantity: 5,
        soldQuantity: 0,
        reservedQuantity: 0,
        images: key === 'photo' ? [OFFER_PHOTO] : [],
        pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00', maxOrders: 5, currentOrders: 0 }],
        availableFrom: new Date(now - HOUR_MS),
        availableUntil: new Date(now + 4 * HOUR_MS),
        createdAt: new Date(),
      })) as never[],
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
      ...SHOP_KEYS.map(key => ({
        userId: consumer,
        type: 'offer',
        itemId: OFFERS[key],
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
      // Only the favourite toggle carries it; no route here is rate-limited.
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

  async function getData(path: string, contract: boolean): Promise<unknown> {
    const res = await fetch(`${base}${path}`);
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

  /** Each card's shop fields and own photo, by shop. */
  function byShop(cards: Json[]): Record<string, Json> {
    return Object.fromEntries(
      cards.map(card => [
        shopOfOffer(card['id']),
        {
          ...shopFields(card['establishment'] as Json),
          offerImage: card['image'] ?? null,
          profileImage: (card['establishment'] as Json)['profileImage'] ?? null,
        },
      ]),
    );
  }

  const EXPECTED_CARDS = Object.fromEntries(
    SHOP_KEYS.map(key => [
      key,
      {
        ...EXPECTED[key],
        offerImage: key === 'photo' ? OFFER_PHOTO : null,
        // The owner's picture keeps its own field, on every card of the owner.
        profileImage: OWNER_PHOTO,
      },
    ]),
  );

  const ALL_TYPES = SHOP_KEYS.map(k => `establishmentTypes=${SHOPS[k].type}`).join('&');

  it.each([
    ['GET /offers', '/offers?limit=50', true],
    ['GET /offers by shop type', `/offers?limit=50&${ALL_TYPES}`, true],
    [
      'GET /offers near a point',
      `/offers?limit=50&latitude=${AT.latitude}&longitude=${AT.longitude}`,
      true,
    ],
    [
      'GET /offers/nearby',
      `/offers/nearby?latitude=${AT.latitude}&longitude=${AT.longitude}`,
      false,
    ],
    ['GET /offers/recommended', '/offers/recommended?limit=50', false],
    ['GET /offers/pickup-today', '/offers/pickup-today?limit=50', false],
  ])('%s: each card carries its shop photo and type', async (_route, path, contract) => {
    const cards = (await getData(path, contract)) as Json[];

    expect(byShop(cards)).toEqual(EXPECTED_CARDS);
  });

  it('GET /favorites: each favourite offer card carries its shop photo and type', async () => {
    const data = (await getData('/favorites?type=offer&limit=50', false)) as Json;
    const cards = (data['favorites'] as Json[]).map(f => f['itemId'] as Json);

    expect(byShop(cards)).toEqual(EXPECTED_CARDS);
  });

  it.each(SHOP_KEYS)(
    'GET /offers/:id (%s): the populated shop carries its first photo, type and name',
    async key => {
      const offer = (await getData(`/offers/${OFFERS[key].toHexString()}`, false)) as Json;
      const shop = offer['establishmentId'] as Json;

      expect({ ...shopFields(shop), name: shop['name'] }).toEqual({
        ...EXPECTED[key],
        name: SHOPS[key].name,
      });
      expect(offer['images']).toEqual(key === 'photo' ? [OFFER_PHOTO] : []);
    },
  );

  it('POST /proximity-search/offers: each hit carries its shop photo and type', async () => {
    const hits = (await postData(
      '/proximity-search/offers',
      { center: AT, radius: 5000, limit: 50 },
      true,
    )) as Json[];

    const got = Object.fromEntries(
      hits.map(hit => {
        const item = hit['item'] as Json;
        return [
          shopOfOffer(item['_id']),
          {
            ...('establishmentImage' in item ? { image: item['establishmentImage'] } : {}),
            type: item['establishmentType'],
          },
        ];
      }),
    );
    expect(got).toEqual(EXPECTED);
  });

  it('POST /proximity-search/map-establishments: each shop carries its own photo apart from the logo', async () => {
    // The route documents no response body yet, so no contract check here.
    const hits = (await postData(
      '/proximity-search/map-establishments',
      { center: AT, radius: 5000, limit: 50 },
      false,
    )) as Json[];

    const got = Object.fromEntries(
      hits.map(hit => {
        const item = hit['item'] as Json;
        const key = SHOP_KEYS.find(k => SHOPS[k].id.toHexString() === item['_id']);
        return [key, shopFields(item)];
      }),
    );
    expect(got).toEqual(EXPECTED);
  });
});
