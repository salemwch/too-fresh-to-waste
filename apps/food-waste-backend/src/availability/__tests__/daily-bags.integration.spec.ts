/**
 * Today's Surprise Bags (`/establishments/:id/bag-listings/today`,
 * `/bag-listings/:id/today...`) over real HTTP against a real MongoDB
 * replica set, through the real `RolesGuard`, exception filter, validation
 * pipe and `OffersService` publication. Every 2xx body is held to
 * `packages/shared/openapi.json` (`assertFetchContract`). Only `Date` is
 * frozen, at a chosen time of a Tunis day; the driver's timers run.
 *
 * Acceptance items 3, 4, 7, 8, 9, 14 and 16 of
 * `.claude/work/merchant-daily-availability.md`: a Yes puts the bags on sale
 * at once; today's quantity is the one published; nothing after the pickup
 * ends; a shop not allowed to sell leaves the day failed with its reason; a
 * double tap or a Retry after success makes one offer; a bag whose promise
 * does not match never publishes; a GET writes nothing.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/daily-bags
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OffersService } from '../../offers/offers.service';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { BagListingsService } from '../bag-listings.service';
import { DailyBagsController } from '../daily-bags.controller';
import { DailyBagsService } from '../daily-bags.service';
import {
  BagListing,
  BagListingSchema,
  type BagListingDocument,
} from '../schemas/bag-listing.schema';
import {
  DailyAvailability,
  DailyAvailabilitySchema,
  type DailyAvailabilityDocument,
} from '../schemas/daily-availability.schema';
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
}

/** Wednesday in Tunis: the day every test runs on unless it says otherwise. */
const TODAY = '2026-12-02';

/** `hhmm` on `TODAY` in Tunis, as an instant. */
const tunis = (hhmm: string, date = TODAY): Date =>
  DateTime.fromISO(`${date}T${hhmm}`, { zone: 'Africa/Tunis' }).toJSDate();

/** Only Date moves: the driver's timers must keep running. */
const clockAt = (hhmm: string, date = TODAY): void => {
  jest.useFakeTimers({
    now: tunis(hhmm, date),
    doNotFake: [
      'nextTick',
      'setImmediate',
      'clearImmediate',
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'hrtime',
      'performance',
      'queueMicrotask',
    ],
  });
};

/** Every day on, eight bags. */
const WEEK: Json = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

const PHOTO = 'https://img.test/bags/panier.webp';

