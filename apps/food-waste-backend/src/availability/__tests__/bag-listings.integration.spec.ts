/**
 * Surprise Bag listings (`/establishments/:id/bag-listings`, `/bag-listings/:id`)
 * over real HTTP against a real MongoDB replica set, through the real
 * `RolesGuard`, exception filter and validation pipe. Every 2xx body is held
 * to `packages/shared/openapi.json` (`assertFetchContract`).
 *
 * A listing is the shop's bag, set up once: what it is, its price and the
 * merchant's promise about its value, when it goes on sale and is collected,
 * and how many bags each day of the week. Only the shop's owner or its
 * location manager sets it up; a listing is active only when nothing is
 * missing and the promise was given for its current original price.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/bag-listings
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { IMAGE_PRESETS } from '../../common/constants/image-presets.constant';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OffersService } from '../../offers/offers.service';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { BagListingsController } from '../bag-listings.controller';
import { BagListingsService } from '../bag-listings.service';
import {
  BagListing,
  BagListingSchema,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import { WEEKDAYS } from '../utils/bag-listing-setup.util';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

interface Reply {
  status: number;
  code: unknown;
  data: unknown;
  params?: unknown;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Every day on, eight bags. */
const WEEK: Json = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

/** A complete bag, as the form sends it. */
const BAG: Json = {
  name: 'Panier du soir',
  description: 'Viennoiseries et pains invendus de la journee.',
  categories: ['bakery', 'breakfast'],
  pricing: { originalPrice: 20, discountedPrice: 8 },
  acceptValuePromise: true,
  pickupWindow: { start: '19:00', end: '21:00' },
  saleTime: '18:30',
  weekly: WEEK,
};