describe("Today's Surprise Bags (real MongoDB, HTTP)", () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let listingModel: Model<BagListingDocument>;
  let dayModel: Model<DailyAvailabilityDocument>;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let flags: Record<string, string> = {};
  let dailyBags: DailyBagsService;
  let offersService: OffersService;
  const recordListing = jest.fn().mockResolvedValue(undefined);
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);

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
  const MANAGER = as(UserRole.LOCATION_MANAGER, manager, shop);
  const OTHER_MERCHANT = as(UserRole.MERCHANT, otherMerchant);
  const OTHER_MANAGER = as(UserRole.LOCATION_MANAGER, new Types.ObjectId(), otherShop);

  /** Everyone who is not this shop's staff, and what each is told. */
  const STRANGERS: Array<[string, Caller, { status: number; code: string }]> = [
    ['an administrator', as(UserRole.ADMIN), { status: 403, code: 'FORBIDDEN' }],
    ['a moderator', as(UserRole.MODERATOR), { status: 403, code: 'FORBIDDEN' }],
    ['a customer', as(UserRole.CONSUMER), { status: 403, code: 'FORBIDDEN' }],
    ['another merchant', OTHER_MERCHANT, { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' }],
    [
      "another shop's location manager",
      OTHER_MANAGER,
      { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' },
    ],
  ];

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `daily_bags_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    listingModel = connection.model(
      BagListing.name,
      BagListingSchema,
    ) as unknown as Model<BagListingDocument>;
    dayModel = connection.model(
      DailyAvailability.name,
      DailyAvailabilitySchema,
    ) as unknown as Model<DailyAvailabilityDocument>;

    // A transaction cannot create a collection: every one it writes exists first.
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, {
      establishmentModel,
      cacheService: { del: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });

    const listings = Object.create(BagListingsService.prototype) as BagListingsService;
    Object.assign(listings, {
      bagListingModel: listingModel,
      establishmentsService,
      configService: { get: (key: string, fallback?: unknown) => flags[key] ?? fallback },
    });

    offersService = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offersService, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger: noop(),
    });

    dailyBags = Object.create(DailyBagsService.prototype) as DailyBagsService;
    Object.assign(dailyBags, {
      dayModel,
      bagListingModel: listingModel,
      offerModel,
      listings,
      offersService,
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [DailyBagsController],
      providers: [{ provide: DailyBagsService, useValue: dailyBags }],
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
    jest.useRealTimers();
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  /** A trading shop: approved, paid until well after the frozen day. */
  const tradingShop = (_id: Types.ObjectId, ownerId: Types.ObjectId, extra: Json = {}): Json => ({
    _id,
    ownerId,
    name: `Shop ${_id.toHexString().slice(-4)}`,
    type: 'bakery',
    phoneNumber: '+21671000000',
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    subscriptionStatus: 'paid',
    subscriptionExpiresAt: new Date('2027-06-01T00:00:00.000Z'),
    address: {
      street: '1 Rue de Marseille',
      city: 'Tunis',
      postalCode: '1000',
      country: 'TN',
      coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
    },
    ...extra,
  });

  beforeEach(async () => {
    jest.useRealTimers();
    flags = { [FeatureFlag.DAILY_AVAILABILITY]: 'true' };
    recordListing.mockClear();
    invalidateNamespace.mockClear();
    for (const m of [offerModel, establishmentModel, listingModel, dayModel]) {
      await (m as unknown as Model<never>).collection.deleteMany({});
    }
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherMerchant),
    ] as never[]);
    clockAt('18:00');
  });

  /** A complete, active bag of `establishmentId`: pickup 19:00-21:00, eight bags a day. */
  async function bag(extra: Json = {}, establishmentId = shop): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    const doc: Json = {
      _id,
      establishmentId,
      name: 'Panier du soir',
      description: 'Viennoiseries et pains invendus de la journee.',
      categories: ['bakery', 'breakfast'],
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      valuePromise: { originalPrice: 20, acceptedAt: new Date(), acceptedBy: owner },
      image: PHOTO,
      pickupWindow: { start: '19:00', end: '21:00' },
      saleTime: '18:30',
      weekly: WEEK,
      autoPublish: false,
      status: 'active',
      isDefault: false,
      revision: 0,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...extra,
    };
    // An `undefined` in `extra` leaves the part out, as the service would.
    await listingModel.collection.insertOne(
      Object.fromEntries(Object.entries(doc).filter(([, value]) => value !== undefined)) as never,
    );
    return _id;
  }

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
    return { status: res.status, code: json['code'], data: json['data'] };
  }

  const today = async (who: Caller = OWNER, id: Types.ObjectId = shop): Promise<Reply> => {
    const r = await call(who, 'GET', `/establishments/${id.toHexString()}/bag-listings/today`);
    return r;
  };
  const dayPath = (id: Types.ObjectId, action = ''): string =>
    `/bag-listings/${id.toHexString()}/today${action}`;
  const setQuantity = async (who: Caller, id: Types.ObjectId, body: Json): Promise<Reply> => {
    const r = await call(who, 'PATCH', dayPath(id), body);
    return r;
  };
  const pause = async (who: Caller, id: Types.ObjectId): Promise<Reply> => {
    const r = await call(who, 'PATCH', dayPath(id, '/pause'), {});
    return r;
  };
  const resume = async (who: Caller, id: Types.ObjectId): Promise<Reply> => {
    const r = await call(who, 'PATCH', dayPath(id, '/resume'), {});
    return r;
  };
  const publish = async (who: Caller, id: Types.ObjectId): Promise<Reply> => {
    const r = await call(who, 'POST', dayPath(id, '/publish'), {});
    return r;
  };

  const refusal = (r: Reply): Json => ({ status: r.status, code: r.code });
  const stateOf = (r: Reply): unknown => (r.data as Json)['state'];

  const offers = async (): Promise<Json[]> =>
    (await offerModel.collection.find({}).toArray()) as unknown as Json[];
  const days = async (): Promise<Json[]> =>
    (await dayModel.collection.find({}).toArray()) as unknown as Json[];

  /** Collections a refused or read-only call must leave as they were. */
  async function snapshot(): Promise<Json> {
    return {
      days: await days(),
      offers: await offers(),
      listings: await listingModel.collection.find({}).sort({ _id: 1 }).toArray(),
    };
  }

  // ─── Reading today ────────────────────────────────────────────────────────

  describe("reading today's bags", () => {
    it('a bag nobody acted on today is planned with its week’s quantity', async () => {
      const id = await bag();

      const r = await today();

      expect(r.status).toBe(200);
      expect(r.data).toEqual([
        {
          listingId: id.toHexString(),
          name: 'Panier du soir',
          image: PHOTO,
          date: TODAY,
          state: 'planned',
          quantity: 8,
          autoPublish: false,
          saleTime: '18:30',
          pickupWindow: { start: '19:00', end: '21:00' },
        },
      ]);
    });

    it('reading writes nothing, in every state (acceptance 16)', async () => {
      await bag();
      await bag({ status: 'inactive' });
      await bag({ status: 'setup_needed', pricing: null, valuePromise: null });
      const paused = await bag();
      expect((await pause(OWNER, paused)).status).toBe(200);
      const before = await snapshot();

      for (const time of ['18:00', '21:00', '23:59']) {
        clockAt(time);
        expect((await today()).status).toBe(200);
      }

      expect(await snapshot()).toEqual(before);
    });

    it('each bag reads its own state; never another shop’s bag', async () => {
      const planned = await bag();
      const off = await bag({ status: 'inactive' });
      const setup = await bag({ status: 'setup_needed', name: undefined });
      const unscheduled = await bag({
        weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } },
      });
      await bag({}, otherShop);

      const r = await today();

      expect(
        (r.data as Json[]).map(row => [row['listingId'], row['state'], row['quantity']]),
      ).toEqual([
        [planned.toHexString(), 'planned', 8],
        [off.toHexString(), 'switched_off', 8],
        [setup.toHexString(), 'setup_needed', 8],
        [unscheduled.toHexString(), 'not_scheduled', 5],
      ]);
    });

    it('the default bag reads first, as in the bag list', async () => {
      const first = await bag();
      const byDefault = await bag({ isDefault: true, status: 'setup_needed', weekly: null });

      const r = await today();

      expect((r.data as Json[]).map(row => row['listingId'])).toEqual([
        byDefault.toHexString(),
        first.toHexString(),
      ]);
      expect((r.data as Json[])[0]).not.toHaveProperty('quantity');
    });

    it('at the pickup end the day reads ended; one minute before, it is still planned', async () => {
      await bag();

      clockAt('20:59');
      expect(((await today()).data as Json[])[0]?.['state']).toBe('planned');
      clockAt('21:00');
      expect(((await today()).data as Json[])[0]?.['state']).toBe('ended');
    });

    it('the day is the Tunis day: at 00:30 in Tunis it is already Thursday', async () => {
      await bag({ weekly: { ...WEEK, thursday: { enabled: false, quantity: 3 } } });
      clockAt('00:30', '2026-12-03');

      const row = ((await today()).data as Json[])[0];

      expect(row).toMatchObject({ date: '2026-12-03', state: 'not_scheduled', quantity: 3 });
    });

    it('a shop with no bag reads an empty day', async () => {
      expect((await today()).data).toEqual([]);
    });

    it.each(STRANGERS)('%s cannot read it', async (_label, who, expected) => {
      await bag();

      expect(refusal(await today(who))).toEqual(expected);
    });

    it('the shop’s location manager reads it too', async () => {
      await bag();

      expect((await today(MANAGER)).status).toBe(200);
    });

    it('an unknown shop is 404, a malformed id INVALID_ID', async () => {
      expect(refusal(await today(OWNER, new Types.ObjectId()))).toEqual({
        status: 404,
        code: 'ESTABLISHMENT_NOT_FOUND',
      });
      expect(refusal(await call(OWNER, 'GET', '/establishments/nope/bag-listings/today'))).toEqual({
        status: 400,
        code: 'INVALID_ID',
      });
    });
  });

  // ─── Deciding before the bags go on sale ──────────────────────────────────

  describe("changing today's quantity and pausing today", () => {
    it('a quantity for today makes the day adjusted, and it is the one published (acceptance 4)', async () => {
      const id = await bag();

      const changed = await setQuantity(MANAGER, id, { quantity: 3 });

      expect(changed.status).toBe(200);
      expect(changed.data).toMatchObject({ state: 'adjusted', quantity: 3 });
      expect(await offers()).toEqual([]);

      const published = await publish(OWNER, id);

      expect(published.data).toMatchObject({
        state: 'published',
        quantity: 3,
        offer: { status: 'active', totalQuantity: 3, reservedQuantity: 0, soldQuantity: 0 },
      });
      expect((await offers())[0]?.['totalQuantity']).toBe(3);
    });

    it('a quantity on a day the week leaves off makes it adjusted too: today’s answer beats the week', async () => {
      const id = await bag({ weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } });

      const r = await setQuantity(OWNER, id, { quantity: 2 });

      expect(r.data).toMatchObject({ state: 'adjusted', quantity: 2 });
    });

    it('a pause stops the bag for today; a quantity still changes under it; resume brings it back', async () => {
      const id = await bag();

      expect(stateOf(await pause(OWNER, id))).toBe('paused');
      expect(refusal(await publish(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_PAUSED_TODAY',
      });
      expect((await setQuantity(OWNER, id, { quantity: 4 })).data).toMatchObject({
        state: 'paused',
        quantity: 4,
      });
      expect((await resume(MANAGER, id)).data).toMatchObject({ state: 'adjusted', quantity: 4 });
      expect(await offers()).toEqual([]);
    });

    it('a resume with no quantity set goes back to the week', async () => {
      const id = await bag();
      await pause(OWNER, id);

      expect((await resume(OWNER, id)).data).toMatchObject({ state: 'planned', quantity: 8 });
    });

    it('pausing what is paused, or resuming what is not, is refused', async () => {
      const id = await bag();

      expect(refusal(await resume(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_STATE_UNCHANGED',
      });
      await pause(OWNER, id);
      expect(refusal(await pause(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_STATE_UNCHANGED',
      });
    });

    it('one record per bag per day, whatever the number of decisions', async () => {
      const id = await bag();

      await Promise.all([
        setQuantity(OWNER, id, { quantity: 2 }),
        pause(MANAGER, id),
        setQuantity(OWNER, id, { quantity: 6 }),
      ]);

      const stored = await days();
      expect(stored).toHaveLength(1);
      expect(stored[0]).toMatchObject({ listingId: id, establishmentId: shop, date: TODAY });
    });

    it.each<[string, Json]>([
      ['zero', { quantity: 0 }],
      ['over 1000', { quantity: 1001 }],
      ['a fraction', { quantity: 2.5 }],
      ['text', { quantity: '3' }],
      ['nothing', {}],
      ['an unknown field', { quantity: 3, offerId: new Types.ObjectId().toHexString() }],
    ])('a quantity of %s is refused; nothing is written', async (_label, body) => {
      const id = await bag();

      expect(refusal(await setQuantity(OWNER, id, body))).toEqual({
        status: 400,
        code: 'VALIDATION_FAILED',
      });
      expect(await days()).toEqual([]);
    });

    it.each<[string, Json, string]>([
      ['after the pickup ended', {}, 'DAILY_BAG_WINDOW_OVER'],
      ['on a switched-off bag', { status: 'inactive' }, 'DAILY_BAG_SWITCHED_OFF'],
      [
        'on a bag still being set up',
        { status: 'setup_needed', name: undefined },
        'DAILY_BAG_SETUP_NEEDED',
      ],
    ])('every decision %s is refused and writes nothing', async (_label, listing, code) => {
      const id = await bag(listing);
      if (code === 'DAILY_BAG_WINDOW_OVER') {
        clockAt('21:00');
      }

      for (const r of [
        await setQuantity(OWNER, id, { quantity: 3 }),
        await pause(OWNER, id),
        await resume(OWNER, id),
        await publish(OWNER, id),
      ]) {
        expect(refusal(r)).toEqual({ status: 400, code });
      }
      expect(await days()).toEqual([]);
      expect(await offers()).toEqual([]);
    });

    it('once on sale, the day takes no pause or resume of its own: the offer has its own', async () => {
      const id = await bag();
      await publish(OWNER, id);
      const before = await snapshot();

      for (const r of [await pause(OWNER, id), await resume(OWNER, id)]) {
        expect(refusal(r)).toEqual({ status: 400, code: 'DAILY_BAG_ALREADY_PUBLISHED' });
      }
      expect(await snapshot()).toEqual(before);
    });

    it.each(STRANGERS)(
      '%s cannot decide anything; nothing is written',
      async (_label, who, expected) => {
        const id = await bag();

        for (const r of [
          await setQuantity(who, id, { quantity: 3 }),
          await pause(who, id),
          await resume(who, id),
          await publish(who, id),
        ]) {
          expect(refusal(r)).toEqual(expected);
        }
        expect(await days()).toEqual([]);
        expect(await offers()).toEqual([]);
      },
    );

    it('an unknown bag is 404 DAILY_BAG_NOT_FOUND, a malformed id INVALID_ID', async () => {
      expect(refusal(await publish(OWNER, new Types.ObjectId()))).toEqual({
        status: 404,
        code: 'DAILY_BAG_NOT_FOUND',
      });
      expect(
        refusal(await call(OWNER, 'PATCH', '/bag-listings/nope/today', { quantity: 2 })),
      ).toEqual({
        status: 400,
        code: 'INVALID_ID',
      });
    });
  });

  // ─── Today's number once on sale ──────────────────────────────────────────

  describe("changing today's number once on sale (acceptance 13)", () => {
    /** Today's bags on sale (eight), `reserved` of them booked and `sold` collected. */
    async function onSale(reserved = 0, sold = 0): Promise<Types.ObjectId> {
      const id = await bag();
      expect(stateOf(await publish(OWNER, id))).toBe('published');
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { reservedQuantity: reserved, soldQuantity: sold },
      } as never);
      return id;
    }
    const offerNow = async (): Promise<Json | undefined> => (await offers())[0];

    it("the offer's total changes, and the day reads the offer's number", async () => {
      const id = await onSale();
      invalidateNamespace.mockClear();

      const r = await setQuantity(MANAGER, id, { quantity: 5 });

      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({
        state: 'published',
        quantity: 5,
        offer: { status: 'active', totalQuantity: 5 },
      });
      expect(await offerNow()).toMatchObject({ totalQuantity: 5, status: OfferStatus.ACTIVE });
      expect(((await today()).data as Json[])[0]).toMatchObject({ quantity: 5 });
      // The lists copy the bags left: they move with the new number.
      expect(invalidateNamespace).toHaveBeenCalled();
    });

    it('bags customers booked do not block it, unlike an edit of the offer', async () => {
      const id = await onSale(3);

      const r = await setQuantity(OWNER, id, { quantity: 10 });

      expect(r.data).toMatchObject({
        quantity: 10,
        offer: { status: 'active', totalQuantity: 10, reservedQuantity: 3 },
      });
    });

    it('never below the bags booked or collected; exactly those sells it out; more puts it back on sale', async () => {
      const id = await onSale(2, 1);
      const before = await snapshot();

      expect(refusal(await setQuantity(OWNER, id, { quantity: 2 }))).toEqual({
        status: 400,
        code: 'OFFER_QUANTITY_BELOW_COMMITTED',
      });
      expect(await snapshot()).toEqual(before);

      expect((await setQuantity(OWNER, id, { quantity: 3 })).data).toMatchObject({
        offer: { status: 'sold_out', totalQuantity: 3 },
      });
      expect((await setQuantity(OWNER, id, { quantity: 4 })).data).toMatchObject({
        offer: { status: 'active', totalQuantity: 4 },
      });
    });

    it('a paused offer takes a new number and stays paused', async () => {
      const id = await onSale(1);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { status: OfferStatus.PAUSED, pause: { scope: 'offer', at: new Date(), by: owner } },
      } as never);

      const r = await setQuantity(OWNER, id, { quantity: 6 });

      expect(r.data).toMatchObject({ offer: { status: 'paused', totalQuantity: 6 } });
    });

    it('an offer whose own window has passed is not put back on sale nor sold out by a number', async () => {
      // The offer's end was moved before the bag's pickup end (an edit of the offer).
      const id = await onSale(0, 8);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { status: OfferStatus.SOLD_OUT, availableUntil: tunis('18:30') },
      } as never);
      clockAt('19:00');
      const before = await snapshot();

      expect(refusal(await setQuantity(OWNER, id, { quantity: 10 }))).toEqual({
        status: 400,
        code: 'OFFER_WINDOW_PASSED',
      });
      expect(await snapshot()).toEqual(before);
    });

    it('after the pickup ends the number no longer changes', async () => {
      const id = await onSale();
      clockAt('21:00');
      const before = await snapshot();

      expect(refusal(await setQuantity(OWNER, id, { quantity: 3 }))).toEqual({
        status: 400,
        code: 'DAILY_BAG_WINDOW_OVER',
      });
      expect(await snapshot()).toEqual(before);
    });

    it('a booking landing between the check and the write is judged again', async () => {
      const id = await onSale();
      // The new number was judged on no booking; six bags are booked before it is written.
      const steps = offersService as unknown as {
        assertMayManage: (...args: never[]) => Promise<void>;
      };
      const assertMayManage = steps.assertMayManage.bind(offersService);
      jest.spyOn(steps, 'assertMayManage').mockImplementationOnce(async (...args) => {
        await assertMayManage(...args);
        await offerModel.collection.updateOne({ listingId: id }, {
          $set: { reservedQuantity: 6 },
        } as never);
      });

      expect(refusal(await setQuantity(OWNER, id, { quantity: 5 }))).toEqual({
        status: 400,
        code: 'OFFER_QUANTITY_BELOW_COMMITTED',
      });
      expect(await offerNow()).toMatchObject({ totalQuantity: 8, reservedQuantity: 6 });
    });

    it('a status change landing between the check and the write sends the shop back to decide again', async () => {
      const id = await onSale();
      // The new number was judged on the offer on sale; the shop pauses it before the write.
      const steps = offersService as unknown as {
        assertMayManage: (...args: never[]) => Promise<void>;
      };
      const assertMayManage = steps.assertMayManage.bind(offersService);
      jest.spyOn(steps, 'assertMayManage').mockImplementationOnce(async (...args) => {
        await assertMayManage(...args);
        await offerModel.collection.updateOne({ listingId: id }, {
          $set: {
            status: OfferStatus.PAUSED,
            pause: { scope: 'offer', at: new Date(), by: owner },
          },
        } as never);
      });

      expect(refusal(await setQuantity(OWNER, id, { quantity: 5 }))).toEqual({
        status: 409,
        code: 'OFFER_CHANGED',
      });
      expect(await offerNow()).toMatchObject({ totalQuantity: 8, status: OfferStatus.PAUSED });
    });

    it('the number it already has changes nothing, however often it is sent', async () => {
      const id = await onSale(2);

      for (let i = 0; i < 2; i += 1) {
        const r = await setQuantity(OWNER, id, { quantity: 8 });
        expect(r.status).toBe(200);
        expect(r.data).toMatchObject({
          quantity: 8,
          offer: { status: 'active', totalQuantity: 8, reservedQuantity: 2 },
        });
      }
    });

    it.each<[string, Json]>([
      ['zero', { quantity: 0 }],
      ['over 1000', { quantity: 1001 }],
      ['a fraction', { quantity: 2.5 }],
      ['nothing', {}],
    ])('a number of %s is refused on sale too; nothing changes', async (_label, body) => {
      const id = await onSale();
      const before = await snapshot();

      expect(refusal(await setQuantity(OWNER, id, body))).toEqual({
        status: 400,
        code: 'VALIDATION_FAILED',
      });
      expect(await snapshot()).toEqual(before);
    });

    it.each(STRANGERS)('%s cannot change it; nothing changes', async (_label, who, expected) => {
      const id = await onSale();
      const before = await snapshot();

      expect(refusal(await setQuantity(who, id, { quantity: 3 }))).toEqual(expected);
      expect(await snapshot()).toEqual(before);
    });

    it('the offers service itself refuses a merchant who does not run the shop', async () => {
      // The route refuses them before (`loadForStaff`); this is the service's own check.
      await onSale();
      const offerId = String((await offerNow())?.['_id']);

      await expect(
        offersService.setListingOfferTotal(offerId, 3, OTHER_MERCHANT),
      ).rejects.toMatchObject({ status: 403, response: { code: 'OFFER_NOT_YOURS' } });
      expect(await offerNow()).toMatchObject({ totalQuantity: 8 });
    });

    it.each<[string, OfferStatus]>([
      ['suspended by an administrator stays suspended', OfferStatus.SUSPENDED],
      ['cancelled by the shop is not put back on sale', OfferStatus.CANCELLED],
    ])('an offer %s, whatever the number', async (_label, status) => {
      const id = await onSale(0, 2);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { status },
      } as never);

      for (const quantity of [2, 9]) {
        const r = await setQuantity(OWNER, id, { quantity });
        expect(r.status).toBe(200);
        expect(r.data).toMatchObject({ offer: { status, totalQuantity: quantity } });
      }
      expect(await offerNow()).toMatchObject({ status, totalQuantity: 9 });
    });

    it('an offer that is gone answers OFFER_NOT_FOUND; the day is left as it is', async () => {
      const id = await onSale();
      await offerModel.collection.deleteOne({ listingId: id });
      const before = await snapshot();

      expect(refusal(await setQuantity(OWNER, id, { quantity: 3 }))).toEqual({
        status: 404,
        code: 'OFFER_NOT_FOUND',
      });
      expect(await snapshot()).toEqual(before);
    });

    it('only an offer a listing made takes a number this way; any other reads as not found', async () => {
      const id = await onSale();
      const offerId = String((await offerNow())?.['_id']);
      await offerModel.collection.updateOne({ listingId: id }, {
        $unset: { listingId: '' },
      } as never);

      await expect(offersService.setListingOfferTotal(offerId, 3, OWNER)).rejects.toMatchObject({
        status: 404,
        response: { code: 'OFFER_NOT_FOUND' },
      });
      expect(await offerNow()).toMatchObject({ totalQuantity: 8 });
    });
  });

  // ─── Publishing ───────────────────────────────────────────────────────────

  describe('putting the bags on sale', () => {
    it('a Yes at 19:40 puts them on sale at once, until the pickup ends (acceptance 3)', async () => {
      const id = await bag();
      clockAt('19:40');

      const r = await publish(OWNER, id);

      expect(r.status).toBe(200);
      const [offer] = await offers();
      expect(r.data).toEqual({
        listingId: id.toHexString(),
        name: 'Panier du soir',
        image: PHOTO,
        date: TODAY,
        state: 'published',
        quantity: 8,
        autoPublish: false,
        saleTime: '18:30',
        pickupWindow: { start: '19:00', end: '21:00' },
        offer: {
          id: String(offer?.['_id']),
          status: 'active',
          totalQuantity: 8,
          reservedQuantity: 0,
          soldQuantity: 0,
        },
      });
      expect(offer).toMatchObject({
        listingId: id,
        availabilityDate: TODAY,
        establishmentId: shop,
        merchantId: owner,
        type: 'surprise_bag',
        status: OfferStatus.ACTIVE,
        isActive: true,
        title: 'Panier du soir',
        description: 'Viennoiseries et pains invendus de la journee.',
        categories: ['bakery', 'breakfast'],
        images: [PHOTO],
        pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
        totalQuantity: 8,
        reservedQuantity: 0,
        soldQuantity: 0,
        pickupTimeSlots: [expect.objectContaining({ startTime: '19:00', endTime: '21:00' })],
        availableFrom: tunis('19:40'),
        availableUntil: tunis('21:00'),
        publishedAt: tunis('19:40'),
        isPickupToday: true,
      });
      expect(await days()).toEqual([
        expect.objectContaining({ listingId: id, date: TODAY, offerId: offer?.['_id'] }),
      ]);
      // A publication like any other: the lists move, the owner's streak counts it.
      expect(invalidateNamespace).toHaveBeenCalled();
      expect(recordListing).toHaveBeenCalledWith(owner.toHexString());
    });

    it('before the sale time too: the shop says the bags are packed', async () => {
      const id = await bag();
      clockAt('09:00');

      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect((await offers())[0]?.['availableFrom']).toEqual(tunis('09:00'));
    });

    it("the shop's location manager publishes; the offer and the streak are the owner's", async () => {
      const id = await bag();

      expect(stateOf(await publish(MANAGER, id))).toBe('published');
      expect((await offers())[0]).toMatchObject({ merchantId: owner });
      expect(recordListing).toHaveBeenCalledWith(owner.toHexString());
    });

    it('a day the week leaves off can still be published, with that day’s number', async () => {
      const id = await bag({ weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } });

      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect((await offers())[0]?.['totalQuantity']).toBe(5);
    });

    it('a pickup that ends at midnight is on sale until midnight', async () => {
      const id = await bag({ pickupWindow: { start: '22:00', end: '00:00' }, saleTime: '21:30' });
      clockAt('23:59');

      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect((await offers())[0]?.['availableUntil']).toEqual(tunis('00:00', '2026-12-03'));
    });

    it('a bag with no photo goes on sale with none', async () => {
      const id = await bag({ image: undefined });

      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect((await offers())[0]?.['images']).toEqual([]);
    });

    it('nothing after the pickup ends; one minute before, it still publishes (acceptance 7)', async () => {
      const late = await bag();
      clockAt('21:00');

      expect(refusal(await publish(OWNER, late))).toEqual({
        status: 400,
        code: 'DAILY_BAG_WINDOW_OVER',
      });
      expect(await offers()).toEqual([]);
      expect(await days()).toEqual([]);

      clockAt('20:59');
      expect(stateOf(await publish(OWNER, late))).toBe('published');
    });

    it.each<[string, Json, string]>([
      ['switched off', { status: 'inactive' }, 'DAILY_BAG_SWITCHED_OFF'],
      ['still being set up', { status: 'setup_needed', pricing: null }, 'DAILY_BAG_SETUP_NEEDED'],
      // Only a write outside the service stores this; the day still refuses it (acceptance 14).
      [
        'active with a promise for another price',
        { valuePromise: { originalPrice: 15, acceptedAt: new Date(), acceptedBy: owner } },
        'DAILY_BAG_VALUE_PROMISE',
      ],
      ['active with no promise', { valuePromise: null }, 'DAILY_BAG_VALUE_PROMISE'],
    ])('a bag %s never goes on sale and nothing is written', async (_label, listing, code) => {
      const id = await bag(listing);

      expect(refusal(await publish(OWNER, id))).toEqual({ status: 400, code });
      expect(await offers()).toEqual([]);
      expect(await days()).toEqual([]);
    });

    describe('a shop not allowed to sell (acceptance 8)', () => {
      it.each<[string, Json, string]>([
        [
          'waiting for approval',
          { status: EstablishmentStatus.PENDING },
          'ESTABLISHMENT_PENDING_APPROVAL',
        ],
        [
          'suspended by the platform',
          { status: EstablishmentStatus.SUSPENDED },
          'ESTABLISHMENT_SUSPENDED',
        ],
        [
          'whose paid period ended',
          { subscriptionExpiresAt: new Date('2026-12-01T00:00:00.000Z') },
          'TRIAL_EXPIRED',
        ],
        ['that paused its orders', { ordersPause: { at: new Date(), by: owner } }, 'SHOP_PAUSED'],
      ])(
        '%s: the day reads failed with the reason, and no offer exists',
        async (_label, change, code) => {
          await establishmentModel.collection.updateOne({ _id: shop }, { $set: change } as never);
          const id = await bag();

          expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code });

          expect(await offers()).toEqual([]);
          const row = ((await today()).data as Json[])[0];
          expect(row).toMatchObject({
            state: 'failed',
            failure: { code, at: tunis('18:00').toISOString() },
          });
          expect(recordListing).not.toHaveBeenCalled();
        },
      );

      it('once the shop may sell again, Retry publishes and the failure is gone', async () => {
        await establishmentModel.collection.updateOne({ _id: shop }, {
          $set: { ordersPause: { at: new Date(), by: owner } },
        } as never);
        const id = await bag();
        await setQuantity(OWNER, id, { quantity: 4 });
        await publish(OWNER, id);

        await establishmentModel.collection.updateOne({ _id: shop }, {
          $unset: { ordersPause: '' },
        } as never);
        const r = await publish(MANAGER, id);

        expect(r.data).toMatchObject({ state: 'published', quantity: 4 });
        expect(r.data).not.toHaveProperty('failure');
        expect(await days()).toEqual([expect.not.objectContaining({ failure: expect.anything() })]);
        expect(await offers()).toHaveLength(1);
      });

      it('a failed day can still be paused, and its quantity changed', async () => {
        await establishmentModel.collection.updateOne({ _id: shop }, {
          $set: { status: EstablishmentStatus.PENDING },
        } as never);
        const id = await bag();
        await publish(OWNER, id);

        expect((await setQuantity(OWNER, id, { quantity: 2 })).data).toMatchObject({
          state: 'failed',
          quantity: 2,
        });
        expect(stateOf(await pause(OWNER, id))).toBe('paused');
      });
    });

    describe('one offer per bag per day (acceptance 9)', () => {
      it('a publication after success answers the day as it is, and makes no second offer', async () => {
        const id = await bag();
        const first = await publish(OWNER, id);
        recordListing.mockClear();

        const again = await publish(MANAGER, id);

        expect(again.status).toBe(200);
        expect(again.data).toEqual(first.data);
        expect(await offers()).toHaveLength(1);
        expect(recordListing).not.toHaveBeenCalled();
      });

      it('a double tap and a second worker at once: one offer, both told it is on sale', async () => {
        const id = await bag();

        const replies = await Promise.all([
          publish(OWNER, id),
          publish(OWNER, id),
          publish(MANAGER, id),
        ]);

        expect(replies.map(r => r.status)).toEqual([200, 200, 200]);
        const stored = await offers();
        expect(stored).toHaveLength(1);
        for (const r of replies) {
          expect(r.data).toMatchObject({
            state: 'published',
            offer: { id: String(stored[0]?.['_id']) },
          });
        }
        expect(await days()).toHaveLength(1);
        expect(recordListing).toHaveBeenCalledTimes(1);
      });

      it('a pause judged before the bags went on sale is not written over them', async () => {
        const id = await bag();
        // The pause has judged the day open; the publication commits before it writes.
        const steps = dailyBags as unknown as { ensureDay: (...args: never[]) => Promise<void> };
        const ensureDay = steps.ensureDay.bind(dailyBags);
        jest.spyOn(steps, 'ensureDay').mockImplementationOnce(async (...args) => {
          expect(stateOf(await publish(OWNER, id))).toBe('published');
          await ensureDay(...args);
        });

        expect(refusal(await pause(MANAGER, id))).toEqual({
          status: 400,
          code: 'DAILY_BAG_ALREADY_PUBLISHED',
        });
        const [day] = await days();
        expect(day?.['skipped']).not.toBe(true);
        expect(day?.['offerId']).toEqual((await offers())[0]?.['_id']);
      });

      it('a publication and a pause at once: either the bags are on sale or the day is paused, never both', async () => {
        const id = await bag();

        await Promise.all([publish(OWNER, id), pause(MANAGER, id)]);

        const [day] = await days();
        const stored = await offers();
        if (stored.length === 1) {
          expect(day).toMatchObject({ offerId: stored[0]?.['_id'] });
          expect(day?.['skipped']).not.toBe(true);
        } else {
          expect(stored).toEqual([]);
          expect(day).toMatchObject({ skipped: true });
          expect(day).not.toHaveProperty('offerId');
        }
      });
    });
  });

  // ─── The feature switch ───────────────────────────────────────────────────

  it('with the feature off every route refuses, and nothing is written', async () => {
    const id = await bag();
    flags = {};

    for (const r of [
      await today(),
      await setQuantity(OWNER, id, { quantity: 3 }),
      await pause(OWNER, id),
      await resume(OWNER, id),
      await publish(OWNER, id),
    ]) {
      expect(refusal(r)).toEqual({ status: 403, code: 'DAILY_BAGS_UNAVAILABLE' });
    }
    expect(await days()).toEqual([]);
    expect(await offers()).toEqual([]);
  });
});