describe('Surprise Bag listings (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let listingModel: Model<BagListingDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let offerModel: Model<OfferDocument>;
  let establishmentsService: EstablishmentsService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let flags: Record<string, string> = {};
  const PHOTO_URL = 'https://img.test/bags/panier.webp';
  const uploadFiles = jest.fn();

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  const owner = new Types.ObjectId();
  const otherMerchant = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const otherShop = new Types.ObjectId();

  const as = (
    role: UserRole,
    userId = new Types.ObjectId(),
    assigned?: Types.ObjectId,
  ): Caller => ({
    userId: userId.toHexString(),
    role,
    ...(assigned ? { assignedEstablishmentId: assigned.toHexString() } : {}),
  });

  const OWNER = as(UserRole.MERCHANT, owner);
  const MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), shop);
  const OTHER_MERCHANT = as(UserRole.MERCHANT, otherMerchant);
  const OTHER_MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), otherShop);
  const ADMIN = as(UserRole.ADMIN);
  const MODERATOR = as(UserRole.MODERATOR);
  const CONSUMER = as(UserRole.CONSUMER);

  /** Everyone who is not this shop's staff, and what each is told. */
  const STRANGERS: Array<[string, Caller, { status: number; code: string }]> = [
    ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
    ['a moderator', MODERATOR, { status: 403, code: 'FORBIDDEN' }],
    ['a customer', CONSUMER, { status: 403, code: 'FORBIDDEN' }],
    ['another merchant', OTHER_MERCHANT, { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' }],
    [
      "another shop's location manager",
      OTHER_MANAGER,
      { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' },
    ],
  ];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `bag_listings_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    listingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    // A photo set shows on today's offer of the bag (`OffersService.showListingPhoto`);
    // these bags have none on sale, so it changes nothing here.
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    for (const m of [listingModel, establishmentModel, offerModel] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    establishmentsService = Object.create(EstablishmentsService.prototype) as EstablishmentsService;
    Object.assign(establishmentsService, { establishmentModel });

    const listings = Object.create(BagListingsService.prototype) as BagListingsService;
    Object.assign(listings, {
      bagListingModel: listingModel,
      establishmentsService,
      configService: { get: (key: string, fallback?: unknown) => flags[key] ?? fallback },
      offersService: Object.assign(Object.create(OffersService.prototype) as OffersService, {
        offerModel,
        cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      }),
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [BagListingsController],
      providers: [
        { provide: BagListingsService, useValue: listings },
        { provide: SupabaseStorageService, useValue: { uploadFiles } },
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
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  const shopDoc = (_id: Types.ObjectId, ownerId: Types.ObjectId): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    type: 'bakery',
    phoneNumber: '+21671000000',
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date(Date.now() + 30 * DAY_MS),
    address: {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    },
  });

  beforeEach(async () => {
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'true' };
    jest.restoreAllMocks();
    uploadFiles.mockReset().mockResolvedValue([{ downloadURL: PHOTO_URL }]);
    await listingModel.collection.deleteMany({});
    await establishmentModel.collection.deleteMany({});
    await establishmentModel.collection.insertMany([
      shopDoc(shop, owner),
      shopDoc(otherShop, otherMerchant),
    ] as never[]);
  });

  async function call(
    who: Caller,
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    body?: Json,
  ): Promise<Reply> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    if (res.ok) {
      await assertFetchContract(method, path, res);
    }
    const json = (await res.json().catch(() => ({}))) as Json;
    return {
      status: res.status,
      code: json['code'],
      data: json['data'],
      ...(json['params'] === undefined ? {} : { params: json['params'] }),
    };
  }

  const listPath = (id: Types.ObjectId = shop): string =>
    `/establishments/${id.toHexString()}/bag-listings`;
  async function create(who: Caller, body: Json = BAG, id: Types.ObjectId = shop): Promise<Reply> {
    const r = await call(who, 'POST', listPath(id), body);
    return r;
  }
  async function list(who: Caller, id: Types.ObjectId = shop): Promise<Reply> {
    const r = await call(who, 'GET', listPath(id));
    return r;
  }
  async function edit(who: Caller, id: Types.ObjectId, body: Json): Promise<Reply> {
    const r = await call(who, 'PATCH', `/bag-listings/${id.toHexString()}`, body);
    return r;
  }
  async function deactivate(who: Caller, id: Types.ObjectId): Promise<Reply> {
    const r = await call(who, 'PATCH', `/bag-listings/${id.toHexString()}/deactivate`, {});
    return r;
  }
  async function activate(who: Caller, id: Types.ObjectId): Promise<Reply> {
    const r = await call(who, 'PATCH', `/bag-listings/${id.toHexString()}/activate`, {});
    return r;
  }

  const refusal = (r: Reply): Json => ({ status: r.status, code: r.code });

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = await listingModel.collection.findOne({ _id: id } as never);
    return doc as unknown as Json;
  }

  const all = async (): Promise<Json[]> =>
    (await listingModel.collection.find({}).sort({ _id: 1 }).toArray()) as unknown as Json[];

  /** The bag every shop gets, before the shop filled anything in. */
  async function defaultBag(extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await listingModel.collection.insertOne({
      _id,
      establishmentId: shop,
      categories: [],
      autoPublish: false,
      status: 'setup_needed',
      isDefault: true,
      revision: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...extra,
    } as never);
    return _id;
  }

  /** A complete bag created through the route. */
  async function created(body: Json = BAG): Promise<Types.ObjectId> {
    const r = await create(OWNER, body);
    expect(r.status).toBe(201);
    return new Types.ObjectId(String((r.data as Json)['id']));
  }

  const idOf = (r: Reply): string => String((r.data as Json)['id']);

  // ─── Creating ─────────────────────────────────────────────────────────────

  describe('creating a bag', () => {
    it('the owner creates a complete bag: active, priced by the offer rule, the promise recorded', async () => {
      const before = Date.now();
      const r = await create(OWNER);

      expect(r.status).toBe(201);
      expect(r.data).toEqual({
        id: expect.any(String),
        establishmentId: shop.toHexString(),
        name: 'Panier du soir',
        description: 'Viennoiseries et pains invendus de la journee.',
        categories: ['bakery', 'breakfast'],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        valuePromise: { originalPrice: 20, acceptedAt: expect.any(String) },
        pickupWindow: { start: '19:00', end: '21:00' },
        saleTime: '18:30',
        weekly: WEEK,
        autoPublish: false,
        // Not sent: off, with the suggested deepest discount.
        dynamicPricing: { enabled: false, deepestDiscount: 70 },
        status: 'active',
        isDefault: false,
        missing: [],
        createdAt: expect.any(String),
        updatedAt: expect.any(String),
      });
      const doc = await stored(new Types.ObjectId(idOf(r)));
      const promise = doc['valuePromise'] as Json;
      expect(String(promise['acceptedBy'])).toBe(owner.toHexString());
      expect((promise['acceptedAt'] as Date).getTime()).toBeGreaterThanOrEqual(before);
      expect(doc['revision']).toBe(0);
      expect(doc['dynamicPricing']).toEqual({ enabled: false, deepestDiscount: 70 });
    });

    it.each<[string, Json]>([
      ['switched on, down to 80 %', { enabled: true, deepestDiscount: 80 }],
      ['switched on at the far end of the range, 90 %', { enabled: true, deepestDiscount: 90 }],
      // Off, the shop may keep a choice its price cannot honour yet: it is judged when switched on.
      ['kept off, at the bag’s own 60 %', { enabled: false, deepestDiscount: 60 }],
    ])('dynamic pricing %s is stored and answered as sent', async (_label, dynamicPricing) => {
      const r = await create(OWNER, { ...BAG, dynamicPricing });

      expect(r.status).toBe(201);
      expect((r.data as Json)['dynamicPricing']).toEqual(dynamicPricing);
      expect((await stored(new Types.ObjectId(idOf(r))))['dynamicPricing']).toEqual(dynamicPricing);
    });

    it("the shop's location manager creates one too, and the promise is theirs", async () => {
      const r = await create(MANAGER);

      expect(r.status).toBe(201);
      const promise = (await stored(new Types.ObjectId(idOf(r))))['valuePromise'] as Json;
      expect(String(promise['acceptedBy'])).toBe(MANAGER.userId);
    });

    it('an automatic bag is created when the shop asks for one, and only then', async () => {
      const r = await create(OWNER, { ...BAG, autoPublish: true });

      expect((r.data as Json)['autoPublish']).toBe(true);
    });

    it('a shop may have several bags, with no limit', async () => {
      for (let i = 0; i < 3; i += 1) {
        await created({ ...BAG, name: `Panier numero ${i}` });
      }

      expect(await listingModel.countDocuments({ establishmentId: shop })).toBe(3);
    });

    it('a pickup that ends at midnight is read as midnight, so a sale at 23:30 is before it', async () => {
      const r = await create(OWNER, {
        ...BAG,
        pickupWindow: { start: '22:00', end: '00:00' },
        saleTime: '23:30',
      });

      expect(r.status).toBe(201);
    });

    it.each(STRANGERS)('%s cannot create one; nothing is stored', async (_label, who, expected) => {
      expect(refusal(await create(who))).toEqual(expected);
      expect(await all()).toEqual([]);
    });

    it('an unknown shop is 404 and a malformed id INVALID_ID', async () => {
      expect(refusal(await create(OWNER, BAG, new Types.ObjectId()))).toEqual({
        status: 404,
        code: 'ESTABLISHMENT_NOT_FOUND',
      });
      expect(refusal(await call(OWNER, 'POST', '/establishments/nope/bag-listings', BAG))).toEqual({
        status: 400,
        code: 'INVALID_ID',
      });
      expect(await all()).toEqual([]);
    });

    it.each<[string, Json, Json]>([
      [
        'no promise about the value',
        { acceptValuePromise: undefined },
        { status: 400, code: 'DAILY_BAG_VALUE_PROMISE' },
      ],
      [
        'the promise refused',
        { acceptValuePromise: false },
        { status: 400, code: 'DAILY_BAG_VALUE_PROMISE' },
      ],
      [
        'a 30 % discount',
        { pricing: { originalPrice: 20, discountedPrice: 14 } },
        { status: 400, code: 'OFFER_DISCOUNT_OUT_OF_RANGE', params: { discount: 30 } },
      ],
      [
        'a discounted price above the original',
        { pricing: { originalPrice: 20, discountedPrice: 25 } },
        { status: 400, code: 'OFFER_PRICE_ORDER' },
      ],
      [
        'a pickup that ends before it starts',
        { pickupWindow: { start: '21:00', end: '19:00' } },
        { status: 400, code: 'OFFER_SLOT_ORDER' },
      ],
      [
        'a sale at the moment the pickup ends',
        { saleTime: '21:00' },
        { status: 400, code: 'DAILY_BAG_SALE_TIME' },
      ],
      [
        'a sale after the pickup ends',
        { saleTime: '21:30' },
        { status: 400, code: 'DAILY_BAG_SALE_TIME' },
      ],
      [
        'a deepest discount of 30 %, below the range',
        { dynamicPricing: { enabled: true, deepestDiscount: 30 } },
        { status: 400, code: 'DYNAMIC_PRICE_DEEPEST_RANGE' },
      ],
      [
        'a deepest discount of 95 %, above the range',
        { dynamicPricing: { enabled: true, deepestDiscount: 95 } },
        { status: 400, code: 'DYNAMIC_PRICE_DEEPEST_RANGE' },
      ],
      [
        'a deepest discount out of range, even switched off',
        { dynamicPricing: { enabled: false, deepestDiscount: 30 } },
        { status: 400, code: 'DYNAMIC_PRICE_DEEPEST_RANGE' },
      ],
      [
        'a deepest discount equal to the bag’s own 60 %',
        { dynamicPricing: { enabled: true, deepestDiscount: 60 } },
        { status: 400, code: 'DYNAMIC_PRICE_NOT_DEEPER' },
      ],
      [
        'a deepest discount shallower than the bag’s own 60 %',
        { dynamicPricing: { enabled: true, deepestDiscount: 50 } },
        { status: 400, code: 'DYNAMIC_PRICE_NOT_DEEPER' },
      ],
    ])('%s is refused; nothing is stored', async (_label, change, expected) => {
      const r = await create(OWNER, { ...BAG, ...change });

      expect({ status: r.status, code: r.code, ...(r.params ? { params: r.params } : {}) }).toEqual(
        expected,
      );
      expect(await all()).toEqual([]);
    });

    it.each<[string, Json]>([
      ['a sale time that is not a time', { saleTime: '25:00' }],
      ['a pickup start that is not a time', { pickupWindow: { start: '7pm', end: '21:00' } }],
      ['an unknown category', { categories: ['kebab'] }],
      ['a category twice', { categories: ['bakery', 'bakery'] }],
      ['no bags on a day', { weekly: { ...WEEK, monday: { enabled: true, quantity: 0 } } }],
      ['1001 bags on a day', { weekly: { ...WEEK, sunday: { enabled: true, quantity: 1001 } } }],
      ['half a bag', { weekly: { ...WEEK, friday: { enabled: true, quantity: 2.5 } } }],
      [
        'a day left out',
        { weekly: Object.fromEntries(WEEKDAYS.slice(1).map(day => [day, WEEK[day]])) },
      ],
      ['a name of four letters', { name: 'Sac!' }],
      ['a description under 20 characters', { description: 'Trop court.' }],
      ['no pricing', { pricing: undefined }],
      ['the status, which is not the shop to set', { status: 'active' }],
      ['the default flag', { isDefault: true }],
      ['another shop', { establishmentId: otherShop.toHexString() }],
      ['the revision', { revision: 7 }],
      [
        'a deepest discount of 80.5 %',
        { dynamicPricing: { enabled: true, deepestDiscount: 80.5 } },
      ],
      ['a deepest discount as text', { dynamicPricing: { enabled: true, deepestDiscount: '80' } }],
      ['no deepest discount', { dynamicPricing: { enabled: true } }],
      [
        'a switch that is not a boolean',
        { dynamicPricing: { enabled: 'yes', deepestDiscount: 80 } },
      ],
      ['no switch', { dynamicPricing: { deepestDiscount: 80 } }],
      ['dynamic pricing that is not an object', { dynamicPricing: true }],
    ])('%s fails validation (400); nothing is stored', async (_label, change) => {
      expect(refusal(await create(OWNER, { ...BAG, ...change }))).toEqual({
        status: 400,
        code: 'VALIDATION_FAILED',
      });
      expect(await all()).toEqual([]);
    });
  });

  // ─── Listing ──────────────────────────────────────────────────────────────

  describe("listing the shop's bags", () => {
    it('lists the default bag first, then the others oldest first, never another shop’s', async () => {
      const first = await created({ ...BAG, name: 'Premier panier' });
      const second = await created({ ...BAG, name: 'Deuxieme panier' });
      const byDefault = await defaultBag();
      await create(OTHER_MERCHANT, BAG, otherShop);

      for (const who of [OWNER, MANAGER]) {
        const r = await list(who);
        expect(r.status).toBe(200);
        expect((r.data as Json[]).map(row => row['id'])).toEqual([
          byDefault.toHexString(),
          first.toHexString(),
          second.toHexString(),
        ]);
      }
    });

    it('the default bag says what it still needs, in the order the form asks', async () => {
      await defaultBag({ name: 'Panier surprise' });

      const r = await list(OWNER);

      expect(r.data).toEqual([
        expect.objectContaining({
          status: 'setup_needed',
          isDefault: true,
          categories: [],
          missing: ['description', 'pricing', 'valuePromise', 'pickupWindow', 'saleTime', 'weekly'],
        }),
      ]);
    });

    it('a shop with no bag gets an empty list', async () => {
      expect(await list(OWNER)).toEqual({ status: 200, code: undefined, data: [] });
    });

    it('reading writes nothing', async () => {
      await created();
      await defaultBag();
      const before = await all();

      await list(OWNER);
      await list(MANAGER);

      expect(await all()).toEqual(before);
    });

    it.each(STRANGERS)('%s cannot list them', async (_label, who, expected) => {
      await created();

      expect(refusal(await list(who))).toEqual(expected);
    });
  });

  // ─── Editing ──────────────────────────────────────────────────────────────

  describe('editing a bag', () => {
    it('finishing the default bag makes it active; it stays the default', async () => {
      const id = await defaultBag();

      const r = await edit(OWNER, id, BAG);

      expect(r.status).toBe(200);
      expect(r.data).toEqual(
        expect.objectContaining({
          id: id.toHexString(),
          status: 'active',
          isDefault: true,
          missing: [],
        }),
      );
      expect((await stored(id))['revision']).toBe(1);
    });

    it('filling in part of it saves that part and leaves it to finish', async () => {
      const id = await defaultBag();

      const r = await edit(MANAGER, id, { name: 'Panier du matin', saleTime: '07:00' });

      expect(r.data).toEqual(
        expect.objectContaining({
          name: 'Panier du matin',
          saleTime: '07:00',
          status: 'setup_needed',
          missing: ['description', 'pricing', 'valuePromise', 'pickupWindow', 'weekly'],
        }),
      );
    });

    it('a price set without the promise is refused, even on the unfinished default bag', async () => {
      const id = await defaultBag();
      const before = await stored(id);

      expect(refusal(await edit(OWNER, id, { pricing: BAG['pricing'] }))).toEqual({
        status: 400,
        code: 'DAILY_BAG_VALUE_PROMISE',
      });
      expect(await stored(id)).toEqual(before);
    });

    it('a promise with no price anywhere is refused: there is nothing to promise', async () => {
      const id = await defaultBag();

      expect(refusal(await edit(OWNER, id, { acceptValuePromise: true }))).toEqual({
        status: 400,
        code: 'OFFER_PRICES_REQUIRED',
      });
    });

    it('a new discounted price keeps the promise: the original value did not change', async () => {
      const id = await created();
      const promise = (await stored(id))['valuePromise'];

      const r = await edit(OWNER, id, { pricing: { originalPrice: 20, discountedPrice: 10 } });

      expect(r.status).toBe(200);
      expect((r.data as Json)['pricing']).toEqual(
        expect.objectContaining({ discountedPrice: 10, discountPercentage: 50 }),
      );
      expect((await stored(id))['valuePromise']).toEqual(promise);
    });

    it('a new original price needs a new promise; with it, the promise is for the new price', async () => {
      const id = await created();
      const before = await stored(id);
      const newPrice = { pricing: { originalPrice: 30, discountedPrice: 12 } };

      expect(refusal(await edit(OWNER, id, newPrice))).toEqual({
        status: 400,
        code: 'DAILY_BAG_VALUE_PROMISE',
      });
      expect(await stored(id)).toEqual(before);

      const r = await edit(MANAGER, id, { ...newPrice, acceptValuePromise: true });
      expect((r.data as Json)['valuePromise']).toEqual({
        originalPrice: 30,
        acceptedAt: expect.any(String),
      });
      expect((r.data as Json)['status']).toBe('active');
      const promise = (await stored(id))['valuePromise'] as Json;
      expect(String(promise['acceptedBy'])).toBe(MANAGER.userId);
    });

    it('a sale time is judged against the stored pickup, and a pickup against the stored sale time', async () => {
      const id = await created();
      const before = await stored(id);

      expect(refusal(await edit(OWNER, id, { saleTime: '21:15' }))).toEqual({
        status: 400,
        code: 'DAILY_BAG_SALE_TIME',
      });
      expect(
        refusal(await edit(OWNER, id, { pickupWindow: { start: '16:00', end: '18:00' } })),
      ).toEqual({ status: 400, code: 'DAILY_BAG_SALE_TIME' });
      expect(await stored(id)).toEqual(before);

      const r = await edit(OWNER, id, {
        pickupWindow: { start: '16:00', end: '18:00' },
        saleTime: '15:30',
      });
      expect(r.status).toBe(200);
    });

    it('an inactive bag edited stays inactive until the shop switches it back on', async () => {
      const id = await created();
      await deactivate(OWNER, id);

      const r = await edit(OWNER, id, { name: 'Panier renomme' });

      expect((r.data as Json)['status']).toBe('inactive');
    });

    it('an empty edit changes nothing the shop set', async () => {
      const id = await created();
      const before = await stored(id);

      const r = await edit(OWNER, id, {});

      expect(r.status).toBe(200);
      const after = await stored(id);
      const { revision: _r1, updatedAt: _u1, ...was } = before;
      const { revision: _r2, updatedAt: _u2, ...now } = after;
      expect(now).toEqual(was);
    });

    it.each<[string, Json]>([
      ['the status', { status: 'active' }],
      ['the default flag', { isDefault: false }],
      ['the shop', { establishmentId: otherShop.toHexString() }],
      ['the revision', { revision: 0 }],
      ['the promise itself', { valuePromise: { originalPrice: 99 } }],
    ])('%s cannot be edited (400); nothing changes', async (_label, change) => {
      const id = await defaultBag();
      const before = await stored(id);

      expect(refusal(await edit(OWNER, id, change))).toEqual({
        status: 400,
        code: 'VALIDATION_FAILED',
      });
      expect(await stored(id)).toEqual(before);
    });

    it.each(STRANGERS)('%s cannot edit it; nothing changes', async (_label, who, expected) => {
      const id = await created();
      const before = await stored(id);

      expect(refusal(await edit(who, id, { name: 'Panier detourne' }))).toEqual(expected);
      expect(await stored(id)).toEqual(before);
    });

    it('an unknown bag is 404 and a malformed id INVALID_ID', async () => {
      expect(refusal(await edit(OWNER, new Types.ObjectId(), { name: 'Panier fantome' }))).toEqual({
        status: 404,
        code: 'DAILY_BAG_NOT_FOUND',
      });
      expect(refusal(await call(OWNER, 'PATCH', '/bag-listings/nope', {}))).toEqual({
        status: 400,
        code: 'INVALID_ID',
      });
    });
  });

  // ─── Switching off and on ─────────────────────────────────────────────────

  describe('switching a bag off and on', () => {
    it('an active bag is switched off, then on again', async () => {
      const id = await created();

      expect((await deactivate(MANAGER, id)).data).toEqual(
        expect.objectContaining({ status: 'inactive' }),
      );
      expect((await activate(OWNER, id)).data).toEqual(
        expect.objectContaining({ status: 'active', missing: [] }),
      );
    });

    it('switching off what is off, or on what is on, is refused', async () => {
      const id = await created();

      expect(refusal(await activate(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_STATE_UNCHANGED',
      });
      await deactivate(OWNER, id);
      expect(refusal(await deactivate(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_STATE_UNCHANGED',
      });
    });

    it('the unfinished default bag can be switched off, and not on until it is finished', async () => {
      const id = await defaultBag();

      expect((await deactivate(OWNER, id)).data).toEqual(
        expect.objectContaining({ status: 'inactive' }),
      );
      expect(refusal(await activate(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_SETUP_NEEDED',
      });
      expect((await stored(id))['status']).toBe('inactive');
    });

    it('a bag whose promise is for another price is not switched on: the promise is what is missing', async () => {
      const id = await created();
      await deactivate(OWNER, id);
      await listingModel.collection.updateOne({ _id: id }, {
        $set: { 'valuePromise.originalPrice': 15 },
      } as never);

      expect(refusal(await activate(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_VALUE_PROMISE',
      });
    });

    it.each(STRANGERS)('%s cannot switch it off or on', async (_label, who, expected) => {
      const id = await created();

      expect(refusal(await deactivate(who, id))).toEqual(expected);
      await deactivate(OWNER, id);
      expect(refusal(await activate(who, id))).toEqual(expected);
      expect((await stored(id))['status']).toBe('inactive');
    });

    it('an unknown bag is 404', async () => {
      for (const route of [activate, deactivate]) {
        expect(refusal(await route(OWNER, new Types.ObjectId()))).toEqual({
          status: 404,
          code: 'DAILY_BAG_NOT_FOUND',
        });
      }
    });
  });

  // ─── Two writes judged on the same bag ────────────────────────────────────

  describe('a change judged on one state is not written over another', () => {
    /** Runs `between` after the caller is authorized, before the write. */
    function interleave(between: () => Promise<unknown>): void {
      const original = establishmentsService.assertShopStaffOf.bind(establishmentsService);
      jest
        .spyOn(establishmentsService, 'assertShopStaffOf')
        .mockImplementationOnce(async (...args) => {
          await original(...args);
          await between();
        });
    }

    it('a price edit read before a new promised price is refused, not written over it', async () => {
      const id = await created();
      interleave(async () => {
        const r = await edit(MANAGER, id, {
          pricing: { originalPrice: 30, discountedPrice: 12 },
          acceptValuePromise: true,
        });
        expect(r.status).toBe(200);
      });

      // Judged on the stored price of 20, which needs no new promise.
      const r = await edit(OWNER, id, { pricing: { originalPrice: 20, discountedPrice: 10 } });

      expect(refusal(r)).toEqual({ status: 409, code: 'DAILY_BAG_CHANGED' });
      const doc = await stored(id);
      expect((doc['pricing'] as Json)['originalPrice']).toBe(30);
      expect((doc['valuePromise'] as Json)['originalPrice']).toBe(30);
    });

    it('switching off a bag edited meanwhile is refused, not written over the edit', async () => {
      const id = await created();
      interleave(async () => {
        await edit(MANAGER, id, { name: 'Panier modifie entre-temps' });
      });

      expect(refusal(await deactivate(OWNER, id))).toEqual({
        status: 409,
        code: 'DAILY_BAG_CHANGED',
      });
      const doc = await stored(id);
      expect([doc['status'], doc['name']]).toEqual(['active', 'Panier modifie entre-temps']);
    });

    it('two edits sent at once: each is written whole or refused, and an active bag always keeps its promise', async () => {
      for (let round = 0; round < 5; round += 1) {
        const id = await created();

        const replies = await Promise.all([
          edit(OWNER, id, {
            pricing: { originalPrice: 30, discountedPrice: 12 },
            acceptValuePromise: true,
          }),
          edit(MANAGER, id, { pricing: { originalPrice: 20, discountedPrice: 10 } }),
        ]);

        // Read after the other's write, the second is judged on the new
        // promise (400); read before it, it lost the race (409).
        for (const r of replies) {
          expect([
            { status: 200, code: undefined },
            { status: 400, code: 'DAILY_BAG_VALUE_PROMISE' },
            { status: 409, code: 'DAILY_BAG_CHANGED' },
          ]).toContainEqual(refusal(r));
        }
        expect(replies.filter(r => r.status === 200).length).toBeGreaterThanOrEqual(1);
        const doc = await stored(id);
        expect((doc['valuePromise'] as Json)['originalPrice']).toBe(
          (doc['pricing'] as Json)['originalPrice'],
        );
      }
    });
  });

  // ─── The feature switch ───────────────────────────────────────────────────

  // ─── The bag's photo ──────────────────────────────────────────────────────

  describe("the bag's photo", () => {
    /** `PUT /bag-listings/:id/image`, multipart, with one small image unless `withFile` is false. */
    async function upload(who: Caller, id: Types.ObjectId, withFile = true): Promise<Reply> {
      caller = who;
      const form = new FormData();
      if (withFile) {
        form.append(
          'image',
          new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
          'bag.jpg',
        );
      }
      const path = `/bag-listings/${id.toHexString()}/image`;
      const res = await fetch(`${base}${path}`, { method: 'PUT', body: form });
      if (res.ok) {
        await assertFetchContract('PUT', path, res);
      }
      const json = (await res.json().catch(() => ({}))) as Json;
      return { status: res.status, code: json['code'], data: json['data'] };
    }

    it('the owner or the manager sets it: stored as an offer image is, and answered with the bag', async () => {
      const id = await created();

      for (const who of [OWNER, MANAGER]) {
        const r = await upload(who, id);
        expect(r.status).toBe(200);
        expect((r.data as Json)['image']).toBe(PHOTO_URL);
      }
      expect(uploadFiles).toHaveBeenCalledTimes(2);
      const [files, options] = uploadFiles.mock.calls[0] as [unknown[], Json];
      expect(files).toHaveLength(1);
      expect(options).toEqual(
        expect.objectContaining({
          folder: 'offers',
          makePublic: true,
          imageProcessing: IMAGE_PRESETS.offer,
        }),
      );
      expect((await stored(id))['image']).toBe(PHOTO_URL);
    });

    it('the unfinished default bag takes a photo too, and stays unfinished', async () => {
      const id = await defaultBag();

      const r = await upload(OWNER, id);

      expect((r.data as Json)['status']).toBe('setup_needed');
      expect((r.data as Json)['image']).toBe(PHOTO_URL);
    });

    it('no file is refused before anything is uploaded', async () => {
      const id = await created();

      expect(refusal(await upload(OWNER, id, false))).toEqual({
        status: 400,
        code: 'IMAGES_REQUIRED',
      });
      expect(uploadFiles).not.toHaveBeenCalled();
    });

    it.each(STRANGERS)(
      '%s is refused before anything is uploaded',
      async (_label, who, expected) => {
        const id = await created();

        expect(refusal(await upload(who, id))).toEqual(expected);
        expect(uploadFiles).not.toHaveBeenCalled();
        expect((await stored(id))['image']).toBeUndefined();
      },
    );

    it('an unknown bag, or the feature off, is refused before anything is uploaded', async () => {
      expect(refusal(await upload(OWNER, new Types.ObjectId()))).toEqual({
        status: 404,
        code: 'DAILY_BAG_NOT_FOUND',
      });
      const id = await created();
      flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'false' };
      expect(refusal(await upload(OWNER, id))).toEqual({
        status: 403,
        code: 'DAILY_BAGS_UNAVAILABLE',
      });
      expect(uploadFiles).not.toHaveBeenCalled();
    });

    it('a failed upload leaves the bag as it was', async () => {
      const id = await created();
      const before = await stored(id);
      uploadFiles.mockRejectedValueOnce(new Error('storage down'));

      expect((await upload(OWNER, id)).status).toBe(500);
      expect(await stored(id)).toEqual(before);
    });
  });

  describe('while FEATURE_DAILY_AVAILABILITY is off', () => {
    it.each(['false', ''])('every route refuses (flag "%s") and nothing changes', async value => {
      const id = await defaultBag();
      flags = { [FeatureFlag.DAILY_AVAILABILITY]: value };
      const before = await all();
      const off = { status: 403, code: 'DAILY_BAGS_UNAVAILABLE' };

      expect(refusal(await list(OWNER))).toEqual(off);
      expect(refusal(await create(OWNER))).toEqual(off);
      expect(refusal(await edit(OWNER, id, { name: 'Panier du soir' }))).toEqual(off);
      expect(refusal(await deactivate(OWNER, id))).toEqual(off);
      expect(refusal(await activate(OWNER, id))).toEqual(off);
      expect(await all()).toEqual(before);
    });
  });
});
