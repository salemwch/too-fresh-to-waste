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
 * does not match never publishes; a GET writes nothing. And the engineer's
 * note of 2026-12-01: a cancelled day goes back on sale as the same offer,
 * every publication, cancellation and reopening is recorded, and each bag
 * has its own day.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/daily-bags
 */
import { DAY_FAILURE_CODES, PUBLISH_GATE_ERROR_CODES, UserRole } from '@foodwaste/shared';
import {
  HttpException,
  type CanActivate,
  type ExecutionContext,
  type INestApplication,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { DateTime } from 'luxon';
import mongoose, { Connection, Model, Types, mongo } from 'mongoose';

import { assertFetchContract } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentManagementController } from '../../admin/controllers/establishment-management.controller';
import { AdminAction } from '../../admin/interfaces/admin-analytics.interface';
import { AdminAuditLog, AdminAuditLogSchema } from '../../admin/schemas/admin-audit-log.schema';
import { AdminAuditService } from '../../admin/services/admin-audit.service';
import { EstablishmentManagementService } from '../../admin/services/establishment-management.service';
import { OfferManagementService } from '../../admin/services/offer-management.service';
import { FeatureFlag } from '../../app-config/feature-flags';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { appError, type ErrorCode } from '../../common/errors';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { UpdateOfferDto } from '../../offers/DTO/update-offer.dto';
import { OffersController } from '../../offers/offers.controller';
import { OffersService } from '../../offers/offers.service';
import {
  ListingOfferEvent,
  ListingOfferEventSchema,
  type ListingOfferEventDocument,
} from '../../offers/schemas/listing-offer-event.schema';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import { BagListingsController } from '../bag-listings.controller';
import { BagListingsService } from '../bag-listings.service';
import { DailyBagsController } from '../daily-bags.controller';
import { DailyBagsService } from '../daily-bags.service';
import { ShopPauseService } from '../shop-pause.service';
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
import type { StoredBagListing } from '../bag-listings.service';
import { WEEKDAYS } from '../utils/bag-listing-setup.util';
import { shopMoment } from '../utils/day-plan.util';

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
/** The photo `PUT /bag-listings/:id/image` stores (the storage double answers it). */
const NEW_PHOTO = 'https://img.test/bags/panier-v2.webp';

describe("Today's Surprise Bags (real MongoDB, HTTP)", () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let listingModel: Model<BagListingDocument>;
  let dayModel: Model<DailyAvailabilityDocument>;
  let eventModel: Model<ListingOfferEventDocument>;
  let auditModel: Model<AdminAuditLog>;
  let offerManagement: OfferManagementService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  let flags: Record<string, string> = {};
  let dailyBags: DailyBagsService;
  let offersService: OffersService;
  let shopPause: ShopPauseService;
  const recordListing = jest.fn().mockResolvedValue(undefined);
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);
  /** The storage behind `PUT /bag-listings/:id/image`: answers the new photo's URL. */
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
      // No buffering: the connection is open before any test runs, and the
      // tests move `Date`. Mongoose reads its connection as disconnected
      // when `Date.now()` is two heartbeat intervals past the last heartbeat
      // it stamped (the `readyState` getter), which a frozen clock on another
      // day, or real time after a heartbeat stamped at the frozen time, always
      // is. Buffered, every command then waited for a reconnect that never
      // comes (no event fires) and failed after 10 s, from whichever test
      // ran once the first heartbeat landed: the whole file failed, a block
      // alone passed. Unbuffered, a command goes to the driver, whose own
      // monitoring keeps real time.
      bufferCommands: false,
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
    eventModel = connection.model(
      ListingOfferEvent.name,
      ListingOfferEventSchema,
    ) as unknown as Model<ListingOfferEventDocument>;
    auditModel = connection.model(AdminAuditLog.name, AdminAuditLogSchema);

    // A transaction cannot create a collection: every one it writes exists first.
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
      eventModel,
      auditModel,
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
      listingEventModel: eventModel,
      dayModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger: noop(),
    });

    shopPause = Object.create(ShopPauseService.prototype) as ShopPauseService;
    Object.assign(shopPause, { establishmentModel, establishmentsService, offersService });

    // The photo route shows a new photo on today's offer (`OffersService.showListingPhoto`).
    Object.assign(listings, { offersService });

    dailyBags = Object.create(DailyBagsService.prototype) as DailyBagsService;
    Object.assign(dailyBags, {
      dayModel,
      bagListingModel: listingModel,
      offerModel,
      listings,
      offersService,
    });

    const auditService = Object.create(AdminAuditService.prototype) as AdminAuditService;
    Object.assign(auditService, { auditLogModel: auditModel, logger: noop() });
    const management = Object.create(
      EstablishmentManagementService.prototype,
    ) as EstablishmentManagementService;
    Object.assign(management, { establishmentModel, auditService, logger: noop() });
    offerManagement = Object.create(OfferManagementService.prototype) as OfferManagementService;
    Object.assign(offerManagement, { offerModel, auditService, offersService, logger: noop() });

    const moduleRef = await Test.createTestingModule({
      controllers: [
        DailyBagsController,
        EstablishmentManagementController,
        OffersController,
        BagListingsController,
      ],
      providers: [
        { provide: DailyBagsService, useValue: dailyBags },
        { provide: BagListingsService, useValue: listings },
        { provide: EstablishmentManagementService, useValue: management },
        // The offer's own pause and resume, which a day on sale lists (`pauseSale`, `resumeSale`).
        { provide: OffersService, useValue: offersService },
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
    uploadFiles.mockReset().mockResolvedValue([{ downloadURL: NEW_PHOTO }]);
    for (const m of [
      offerModel,
      establishmentModel,
      listingModel,
      dayModel,
      eventModel,
      auditModel,
    ]) {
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
    method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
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

  /** Every record of a listing's offer, oldest first (the clock is frozen, so by id). */
  const events = async (): Promise<Json[]> =>
    (await eventModel.collection.find({}).sort({ _id: 1 }).toArray()) as unknown as Json[];
  const typesOf = async (): Promise<unknown[]> => (await events()).map(event => event['type']);

  /** Collections a refused or read-only call must leave as they were. */
  async function snapshot(): Promise<Json> {
    return {
      days: await days(),
      offers: await offers(),
      listings: await listingModel.collection.find({}).sort({ _id: 1 }).toArray(),
      events: await events(),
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
          actions: ['publish', 'quantity', 'pause'],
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

    it('an offer cancelled by the shop is not put back on sale, whatever the number', async () => {
      const id = await onSale(0, 2);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { status: OfferStatus.CANCELLED },
      } as never);

      for (const quantity of [2, 9]) {
        const r = await setQuantity(OWNER, id, { quantity });
        expect(r.status).toBe(200);
        expect(r.data).toMatchObject({
          offer: { status: OfferStatus.CANCELLED, totalQuantity: quantity },
        });
      }
      expect(await offerNow()).toMatchObject({
        status: OfferStatus.CANCELLED,
        totalQuantity: 9,
      });
    });

    it.each<[string, Json, { status: number; code: string }]>([
      [
        'suspended by an administrator: only an administrator acts on it',
        { status: OfferStatus.SUSPENDED },
        { status: 403, code: 'OFFER_SUSPENDED' },
      ],
      [
        'marked expired: it is over',
        { status: OfferStatus.EXPIRED },
        { status: 400, code: 'OFFER_WINDOW_PASSED' },
      ],
    ])('an offer %s takes no new number; nothing changes', async (_label, fields, expected) => {
      const id = await onSale(0, 2);
      await offerModel.collection.updateOne({ listingId: id }, { $set: fields } as never);
      const before = await snapshot();

      for (const quantity of [2, 9]) {
        expect(refusal(await setQuantity(OWNER, id, { quantity }))).toEqual(expected);
      }
      expect(await snapshot()).toEqual(before);
    });

    it('an offer that is gone (removed from the database): the day lets go of it and takes the number', async () => {
      const id = await onSale();
      await offerModel.collection.deleteOne({ listingId: id });

      const r = await setQuantity(OWNER, id, { quantity: 3 });

      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ state: 'adjusted', quantity: 3 });
      expect(r.data).not.toHaveProperty('offer');
      expect((await days())[0]).toMatchObject({ quantity: 3 });
      expect((await days())[0]).not.toHaveProperty('offerId');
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
    it('a Publish read at 20:59 that writes after the pickup ended: 400 DAILY_BAG_WINDOW_OVER, recorded, nothing on sale', async () => {
      const id = await bag();
      clockAt('20:59');
      const publications = jest.spyOn(offersService, 'publishFromListing');
      // The request is judged at 20:59 (its first read of the bag); its
      // transaction reads the bag again at 21:00.
      const findById = listingModel.findById.bind(listingModel);
      let reads = 0;
      const lateRead = jest.spyOn(listingModel, 'findById').mockImplementation(((
        ...args: never[]
      ) => {
        reads += 1;
        if (reads === 2) {
          clockAt('21:00');
        }
        return (findById as (...a: never[]) => unknown)(...args);
      }) as never);

      expect(refusal(await publish(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_WINDOW_OVER',
      });

      expect(publications).not.toHaveBeenCalled();
      expect(await offers()).toEqual([]);
      const [day] = await days();
      expect(day?.['failure']).toMatchObject({ code: 'DAILY_BAG_WINDOW_OVER' });
      expect(day).not.toHaveProperty('offerId');
      lateRead.mockRestore();
      publications.mockRestore();
    });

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
        actions: ['quantity', 'pauseSale'],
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

      describe('the failure holds only a code the shop is told (DAY_FAILURE_CODES)', () => {
        /** The publication itself refusing with `code`, as an `HttpException` of `status`. */
        const publicationRefuses = (code: string, status: number): void => {
          jest
            .spyOn(offersService, 'publishFromListing')
            .mockRejectedValueOnce(new HttpException(appError(code as ErrorCode), status));
        };

        it.each([...PUBLISH_GATE_ERROR_CODES])(
          'a publish gate refusal %s is recorded as itself',
          async code => {
            const id = await bag();
            publicationRefuses(code, 403);

            expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code });

            const row = ((await today()).data as Json[])[0];
            expect(row).toMatchObject({ state: 'failed', failure: { code } });
            expect(DAY_FAILURE_CODES).toContain(code);
          },
        );

        // Codes the publication can answer that the shop cannot act on today:
        // the caller is told the refusal, the day keeps the publication's failure.
        it.each<[string, number]>([
          ['OFFER_SLOT_ORDER', 400],
          ['OFFER_DISCOUNT_OUT_OF_RANGE', 400],
          ['OFFER_NOT_YOURS', 403],
          ['FORBIDDEN', 403],
          ['ESTABLISHMENT_NOT_FOUND', 404],
          ['OFFER_CHANGED', 409],
        ])(
          '%s (%i) is answered, and recorded as DAILY_BAG_PUBLISH_FAILED',
          async (code, status) => {
            const id = await bag();
            publicationRefuses(code, status);

            expect(refusal(await publish(OWNER, id))).toEqual({ status, code });

            expect(await offers()).toEqual([]);
            const row = ((await today()).data as Json[])[0];
            expect(row).toMatchObject({
              state: 'failed',
              failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
            });
            expect(DAY_FAILURE_CODES).not.toContain(code);
          },
        );

        // The database holds the list too (`DayFailure.code`'s enum), on a
        // new day and on every write of a failure (`recordFailure`).
        it.each([...DAY_FAILURE_CODES])('the database takes %s', async code => {
          await expect(
            dayModel.create({
              listingId: await bag(),
              establishmentId: shop,
              date: TODAY,
              failure: { code, at: new Date() },
            }),
          ).resolves.toBeDefined();
        });

        it('the database refuses a day whose failure holds any other code', async () => {
          const id = await bag();

          await expect(
            dayModel.create({
              listingId: id,
              establishmentId: shop,
              date: TODAY,
              failure: { code: 'OFFER_SLOT_ORDER', at: new Date() },
            }),
          ).rejects.toThrow(/failure\.code/);
          expect(await days()).toEqual([]);
        });

        it('a failure written with any other code is refused, and the day keeps none', async () => {
          const id = await bag();
          const listing = await listingModel.findById(id).lean<StoredBagListing>().exec();

          await expect(
            dailyBags.refuseOnSchedule(
              listing as StoredBagListing,
              shopMoment(new Date()),
              // Not a ScheduledRefusal: the type refuses it, the database must too.
              'OFFER_SLOT_ORDER' as never,
            ),
          ).rejects.toThrow(/failure\.code/);
          expect(await days()).toEqual([
            expect.not.objectContaining({ failure: expect.anything() }),
          ]);
        });

        it('a refusal with no code is recorded as DAILY_BAG_PUBLISH_FAILED', async () => {
          const id = await bag();
          jest
            .spyOn(offersService, 'publishFromListing')
            .mockRejectedValueOnce(new HttpException('Bad Request', 400));

          expect((await publish(OWNER, id)).status).toBe(400);

          expect(((await today()).data as Json[])[0]).toMatchObject({
            state: 'failed',
            failure: { code: 'DAILY_BAG_PUBLISH_FAILED' },
          });
        });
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
        expect(await typesOf()).toEqual(['published']);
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

  // ─── Cancelled, then back on sale ─────────────────────────────────────────

  describe('cancelled, then back on sale the same day (engineer note, 2026-12-01)', () => {
    /** The bag's first offer today, deleted or not. */
    const offerOf = async (listingId: Types.ObjectId): Promise<Json | null> =>
      (await offerModel.collection.findOne({ listingId }, { sort: { _id: 1 } })) as Json | null;
    /** The bag's live offer today: the one its day may point at. */
    const liveOfferOf = async (listingId: Types.ObjectId): Promise<Json | null> =>
      (await offerModel.collection.findOne({ listingId, isDeleted: false })) as Json | null;
    const offerById = async (offerId: string): Promise<Json | null> =>
      (await offerModel.collection.findOne({ _id: new Types.ObjectId(offerId) })) as Json | null;
    const shopNow = async (): Promise<Json | null> =>
      (await establishmentModel.collection.findOne({ _id: shop })) as Json | null;
    const offerIdOf = async (listingId: Types.ObjectId): Promise<string> =>
      String((await offerOf(listingId))?.['_id']);
    const rowOf = async (listingId: Types.ObjectId): Promise<Json | undefined> =>
      ((await today()).data as Json[]).find(row => row['listingId'] === listingId.toHexString());

    /** The shop cancels today's offer on the offer's own route (`PATCH /offers/:id/status`). */
    const cancel = async (who: Caller, listingId: Types.ObjectId): Promise<void> => {
      await offersService.updateStatus(await offerIdOf(listingId), OfferStatus.CANCELLED, who);
    };

    /** Today's bags put on sale, then cancelled, by the owner. */
    async function cancelledDay(): Promise<Types.ObjectId> {
      const id = await bag();
      expect(stateOf(await publish(OWNER, id))).toBe('published');
      await cancel(OWNER, id);
      return id;
    }

    /** Today's bags on sale, with `sold` of them collected. */
    async function onSaleWith(sold: number): Promise<Types.ObjectId> {
      const id = await bag();
      expect(stateOf(await publish(OWNER, id))).toBe('published');
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { soldQuantity: sold },
      } as never);
      return id;
    }

    /** Today's offer of `id` made into one made by hand: no listing, no day naming it, no record. */
    async function madeByHand(id: Types.ObjectId): Promise<string> {
      const offerId = await offerIdOf(id);
      await offerModel.collection.updateOne({ listingId: id }, {
        $unset: { listingId: '', availabilityDate: '' },
      } as never);
      await dayModel.collection.updateOne({ listingId: id }, {
        $unset: { offerId: '' },
      } as never);
      await eventModel.collection.deleteMany({});
      return offerId;
    }

    /**
     * What must hold after every scenario, read back from the database: one
     * day per bag per day and one live offer per bag per day; each day's
     * offer is that bag's live offer for that day, each live offer has
     * exactly one day and a deleted one none; each record names an offer of
     * its bag, shop and day, and each offer has one publication record; no
     * count below zero or above the total, and an offer on sale has a bag
     * left; nothing on sale in a paused shop.
     */
    async function assertConsistent(): Promise<void> {
      const storedDays = await days();
      const listingOffers = (await offers()).filter(offer => offer['listingId']);
      const live = listingOffers.filter(offer => offer['isDeleted'] !== true);
      const recorded = await events();
      const key = (...parts: unknown[]): string => parts.map(String).join(' ');

      expect(new Set(storedDays.map(d => key(d['listingId'], d['date']))).size).toBe(
        storedDays.length,
      );
      expect(new Set(live.map(o => key(o['listingId'], o['availabilityDate']))).size).toBe(
        live.length,
      );
      const liveById = new Map(live.map(offer => [String(offer['_id']), offer]));
      for (const day of storedDays.filter(d => d['offerId'])) {
        expect(liveById.get(String(day['offerId']))).toMatchObject({
          listingId: day['listingId'],
          availabilityDate: day['date'],
        });
      }
      const offerById = new Map(listingOffers.map(offer => [String(offer['_id']), offer]));
      for (const offer of listingOffers) {
        const id = String(offer['_id']);
        expect(storedDays.filter(d => String(d['offerId']) === id)).toHaveLength(
          offer['isDeleted'] === true ? 0 : 1,
        );
        expect(
          recorded.filter(e => String(e['offerId']) === id && e['type'] === 'published'),
        ).toHaveLength(1);
        const total = Number(offer['totalQuantity']);
        const reserved = Number(offer['reservedQuantity'] ?? 0);
        const sold = Number(offer['soldQuantity'] ?? 0);
        expect(Math.min(reserved, sold)).toBeGreaterThanOrEqual(0);
        expect(reserved + sold).toBeLessThanOrEqual(total);
        if (offer['status'] === OfferStatus.ACTIVE) {
          expect(total).toBeGreaterThan(reserved + sold);
        }
      }
      for (const event of recorded) {
        expect(offerById.get(String(event['offerId']))).toMatchObject({
          listingId: event['listingId'],
          establishmentId: event['establishmentId'],
          availabilityDate: event['date'],
        });
      }
      const pausedShops = await establishmentModel.collection
        .find({ ordersPause: { $type: 'object' } })
        .toArray();
      for (const paused of pausedShops) {
        expect(
          await offerModel.collection.countDocuments({
            establishmentId: paused._id,
            status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] },
          }),
        ).toBe(0);
      }
    }

    afterEach(async () => {
      await assertConsistent();
    });

    it('the shop cancels today’s offer: the day reads cancelled, with the offer as it is', async () => {
      const id = await cancelledDay();

      expect(await rowOf(id)).toMatchObject({
        state: 'cancelled',
        quantity: 8,
        offer: { status: 'cancelled', totalQuantity: 8 },
      });
    });

    it('Put on sale again reopens the same offer: no second offer or day, the counts as they were', async () => {
      const id = await onSaleWith(2);
      const offerId = await offerIdOf(id);
      await cancel(OWNER, id);
      recordListing.mockClear();
      invalidateNamespace.mockClear();

      const r = await publish(MANAGER, id);

      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({
        state: 'published',
        quantity: 8,
        offer: {
          id: offerId,
          status: 'active',
          totalQuantity: 8,
          reservedQuantity: 0,
          soldQuantity: 2,
        },
      });
      expect(await offers()).toHaveLength(1);
      expect(await days()).toHaveLength(1);
      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE, isActive: true });
      // Customers see it again at once; the shop's day counts for the owner's streak.
      expect(invalidateNamespace).toHaveBeenCalled();
      expect(recordListing).toHaveBeenCalledWith(owner.toHexString());
    });

    it('cancelled and reopened again and again: one offer, one day, each step recorded once', async () => {
      const id = await bag();
      await publish(OWNER, id);
      const offerId = new Types.ObjectId(await offerIdOf(id));

      await cancel(OWNER, id);
      await publish(MANAGER, id);
      await cancel(MANAGER, id);
      await publish(OWNER, id);

      expect(await offers()).toHaveLength(1);
      expect(await days()).toHaveLength(1);
      const recorded = await events();
      expect(recorded.map(e => [e['type'], e['from'], String(e['by']), e['role']])).toEqual([
        ['published', undefined, owner.toHexString(), UserRole.MERCHANT],
        ['cancelled', OfferStatus.ACTIVE, owner.toHexString(), UserRole.MERCHANT],
        ['reopened', OfferStatus.CANCELLED, manager.toHexString(), UserRole.LOCATION_MANAGER],
        ['cancelled', OfferStatus.ACTIVE, manager.toHexString(), UserRole.LOCATION_MANAGER],
        ['reopened', OfferStatus.CANCELLED, owner.toHexString(), UserRole.MERCHANT],
      ]);
      for (const event of recorded) {
        expect(event).toMatchObject({
          offerId,
          listingId: id,
          establishmentId: shop,
          date: TODAY,
          at: tunis('18:00'),
        });
      }
    });

    it('the offer’s own routes reopen and cancel it too, recorded the same', async () => {
      const id = await cancelledDay();
      const offerId = await offerIdOf(id);
      const cancelled: UpdateOfferDto = { status: OfferStatus.CANCELLED };
      const active: UpdateOfferDto = { status: OfferStatus.ACTIVE };

      await offersService.updateStatus(offerId, OfferStatus.ACTIVE, OWNER);
      expect(await rowOf(id)).toMatchObject({ state: 'published' });
      await offersService.update(offerId, cancelled, OWNER.userId, OWNER.role);
      expect(await rowOf(id)).toMatchObject({ state: 'cancelled' });
      await offersService.update(offerId, active, OWNER.userId, OWNER.role);

      expect(await offers()).toHaveLength(1);
      expect(await typesOf()).toEqual([
        'published',
        'cancelled',
        'reopened',
        'cancelled',
        'reopened',
      ]);
    });

    it('a cancelled day has nothing on sale to pause or resume; nothing changes', async () => {
      const id = await cancelledDay();
      const before = await snapshot();

      for (const r of [await pause(OWNER, id), await resume(OWNER, id)]) {
        expect(refusal(r)).toEqual({ status: 400, code: 'DAILY_BAG_CANCELLED' });
      }
      expect(await snapshot()).toEqual(before);
    });

    it.each(STRANGERS)(
      '%s cannot put it back on sale; nothing changes',
      async (_label, who, expected) => {
        const id = await cancelledDay();
        const before = await snapshot();

        expect(refusal(await publish(who, id))).toEqual(expected);
        expect(await snapshot()).toEqual(before);
      },
    );

    it('after the pickup ends a cancelled day stays cancelled, on either route', async () => {
      const id = await cancelledDay();
      const offerId = await offerIdOf(id);
      clockAt('21:00');
      const before = await snapshot();

      expect(refusal(await publish(OWNER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_WINDOW_OVER',
      });
      await expect(
        offersService.updateStatus(offerId, OfferStatus.ACTIVE, OWNER),
      ).rejects.toMatchObject({ status: 400, response: { code: 'OFFER_WINDOW_PASSED' } });
      expect(await snapshot()).toEqual(before);
    });

    it('an offer whose own window has passed is not reopened, even when the bag now ends later', async () => {
      const id = await cancelledDay();
      // The offer keeps the pickup it went on sale with (until 21:00).
      await listingModel.collection.updateOne({ _id: id }, {
        $set: { pickupWindow: { start: '19:00', end: '23:00' } },
      } as never);
      clockAt('21:30');
      const before = await snapshot();

      expect(refusal(await publish(OWNER, id))).toEqual({
        status: 400,
        code: 'OFFER_WINDOW_PASSED',
      });
      expect(await snapshot()).toEqual(before);
    });

    it('an expired offer is not put back on sale: the day answers as it is', async () => {
      const id = await bag();
      await publish(OWNER, id);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { status: OfferStatus.EXPIRED },
      } as never);
      const before = await snapshot();

      const r = await publish(OWNER, id);

      expect(r.status).toBe(200);
      expect(r.data).toMatchObject({ state: 'published', offer: { status: 'expired' } });
      expect(await snapshot()).toEqual(before);
    });

    it('a shop that paused its orders cannot reopen; the offer stays cancelled', async () => {
      const id = await cancelledDay();
      await establishmentModel.collection.updateOne({ _id: shop }, {
        $set: { ordersPause: { at: new Date(), by: owner } },
      } as never);
      const before = await snapshot();

      expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code: 'SHOP_PAUSED' });
      expect(await snapshot()).toEqual(before);
    });

    it('the shop’s pause, an offer’s own pause and a cancel stay apart', async () => {
      const ownPause = await bag();
      const cancelledBefore = await bag();
      const cancelledDuring = await bag();
      const onSale = await bag();
      for (const id of [ownPause, cancelledBefore, cancelledDuring, onSale]) {
        expect(stateOf(await publish(OWNER, id))).toBe('published');
      }
      await offersService.pauseOffer(await offerIdOf(ownPause), OWNER);
      await cancel(OWNER, cancelledBefore);

      await shopPause.pause(shop.toHexString(), OWNER);
      for (const id of [cancelledDuring, onSale]) {
        expect(await offerOf(id)).toMatchObject({
          status: OfferStatus.PAUSED,
          pause: { scope: 'shop' },
        });
      }
      await cancel(MANAGER, cancelledDuring);
      expect(refusal(await publish(OWNER, cancelledBefore))).toEqual({
        status: 403,
        code: 'SHOP_PAUSED',
      });
      await shopPause.resume(shop.toHexString(), OWNER);

      expect(await offerOf(ownPause)).toMatchObject({
        status: OfferStatus.PAUSED,
        pause: { scope: 'offer' },
      });
      expect(await offerOf(onSale)).toMatchObject({ status: OfferStatus.ACTIVE });
      for (const id of [cancelledBefore, cancelledDuring]) {
        expect(await offerOf(id)).toMatchObject({ status: OfferStatus.CANCELLED });
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE });
      }
      const cancels = (await events()).filter(event => event['type'] === 'cancelled');
      expect(cancels.map(event => [String(event['listingId']), event['from']])).toEqual([
        [cancelledBefore.toHexString(), OfferStatus.ACTIVE],
        [cancelledDuring.toHexString(), OfferStatus.PAUSED],
      ]);
    });

    it('with every bag sold it is not reopened; a higher number first, then it goes back on sale', async () => {
      const id = await onSaleWith(8);
      await cancel(OWNER, id);
      const before = await snapshot();

      expect(refusal(await publish(OWNER, id))).toEqual({
        status: 400,
        code: 'OFFER_NO_BAGS_LEFT',
      });
      expect(await snapshot()).toEqual(before);

      expect((await setQuantity(OWNER, id, { quantity: 10 })).data).toMatchObject({
        state: 'cancelled',
        quantity: 10,
      });
      expect((await publish(OWNER, id)).data).toMatchObject({
        state: 'published',
        offer: { status: 'active', totalQuantity: 10, soldQuantity: 8 },
      });
      expect(await typesOf()).toEqual(['published', 'cancelled', 'reopened']);
    });

    it('bags customers booked keep it on sale: the cancel is refused, nothing recorded', async () => {
      const id = await bag();
      await publish(OWNER, id);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { reservedQuantity: 2 },
      } as never);
      const before = await snapshot();

      await expect(cancel(OWNER, id)).rejects.toMatchObject({
        status: 400,
        response: { code: 'OFFER_HAS_RESERVATIONS' },
      });
      expect(await snapshot()).toEqual(before);
    });

    it('two reopenings at once: back on sale once, recorded once, both told it is on sale', async () => {
      const id = await cancelledDay();
      // The first has judged the offer cancelled; the second reopens it before the first writes.
      const judge = offersService as unknown as {
        assertMayManage: (...args: never[]) => Promise<void>;
      };
      const assertMayManage = judge.assertMayManage.bind(offersService);
      let second: Reply | undefined;
      jest.spyOn(judge, 'assertMayManage').mockImplementationOnce(async (...args) => {
        await assertMayManage(...args);
        second = await publish(MANAGER, id);
      });

      const first = await publish(OWNER, id);

      for (const r of [first, second]) {
        expect(r?.status).toBe(200);
        expect(r?.data).toMatchObject({ state: 'published', offer: { status: 'active' } });
      }
      expect(await offers()).toHaveLength(1);
      expect(await typesOf()).toEqual(['published', 'cancelled', 'reopened']);
    });

    it('a reopening that loses to another change is not hidden: the shop is told why', async () => {
      const id = await cancelledDay();
      // Judged cancelled; an administrator suspends it before the write.
      const judge = offersService as unknown as {
        assertMayManage: (...args: never[]) => Promise<void>;
      };
      const assertMayManage = judge.assertMayManage.bind(offersService);
      jest.spyOn(judge, 'assertMayManage').mockImplementationOnce(async (...args) => {
        await assertMayManage(...args);
        await offerModel.collection.updateOne({ listingId: id }, {
          $set: { status: OfferStatus.SUSPENDED },
        } as never);
      });

      expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code: 'OFFER_SUSPENDED' });
      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.SUSPENDED });
      expect(await typesOf()).toEqual(['published', 'cancelled']);
    });

    describe('a shop pause at the same moment: never on sale in a paused shop', () => {
      /** Runs `between` once, right after the publish gate judged the shop open. */
      function afterTheGate(between: () => Promise<void>): jest.SpyInstance {
        const steps = offersService as unknown as {
          publishGate: (...args: never[]) => Promise<unknown>;
        };
        const publishGate = steps.publishGate.bind(offersService);
        return jest.spyOn(steps, 'publishGate').mockImplementationOnce(async (...args) => {
          const shopJudged = await publishGate(...args);
          await between();
          return shopJudged;
        });
      }

      it('a pause committed after the publication judged the shop open: its transaction retries and finds the shop paused', async () => {
        const id = await bag();
        const gate = afterTheGate(async () => {
          await shopPause.pause(shop.toHexString(), MANAGER);
        });

        expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code: 'SHOP_PAUSED' });

        // Judged twice: the first attempt conflicted with the pause and was retried.
        expect(gate).toHaveBeenCalledTimes(2);
        expect(await offers()).toEqual([]);
        expect(((await days())[0] as Json)['failure']).toMatchObject({ code: 'SHOP_PAUSED' });
        expect(await events()).toEqual([]);
      });

      it('a pause committed after a reopening judged the shop open: it stays cancelled', async () => {
        const id = await cancelledDay();
        afterTheGate(async () => {
          await shopPause.pause(shop.toHexString(), MANAGER);
        });

        expect(refusal(await publish(OWNER, id))).toEqual({ status: 403, code: 'SHOP_PAUSED' });

        expect(await offerOf(id)).toMatchObject({ status: OfferStatus.CANCELLED });
        expect(await typesOf()).toEqual(['published', 'cancelled']);
      });

      it('a pause landing while the bags go on sale waits for them, then pauses them too', async () => {
        const id = await bag();
        // Inside the publication's transaction, once it has claimed the shop:
        // the pause starts then and must not finish before the publication commits.
        let pausing: Promise<unknown> | undefined;
        const create = eventModel.create.bind(eventModel);
        jest.spyOn(eventModel, 'create').mockImplementationOnce((async (...args: never[]) => {
          pausing = shopPause.pause(shop.toHexString(), MANAGER);
          const written: unknown = await (create as (...a: never[]) => Promise<unknown>)(...args);
          return written;
        }) as never);

        expect(stateOf(await publish(OWNER, id))).toBe('published');
        await pausing;

        expect(await offerOf(id)).toMatchObject({
          status: OfferStatus.PAUSED,
          pause: { scope: 'shop' },
        });
        expect(await typesOf()).toEqual(['published']);
      });
    });

    describe('customers reserving the bags put back on sale', () => {
      it('many reservations at once sell exactly the bags left, never more', async () => {
        const id = await onSaleWith(5);
        await cancel(OWNER, id);
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        const offerId = await offerIdOf(id);

        const results = await Promise.allSettled(
          Array.from({ length: 6 }, async () => {
            const reserved = await offersService.reserveQuantity(offerId, 1);
            return reserved;
          }),
        );

        expect(results.filter(r => r.status === 'fulfilled')).toHaveLength(3);
        // The last bag sells it out in the same transaction, so every
        // reservation that finds no bag finds it no longer on sale.
        for (const r of results.filter(r => r.status === 'rejected')) {
          expect((r as PromiseRejectedResult).reason).toMatchObject({
            status: 400,
            response: { code: 'OFFER_NOT_ACTIVE' },
          });
        }
        expect(await offerOf(id)).toMatchObject({
          status: OfferStatus.SOLD_OUT,
          totalQuantity: 8,
          reservedQuantity: 3,
          soldQuantity: 5,
        });
      });

      it('nobody reserves a cancelled day’s bags; reopened, they can', async () => {
        const id = await cancelledDay();
        const offerId = await offerIdOf(id);

        await expect(offersService.reserveQuantity(offerId, 1)).rejects.toMatchObject({
          status: 400,
          response: { code: 'OFFER_NOT_ACTIVE' },
        });
        expect(await offerOf(id)).toMatchObject({ reservedQuantity: 0 });

        await publish(OWNER, id);
        await offersService.reserveQuantity(offerId, 2);
        expect(await offerOf(id)).toMatchObject({
          status: OfferStatus.ACTIVE,
          reservedQuantity: 2,
        });
      });
    });

    it('a reopening that loses to a reopening then an unpublish is told the offer changed', async () => {
      const id = await cancelledDay();
      const offerId = await offerIdOf(id);
      // Judged cancelled; before the write, the manager reopens it and takes it back to draft.
      const judge = offersService as unknown as {
        assertMayManage: (...args: never[]) => Promise<void>;
      };
      const assertMayManage = judge.assertMayManage.bind(offersService);
      jest.spyOn(judge, 'assertMayManage').mockImplementationOnce(async (...args) => {
        await assertMayManage(...args);
        await offersService.updateStatus(offerId, OfferStatus.ACTIVE, MANAGER);
        await offersService.updateStatus(offerId, OfferStatus.DRAFT, MANAGER);
      });

      expect(refusal(await publish(OWNER, id))).toEqual({ status: 409, code: 'OFFER_CHANGED' });
      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.DRAFT });
      expect(await typesOf()).toEqual(['published', 'cancelled', 'reopened']);
    });

    it('a cancel is written with its record or not at all', async () => {
      const id = await bag();
      await publish(OWNER, id);
      jest.spyOn(eventModel, 'create').mockRejectedValueOnce(new Error('write failed'));

      await expect(cancel(OWNER, id)).rejects.toThrow('write failed');

      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE });
      expect(await typesOf()).toEqual(['published']);
    });

    it.each<[string, OfferStatus]>([
      ['a cancel', OfferStatus.CANCELLED],
      ['a reopening', OfferStatus.ACTIVE],
    ])('%s whose transaction runs again after a write conflict is recorded once', async (_, to) => {
      const id = to === OfferStatus.ACTIVE ? await cancelledDay() : await bag();
      if (to === OfferStatus.CANCELLED) {
        await publish(OWNER, id);
      }
      const offerId = await offerIdOf(id);
      const before = await typesOf();
      // The record is written, then the transaction meets a write conflict:
      // MongoDB aborts it and the driver runs the whole write again.
      const create = eventModel.create.bind(eventModel);
      const spy = jest.spyOn(eventModel, 'create').mockImplementationOnce((async (
        ...args: never[]
      ) => {
        await (create as (...a: never[]) => Promise<unknown>)(...args);
        throw new mongo.MongoServerError({
          message: 'WriteConflict',
          code: 112,
          errorLabels: ['TransientTransactionError'],
        });
      }) as never);

      await offersService.updateStatus(offerId, to, OWNER);

      expect(spy).toHaveBeenCalledTimes(2);
      expect(await offerOf(id)).toMatchObject({ status: to });
      expect(await typesOf()).toEqual([
        ...before,
        to === OfferStatus.ACTIVE ? 'reopened' : 'cancelled',
      ]);
    });

    it('a publication whose transaction runs again after a write conflict is recorded once', async () => {
      const id = await bag();
      // The offer and its record are written, then the transaction meets a
      // write conflict: MongoDB aborts it and the driver runs it again.
      const create = eventModel.create.bind(eventModel);
      const spy = jest.spyOn(eventModel, 'create').mockImplementationOnce((async (
        ...args: never[]
      ) => {
        await (create as (...a: never[]) => Promise<unknown>)(...args);
        throw new mongo.MongoServerError({
          message: 'WriteConflict',
          code: 112,
          errorLabels: ['TransientTransactionError'],
        });
      }) as never);

      expect(stateOf(await publish(OWNER, id))).toBe('published');

      expect(spy).toHaveBeenCalledTimes(2);
      expect(await offers()).toHaveLength(1);
      // The record names the offer that was kept, not the one rolled back.
      expect(await events()).toEqual([
        expect.objectContaining({ type: 'published', offerId: (await offers())[0]?.['_id'] }),
      ]);
    });

    it('a pause judged before the bags went on sale and were cancelled is told they were cancelled', async () => {
      const id = await bag();
      // The pause has judged the day open; before it writes, the bags go on sale and are cancelled.
      const steps = dailyBags as unknown as { ensureDay: (...args: never[]) => Promise<void> };
      const ensureDay = steps.ensureDay.bind(dailyBags);
      jest.spyOn(steps, 'ensureDay').mockImplementationOnce(async (...args) => {
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        await cancel(OWNER, id);
        await ensureDay(...args);
      });

      expect(refusal(await pause(MANAGER, id))).toEqual({
        status: 400,
        code: 'DAILY_BAG_CANCELLED',
      });
      const [day] = await days();
      expect(day?.['skipped']).not.toBe(true);
      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.CANCELLED });
    });

    it('an offer taken back to draft and put on sale again is not a reopening', async () => {
      const id = await bag();
      await publish(OWNER, id);
      const offerId = await offerIdOf(id);

      await offersService.updateStatus(offerId, OfferStatus.DRAFT, OWNER);
      await offersService.updateStatus(offerId, OfferStatus.ACTIVE, OWNER);

      expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE });
      expect(await typesOf()).toEqual(['published']);
    });

    it('a publication is written with its record or not at all', async () => {
      const id = await bag();
      jest.spyOn(eventModel, 'create').mockRejectedValueOnce(new Error('write failed'));

      expect((await publish(OWNER, id)).status).toBe(500);

      expect(await offers()).toEqual([]);
      expect((await days())[0]).not.toHaveProperty('offerId');
      expect(await events()).toEqual([]);
    });

    it('an offer made by hand records nothing', async () => {
      const id = await bag();
      await publish(OWNER, id);
      const offerId = await madeByHand(id);

      await offersService.updateStatus(offerId, OfferStatus.CANCELLED, OWNER);
      await offersService.updateStatus(offerId, OfferStatus.ACTIVE, OWNER);

      expect(await events()).toEqual([]);
    });

    it('a second publication record for one offer is refused by the database', async () => {
      const id = await bag();
      await publish(OWNER, id);
      const [published] = await events();

      await expect(
        eventModel.collection.insertOne({ ...published, _id: new Types.ObjectId() } as never),
      ).rejects.toMatchObject({ code: 11000 });
    });

    it('each bag has its own day and offer: published at once, changed and cancelled apart', async () => {
      const first = await bag();
      const second = await bag({ name: 'Panier sucre du soir' });

      const replies = await Promise.all([publish(OWNER, first), publish(MANAGER, second)]);

      expect(replies.map(stateOf)).toEqual(['published', 'published']);
      expect(await offers()).toHaveLength(2);
      expect(await days()).toHaveLength(2);
      await setQuantity(OWNER, first, { quantity: 3 });
      await cancel(OWNER, first);
      expect(await rowOf(first)).toMatchObject({ state: 'cancelled', quantity: 3 });
      expect(await rowOf(second)).toMatchObject({ state: 'published', quantity: 8 });
      expect(await offerOf(second)).toMatchObject({ status: OfferStatus.ACTIVE, totalQuantity: 8 });
      expect(
        (await events()).map(e => `${String(e['listingId'])} ${String(e['type'])}`).sort(),
      ).toEqual(
        [
          `${first.toHexString()} cancelled`,
          `${first.toHexString()} published`,
          `${second.toHexString()} published`,
        ].sort(),
      );
    });

    describe('deleting today’s offer', () => {
      const ADMIN = as(UserRole.ADMIN);
      const remove = async (who: Caller, offerId: string): Promise<void> => {
        await offersService.remove(
          offerId,
          who.userId,
          who.role,
          undefined,
          who.assignedEstablishmentId,
        );
      };

      it.each<[string, Caller, boolean]>([
        ['the owner, on sale', OWNER, false],
        ['the owner, cancelled', OWNER, true],
        ['the location manager, on sale', MANAGER, false],
        ['the location manager, cancelled', MANAGER, true],
        ['an administrator, on sale', ADMIN, false],
        ['an administrator, cancelled', ADMIN, true],
      ])(
        '%s: only that offer goes; the day lets go of it and Publish puts a new offer on sale',
        async (_label, who, cancelFirst) => {
          const id = await bag();
          await publish(OWNER, id);
          if (cancelFirst) {
            await cancel(OWNER, id);
          }
          const deleted = await offerIdOf(id);
          const before = await typesOf();

          await remove(who, deleted);

          expect(await offerById(deleted)).toMatchObject({
            isDeleted: true,
            status: OfferStatus.CANCELLED,
          });
          expect((await days())[0]).not.toHaveProperty('offerId');
          expect(await rowOf(id)).toMatchObject({ state: 'planned', quantity: 8 });
          expect((await events()).at(-1)).toMatchObject({
            type: 'deleted',
            offerId: new Types.ObjectId(deleted),
            from: cancelFirst ? OfferStatus.CANCELLED : OfferStatus.ACTIVE,
            by: new Types.ObjectId(who.userId),
            role: who.role,
          });
          // A deletion is not a cancel: the shop is not stopped.
          expect(await shopNow()).not.toHaveProperty('publishingStop');

          expect(stateOf(await publish(OWNER, id))).toBe('published');
          const replacement = await liveOfferOf(id);
          expect(String(replacement?.['_id'])).not.toBe(deleted);
          expect(replacement).toMatchObject({
            status: OfferStatus.ACTIVE,
            totalQuantity: 8,
            reservedQuantity: 0,
            soldQuantity: 0,
          });
          expect(String((await days())[0]?.['offerId'])).toBe(String(replacement?.['_id']));
          expect(await typesOf()).toEqual([...before, 'deleted', 'published']);
          // One live offer per bag per day still holds: a second Publish answers as it is.
          expect(stateOf(await publish(MANAGER, id))).toBe('published');
          expect(await offers()).toHaveLength(2);
        },
      );

      it('a day whose offer is gone without letting go of it reads as not on sale; Publish puts a new one on sale', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const gone = await offerIdOf(id);
        // Deleted by a write that did not let go of the day (older data, or by hand).
        await offerModel.collection.updateOne(
          { _id: new Types.ObjectId(gone) },
          { $set: { isDeleted: true, deletedAt: new Date(), status: OfferStatus.CANCELLED } },
        );

        const row = await rowOf(id);
        expect(row).toMatchObject({ state: 'planned', quantity: 8 });
        expect(row).not.toHaveProperty('offer');
        expect(row?.['actions']).toEqual(['publish', 'quantity', 'pause']);

        const r = await publish(OWNER, id);

        expect(r.status).toBe(200);
        expect(stateOf(r)).toBe('published');
        const replacement = await liveOfferOf(id);
        expect(String(replacement?.['_id'])).not.toBe(gone);
        expect(String((await days())[0]?.['offerId'])).toBe(String(replacement?.['_id']));
        await assertConsistent();
      });

      it('on a day whose offer is gone, today’s quantity and a pause are the day’s again', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const gone = await offerIdOf(id);
        await offerModel.collection.updateOne(
          { _id: new Types.ObjectId(gone) },
          { $set: { isDeleted: true, status: OfferStatus.CANCELLED } },
        );

        const changed = await setQuantity(OWNER, id, { quantity: 3 });
        expect(changed.status).toBe(200);
        expect(changed.data).toMatchObject({ state: 'adjusted', quantity: 3 });
        expect(await offerById(gone)).toMatchObject({ totalQuantity: 8 });

        const paused = await pause(OWNER, id);
        expect(paused.status).toBe(200);
        expect(stateOf(paused)).toBe('paused');
        expect((await days())[0]).not.toHaveProperty('offerId');
      });

      it('the database keeps one live offer per bag per day; a deleted one does not count', async () => {
        const id = await bag();
        await publish(OWNER, id);
        await remove(OWNER, await offerIdOf(id));
        await publish(OWNER, id);
        const replacement = (await liveOfferOf(id)) as Json;

        await expect(
          offerModel.collection.insertOne({ ...replacement, _id: new Types.ObjectId() } as never),
        ).rejects.toMatchObject({ code: 11000 });
        expect(await offers()).toHaveLength(2);
      });

      it('a deletion is written with its day and its record, or not at all', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const offerId = await offerIdOf(id);
        jest.spyOn(eventModel, 'create').mockRejectedValueOnce(new Error('write failed'));

        await expect(remove(OWNER, offerId)).rejects.toThrow('write failed');

        expect(await offerById(offerId)).toMatchObject({
          isDeleted: false,
          status: OfferStatus.ACTIVE,
        });
        expect(String((await days())[0]?.['offerId'])).toBe(offerId);
        expect(await typesOf()).toEqual(['published']);
      });

      it('a deletion whose transaction runs again after a write conflict lets go once and is recorded once', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const offerId = await offerIdOf(id);
        const create = eventModel.create.bind(eventModel);
        const spy = jest.spyOn(eventModel, 'create').mockImplementationOnce((async (
          ...args: never[]
        ) => {
          await (create as (...a: never[]) => Promise<unknown>)(...args);
          throw new mongo.MongoServerError({
            message: 'WriteConflict',
            code: 112,
            errorLabels: ['TransientTransactionError'],
          });
        }) as never);

        await remove(OWNER, offerId);

        expect(spy).toHaveBeenCalledTimes(2);
        expect(await offerById(offerId)).toMatchObject({ isDeleted: true });
        expect((await days())[0]).not.toHaveProperty('offerId');
        expect(await typesOf()).toEqual(['published', 'deleted']);
      });

      it('an administrator does not restore a deleted Surprise Bag offer; nothing changes', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const offerId = await offerIdOf(id);
        await remove(ADMIN, offerId);
        const before = await snapshot();

        await expect(
          offerManagement.restoreOffer(offerId, {
            adminId: ADMIN.userId,
            adminEmail: 'admin@test.tn',
            ipAddress: '127.0.0.1',
            userAgent: 'jest',
          }),
        ).rejects.toMatchObject({
          status: 400,
          // Written for the administrator, not the shop's "publish it from today's bags".
          response: {
            code: 'OFFER_RESTORE_DAILY_BAG',
            message: expect.stringContaining('The shop can put today’s bag on sale again itself'),
          },
        });
        expect(await snapshot()).toEqual(before);
        expect(await auditModel.countDocuments({})).toBe(0);
      });

      it('an offer made by hand is still deleted at any time; nothing is recorded', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const offerId = await madeByHand(id);

        await remove(MANAGER, offerId);

        expect(
          await offerModel.collection.findOne({ _id: new Types.ObjectId(offerId) }),
        ).toMatchObject({ isDeleted: true, status: OfferStatus.CANCELLED });
        expect(await events()).toEqual([]);
      });

      it('once the pickup has ended the shop may delete it too; the day lets go of it', async () => {
        const id = await bag();
        await publish(OWNER, id);
        clockAt('21:00');

        await remove(OWNER, await offerIdOf(id));

        expect(await offerOf(id)).toMatchObject({
          isDeleted: true,
          status: OfferStatus.CANCELLED,
        });
        expect((await days())[0]).not.toHaveProperty('offerId');
        expect(await typesOf()).toEqual(['published', 'deleted']);
      });
    });

    // ─── An administrator's cancel (owner, 2026-12-02) ──────────────────────

    describe('an administrator’s cancel: the shop publishes nothing more today', () => {
      const ADMIN = as(UserRole.ADMIN);
      const NEW_WINDOW = {
        availableFrom: tunis('18:10').toISOString(),
        availableUntil: tunis('21:00').toISOString(),
        pickupTimeSlots: [{ startTime: '19:00', endTime: '21:00', maxOrders: 8 }],
      };
      const REACTIVATION = NEW_WINDOW as never;
      /** A start an hour ago: refused on its own, once the shop may publish. */
      const STARTED_BEFORE = {
        ...NEW_WINDOW,
        availableFrom: tunis('17:00').toISOString(),
      } as never;
      const lift = async (who: Caller, id: Types.ObjectId = shop): Promise<Reply> => {
        const r = await call(
          who,
          'DELETE',
          `/admin/establishments/${id.toHexString()}/publishing-stop`,
        );
        return r;
      };
      const STOPPED = { status: 403, code: 'SHOP_PUBLISHING_STOPPED' };
      const codeOf = async (work: Promise<unknown>): Promise<Json> => {
        const outcome = await work.then(
          () => ({ status: 200, code: undefined }),
          (error: { getStatus?: () => number; getResponse?: () => unknown }) => ({
            status: error.getStatus?.() ?? 500,
            code: (error.getResponse?.() as Json | undefined)?.['code'],
          }),
        );
        return outcome;
      };

      /** Today's bags of `id` on sale, then cancelled by an administrator; the cancelled offer's id. */
      async function stoppedBy(id: Types.ObjectId, who: Caller = ADMIN): Promise<string> {
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        const offerId = await offerIdOf(id);
        await offersService.updateStatus(offerId, OfferStatus.CANCELLED, who);
        return offerId;
      }

      /** An offer of the shop made by hand, as a draft unless `fields` say otherwise. */
      async function handMadeDraft(fields: Record<string, unknown> = {}): Promise<string> {
        const _id = new Types.ObjectId();
        await offerModel.collection.insertOne({
          _id,
          title: 'Panier fait main',
          description: 'Invendus du jour.',
          merchantId: owner,
          establishmentId: shop,
          type: 'surprise_bag',
          status: OfferStatus.DRAFT,
          isActive: false,
          isDeleted: false,
          pricing: {
            originalPrice: 20,
            discountedPrice: 8,
            discountPercentage: 60,
            currency: 'TND',
          },
          totalQuantity: 5,
          soldQuantity: 0,
          reservedQuantity: 0,
          images: [PHOTO],
          pickupTimeSlots: [
            { startTime: '19:00', endTime: '21:00', maxOrders: 5, currentOrders: 0 },
          ],
          availableFrom: tunis('18:00'),
          availableUntil: tunis('21:00'),
          ...fields,
        } as never);
        return _id.toHexString();
      }

      it('the cancel is recorded as theirs and stops the shop for its day', async () => {
        const id = await bag();

        const offerId = await stoppedBy(id);

        expect(await offerOf(id)).toMatchObject({
          status: OfferStatus.CANCELLED,
          isDeleted: false,
        });
        expect(await rowOf(id)).toMatchObject({ state: 'cancelled' });
        expect((await shopNow())?.['publishingStop']).toEqual({
          date: TODAY,
          at: tunis('18:00'),
          by: new Types.ObjectId(ADMIN.userId),
          offerId: new Types.ObjectId(offerId),
        });
        expect((await events())[1]).toMatchObject({
          type: 'cancelled',
          by: new Types.ObjectId(ADMIN.userId),
          role: UserRole.ADMIN,
        });
      });

      it('a cancel through the offer form stops the shop as well', async () => {
        const id = await bag();
        await publish(OWNER, id);
        const offerId = await offerIdOf(id);

        await offersService.update(
          offerId,
          { status: OfferStatus.CANCELLED } as UpdateOfferDto,
          ADMIN.userId,
          ADMIN.role,
        );

        expect((await shopNow())?.['publishingStop']).toMatchObject({ date: TODAY });
      });

      const ON_SALE = { status: OfferStatus.ACTIVE, isActive: true };
      const ENDED = { availableFrom: tunis('15:00'), availableUntil: tunis('17:30') };

      it.each<[string, Record<string, unknown>]>([
        ['on sale', ON_SALE],
        ['on sale from later today', { ...ON_SALE, availableFrom: tunis('19:00') }],
        ['sold out', { status: OfferStatus.SOLD_OUT, soldQuantity: 5 }],
        ['paused by the shop', { status: OfferStatus.PAUSED }],
        ['suspended by moderation', { status: OfferStatus.SUSPENDED }],
      ])(
        'a cancel of an offer made by hand %s, its window open, stops the shop',
        async (_label, fields) => {
          const offerId = await handMadeDraft(fields);

          await offersService.updateStatus(offerId, OfferStatus.CANCELLED, ADMIN);

          expect(await offerModel.findById(offerId).lean()).toMatchObject({
            status: OfferStatus.CANCELLED,
          });
          expect((await shopNow())?.['publishingStop']).toEqual({
            date: TODAY,
            at: tunis('18:00'),
            by: new Types.ObjectId(ADMIN.userId),
            offerId: new Types.ObjectId(offerId),
          });
        },
      );

      it.each<[string, Record<string, unknown>]>([
        ['a draft, never published', {}],
        ['an expired offer', { status: OfferStatus.EXPIRED, ...ENDED }],
        // The sweep expires an offer only past its window; this one holds the status alone.
        ['an offer marked expired, its window still open', { status: OfferStatus.EXPIRED }],
        ['an offer on sale whose window ended', { ...ON_SALE, ...ENDED }],
        ['a sold-out offer whose window ended', { status: OfferStatus.SOLD_OUT, ...ENDED }],
        ['an offer whose window ends this minute', { ...ON_SALE, availableUntil: tunis('18:00') }],
      ])(
        'a cancel of %s takes nothing off sale: it stops nothing, the shop publishes',
        async (_label, fields) => {
          const offerId = await handMadeDraft(fields);
          const id = await bag();

          await offersService.updateStatus(offerId, OfferStatus.CANCELLED, ADMIN);

          expect(await offerModel.findById(offerId).lean()).toMatchObject({
            status: OfferStatus.CANCELLED,
          });
          expect(await shopNow()).not.toHaveProperty('publishingStop');
          expect(stateOf(await publish(OWNER, id))).toBe('published');
        },
      );

      it('a cancel through the offer form of an offer whose window ended stops nothing', async () => {
        const offerId = await handMadeDraft({ ...ON_SALE, ...ENDED });

        await offersService.update(
          offerId,
          { status: OfferStatus.CANCELLED } as UpdateOfferDto,
          ADMIN.userId,
          ADMIN.role,
        );

        expect(await offerModel.findById(offerId).lean()).toMatchObject({
          status: OfferStatus.CANCELLED,
        });
        expect(await shopNow()).not.toHaveProperty('publishingStop');
      });

      it('the shop’s own cancel stops nothing', async () => {
        const first = await bag();
        const second = await bag({ name: 'Panier sucre du soir' });

        await stoppedBy(first, OWNER);

        expect(await shopNow()).not.toHaveProperty('publishingStop');
        expect(stateOf(await publish(OWNER, first))).toBe('published');
        expect(stateOf(await publish(MANAGER, second))).toBe('published');
      });

      it('the same bags are not put back on sale; nothing changes', async () => {
        const id = await bag();
        await stoppedBy(id);
        const before = await snapshot();

        for (const who of [OWNER, MANAGER]) {
          expect(refusal(await publish(who, id))).toEqual(STOPPED);
        }
        expect(await snapshot()).toEqual(before);
      });

      it('another bag is not put on sale: the day records why, and nothing else is written', async () => {
        const id = await bag();
        const other = await bag({ name: 'Panier sucre du soir' });
        await stoppedBy(id);
        const before = await snapshot();

        expect(refusal(await publish(MANAGER, other))).toEqual(STOPPED);

        expect(await offers()).toEqual(before['offers']);
        expect(await events()).toEqual(before['events']);
        const day = (await days()).find(d => String(d['listingId']) === other.toHexString());
        expect(day).toMatchObject({ failure: { code: 'SHOP_PUBLISHING_STOPPED' } });
        expect(day).not.toHaveProperty('offerId');
      });

      it('an offer made by hand is not put on sale by any route, an administrator’s included', async () => {
        await stoppedBy(await bag());
        const draft = await handMadeDraft();
        const cancelled = await handMadeDraft();
        await offerModel.collection.updateOne({ _id: new Types.ObjectId(cancelled) }, {
          $set: { status: OfferStatus.CANCELLED },
        } as never);
        const before = await snapshot();

        expect(await codeOf(offersService.updateStatus(draft, OfferStatus.ACTIVE, OWNER))).toEqual(
          STOPPED,
        );
        expect(
          await codeOf(
            offersService.update(
              draft,
              { status: OfferStatus.ACTIVE } as UpdateOfferDto,
              MANAGER.userId,
              MANAGER.role,
              MANAGER.assignedEstablishmentId,
            ),
          ),
        ).toEqual(STOPPED);
        expect(
          await codeOf(
            offersService.reactivateOffer(cancelled, REACTIVATION, OWNER.userId, OWNER.role),
          ),
        ).toEqual(STOPPED);
        expect(await codeOf(offersService.updateStatus(draft, OfferStatus.ACTIVE, ADMIN))).toEqual(
          STOPPED,
        );
        // The shop is told it is stopped before anything about the form.
        for (const who of [OWNER, ADMIN]) {
          expect(
            await codeOf(
              offersService.reactivateOffer(cancelled, STARTED_BEFORE, who.userId, who.role),
            ),
          ).toEqual(STOPPED);
        }
        expect(await snapshot()).toEqual(before);
      });

      it('an administrator’s other decisions stop nothing: a suspension, a form that keeps a cancel', async () => {
        const suspended = await bag();
        const kept = await bag({ name: 'Panier sucre du soir' });
        expect(stateOf(await publish(OWNER, suspended))).toBe('published');
        await offersService.updateStatus(await offerIdOf(suspended), OfferStatus.SUSPENDED, ADMIN);
        await stoppedBy(kept, OWNER);

        const saved = await codeOf(
          offersService.update(
            await offerIdOf(kept),
            { status: OfferStatus.CANCELLED } as UpdateOfferDto,
            ADMIN.userId,
            ADMIN.role,
          ),
        );

        expect(saved).toEqual({ status: 200, code: undefined });
        expect(await offerOf(suspended)).toMatchObject({ status: OfferStatus.SUSPENDED });
        expect(await shopNow()).not.toHaveProperty('publishingStop');
      });

      it('what is on sale stays on sale, and resuming a pause is not a publication', async () => {
        const stopped = await bag();
        const paused = await bag({ name: 'Panier sucre du soir' });
        const onSale = await bag({ name: 'Panier sale du soir' });
        for (const id of [paused, onSale]) {
          expect(stateOf(await publish(OWNER, id))).toBe('published');
        }
        await offersService.pauseOffer(await offerIdOf(paused), OWNER);
        await stoppedBy(stopped);

        expect(await offerOf(onSale)).toMatchObject({ status: OfferStatus.ACTIVE });
        await offersService.resumeOffer(await offerIdOf(paused), MANAGER);
        expect(await offerOf(paused)).toMatchObject({ status: OfferStatus.ACTIVE });

        await shopPause.pause(shop.toHexString(), OWNER);
        await shopPause.resume(shop.toHexString(), OWNER);
        for (const id of [paused, onSale]) {
          expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE });
        }
        expect(await offerOf(stopped)).toMatchObject({ status: OfferStatus.CANCELLED });
      });

      it('a publication past its gate when the cancel lands is refused; nothing goes on sale', async () => {
        const id = await bag();
        const other = await bag({ name: 'Panier sucre du soir' });
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        const target = await offerIdOf(id);
        const gate = offersService as unknown as {
          publishGate: (...args: never[]) => Promise<unknown>;
        };
        const publishGate = gate.publishGate.bind(offersService);
        jest.spyOn(gate, 'publishGate').mockImplementationOnce(async (...args) => {
          const shopRead = await publishGate(...args);
          await offersService.updateStatus(target, OfferStatus.CANCELLED, ADMIN);
          return shopRead;
        });

        expect(refusal(await publish(MANAGER, other))).toEqual(STOPPED);

        expect(await liveOfferOf(other)).toBeNull();
        expect(await typesOf()).toEqual(['published', 'cancelled']);
      });

      it('an offer made by hand past its gate when the cancel lands stays a draft', async () => {
        const id = await bag();
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        const target = await offerIdOf(id);
        const draft = await handMadeDraft();
        const gate = offersService as unknown as {
          publishGate: (...args: never[]) => Promise<unknown>;
        };
        const publishGate = gate.publishGate.bind(offersService);
        jest.spyOn(gate, 'publishGate').mockImplementationOnce(async (...args) => {
          const shopRead = await publishGate(...args);
          await offersService.updateStatus(target, OfferStatus.CANCELLED, ADMIN);
          return shopRead;
        });

        expect(await codeOf(offersService.updateStatus(draft, OfferStatus.ACTIVE, OWNER))).toEqual(
          STOPPED,
        );
        expect(await offerById(draft)).toMatchObject({ status: OfferStatus.DRAFT });
      });

      it('an administrator lifts it: the shop publishes again at once; the lift is recorded', async () => {
        const id = await bag();
        const offerId = await stoppedBy(id);

        const r = await lift(ADMIN);

        expect(r.status).toBe(200);
        expect(r.data).toEqual({ lifted: true });
        expect(await shopNow()).not.toHaveProperty('publishingStop');
        const audit = await auditModel.find({}).lean();
        expect(audit).toEqual([
          expect.objectContaining({
            action: AdminAction.ESTABLISHMENT_PUBLISHING_STOP_LIFTED,
            adminId: new Types.ObjectId(ADMIN.userId),
            targetType: 'establishment',
            targetId: shop.toHexString(),
            previousValue: expect.objectContaining({ date: TODAY, cancelledOfferId: offerId }),
          }),
        ]);
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        expect(await offerOf(id)).toMatchObject({ status: OfferStatus.ACTIVE });
      });

      /** Today's stop as the shop's detail for administrators sends it (held to the spec). */
      const detailStop = async (): Promise<unknown> => {
        const r = await call(ADMIN, 'GET', `/admin/establishments/${shop.toHexString()}`);
        expect(r.status).toBe(200);
        return (r.data as Json)['publishingStop'];
      };

      it('the shop’s detail for administrators says when, by whom and for which offer; nothing once lifted', async () => {
        const id = await bag();
        const offerId = await stoppedBy(id);
        await offerModel.db
          .collection('users')
          .insertOne({ _id: new Types.ObjectId(ADMIN.userId), email: 'ops@toofreshtowaste.com' });

        expect(await detailStop()).toEqual({
          at: tunis('18:00').toISOString(),
          cancelledOfferId: offerId,
          cancelledOfferTitle: (await offerById(offerId))?.['title'],
          stoppedByEmail: 'ops@toofreshtowaste.com',
        });

        await lift(ADMIN);
        expect(await detailStop()).toBeNull();
      });

      it('the detail still names the cancelled offer once it is deleted', async () => {
        const id = await bag();
        const offerId = await stoppedBy(id);
        const title = (await offerById(offerId))?.['title'];
        expect(title).toEqual(expect.any(String));
        await offersService.remove(offerId, ADMIN.userId, ADMIN.role);

        expect(await offerById(offerId)).toMatchObject({ isDeleted: true });
        // No user row for the administrator. A user row is never removed
        // (domain rules), so this is defensive: the detail says null, not fails.
        await offerModel.db
          .collection('users')
          .deleteOne({ _id: new Types.ObjectId(ADMIN.userId) });
        expect(await detailStop()).toEqual({
          at: tunis('18:00').toISOString(),
          cancelledOfferId: offerId,
          cancelledOfferTitle: title,
          stoppedByEmail: null,
        });
      });

      it('a shop nothing stopped shows no stop in its detail', async () => {
        await bag();

        expect(await detailStop()).toBeNull();
      });

      it('lifting a shop nothing stopped today changes nothing and records nothing', async () => {
        await bag();
        const before = await shopNow();

        const r = await lift(ADMIN);

        expect(r.status).toBe(200);
        expect(r.data).toEqual({ lifted: false });
        expect(await shopNow()).toEqual(before);
        expect(await auditModel.countDocuments({})).toBe(0);
      });

      it.each<[string, Caller, number, string]>([
        ['the owner', OWNER, 403, 'ADMIN_REQUIRED'],
        ['the location manager', MANAGER, 403, 'ADMIN_REQUIRED'],
        ['a moderator', as(UserRole.MODERATOR), 403, 'ADMIN_REQUIRED'],
      ])('%s cannot lift it; it holds', async (_label, who, status, code) => {
        await stoppedBy(await bag());
        const before = await shopNow();

        expect(refusal(await lift(who))).toEqual({ status, code });
        expect(await shopNow()).toEqual(before);
        expect(await auditModel.countDocuments({})).toBe(0);
      });

      it('lifting for a shop that does not exist is 404', async () => {
        expect(refusal(await lift(ADMIN, new Types.ObjectId()))).toEqual({
          status: 404,
          code: 'ESTABLISHMENT_NOT_FOUND',
        });
      });

      it('it ends by itself the next day', async () => {
        const id = await bag();
        await stoppedBy(id);
        const other = await bag({ name: 'Panier sucre du soir' });

        clockAt('18:00', '2026-12-03');

        expect(stateOf(await publish(MANAGER, other))).toBe('published');
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        // Yesterday's stop has nothing left to lift, and the detail shows none.
        expect((await lift(ADMIN)).data).toEqual({ lifted: false });
        expect(await detailStop()).toBeNull();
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

  // ─── What the shop may do now (actions) ───────────────────────────────────

  describe('the actions a bag lists are exactly the ones the server accepts now', () => {
    const ACTIONS = ['publish', 'quantity', 'pause', 'resume', 'pauseSale', 'resumeSale'] as const;
    type Action = (typeof ACTIONS)[number];
    const FREE: Action[] = ['publish', 'quantity', 'pause'];

    /** Today's bags put on sale by the owner, then the offer's fields set as given. */
    const onSaleAs =
      (fields: Json): (() => Promise<Types.ObjectId>) =>
      async () => {
        const id = await bag();
        expect(stateOf(await publish(OWNER, id))).toBe('published');
        await offerModel.collection.updateOne({ listingId: id }, { $set: fields });
        return id;
      };
    /** On sale, cancelled by the owner on the offer's route, then its fields set as given. */
    const cancelledAs =
      (fields: Json): (() => Promise<Types.ObjectId>) =>
      async () => {
        const id = await onSaleAs({})();
        const offer = await offerModel.collection.findOne({ listingId: id });
        await offersService.updateStatus(String(offer?.['_id']), OfferStatus.CANCELLED, OWNER);
        await offerModel.collection.updateOne({ listingId: id }, { $set: fields });
        return id;
      };

    /** A bag made with these fields, as a scenario's setup. */
    const bagWith =
      (fields: Json = {}): (() => Promise<Types.ObjectId>) =>
      async () => {
        const id = await bag(fields);
        return id;
      };

    const SCENARIOS: Array<[string, () => Promise<Types.ObjectId>, Action[]]> = [
      ['planned', bagWith(), FREE],
      [
        'adjusted',
        async () => {
          const id = await bag();
          expect((await setQuantity(OWNER, id, { quantity: 5 })).status).toBe(200);
          return id;
        },
        FREE,
      ],
      [
        'not scheduled',
        bagWith({ weekly: { ...WEEK, wednesday: { enabled: false, quantity: 5 } } }),
        FREE,
      ],
      [
        'paused',
        async () => {
          const id = await bag();
          expect((await pause(OWNER, id)).status).toBe(200);
          return id;
        },
        ['quantity', 'resume'],
      ],
      [
        'failed',
        async () => {
          const id = await bag();
          await dayModel.collection.insertOne({
            listingId: id,
            establishmentId: shop,
            date: TODAY,
            skipped: false,
            failure: { code: 'SHOP_PAUSED', at: new Date() },
          } as never);
          return id;
        },
        FREE,
      ],
      ['on sale', onSaleAs({}), ['quantity', 'pauseSale']],
      [
        'on sale, sold out',
        onSaleAs({ status: OfferStatus.SOLD_OUT, soldQuantity: 8 }),
        ['quantity', 'pauseSale'],
      ],
      [
        'on sale, the offer paused',
        onSaleAs({ status: OfferStatus.PAUSED }),
        ['quantity', 'resumeSale'],
      ],
      ['on sale, the offer suspended', onSaleAs({ status: OfferStatus.SUSPENDED }), []],
      ['on sale, the offer marked expired', onSaleAs({ status: OfferStatus.EXPIRED }), []],
      ['cancelled', cancelledAs({}), ['publish', 'quantity']],
      ['cancelled, every bag collected', cancelledAs({ soldQuantity: 8 }), ['quantity']],
      ['switched off', bagWith({ status: 'inactive' }), []],
      ['to set up', bagWith({ status: 'setup_needed', name: undefined }), []],
    ];

    /**
     * The offer's own route for `pauseSale` / `resumeSale`, on the day's offer
     * (`PATCH /offers/:id/pause`, `/resume`); a day with no offer has none to
     * name, so an id nobody holds stands in for it.
     */
    const onOffer = async (id: Types.ObjectId, route: 'pause' | 'resume'): Promise<Reply> => {
      const offer = await offerModel.collection.findOne({ listingId: id });
      const offerId = (offer?.['_id'] as Types.ObjectId | undefined) ?? new Types.ObjectId();
      const r = await call(OWNER, 'PATCH', `/offers/${offerId.toHexString()}/${route}`);
      return r;
    };

    const perform = async (action: Action, id: Types.ObjectId): Promise<Reply> => {
      const sent =
        action === 'publish'
          ? publish(OWNER, id)
          : action === 'quantity'
            ? setQuantity(OWNER, id, { quantity: 9 })
            : action === 'pause'
              ? pause(OWNER, id)
              : action === 'resume'
                ? resume(OWNER, id)
                : onOffer(id, action === 'pauseSale' ? 'pause' : 'resume');
      const reply = await sent;
      return reply;
    };

    /** The bag's row in today's list. */
    const rowOf = async (id: Types.ObjectId): Promise<Json | undefined> =>
      ((await today()).data as Json[]).find(row => row['listingId'] === id.toHexString());

    const CASES = SCENARIOS.flatMap(([label, setup, listed]) =>
      ACTIONS.map(action => [label, action, setup, listed] as const),
    );

    describe.each([
      ['before the pickup ends', '18:00', true],
      ['once the pickup has ended', '21:00', false],
    ])('%s', (_when, time, open) => {
      it.each(CASES)('%s: %s', async (_label, action, setup, listed) => {
        const id = await setup();
        clockAt(time);
        const row = await rowOf(id);
        const expected = open ? listed : [];
        expect(row?.['actions']).toEqual(expected);
        const before = await snapshot();

        const r = await perform(action, id);

        if (expected.includes(action)) {
          expect(r.status).toBe(200);
        } else if (action === 'publish' && row?.['state'] === 'published') {
          // A second Publish of a day on sale answers it as it is, changing
          // nothing (one offer per bag per day), whatever the time.
          expect(r.status).toBe(200);
          expect(await snapshot()).toEqual(before);
        } else {
          expect(r.status).toBeGreaterThanOrEqual(400);
          expect(r.status).toBeLessThan(500);
          expect(await snapshot()).toEqual(before);
        }
      });
    });
  });

  // ─── The bag's photo on today's offer (owner, 2026-12-06) ─────────────────

  describe("a new photo shows on today's offer at once (owner decision 2026-12-06)", () => {
    /** `PUT /bag-listings/:id/image`, multipart, one small JPEG. */
    async function setPhoto(who: Caller, id: Types.ObjectId): Promise<Reply> {
      caller = who;
      const form = new FormData();
      form.append(
        'image',
        new Blob([new Uint8Array([0xff, 0xd8, 0xff])], { type: 'image/jpeg' }),
        'bag.jpg',
      );
      const path = `/bag-listings/${id.toHexString()}/image`;
      const res = await fetch(`${base}${path}`, { method: 'PUT', body: form });
      if (res.ok) {
        await assertFetchContract('PUT', path, res);
      }
      const json = (await res.json().catch(() => ({}))) as Json;
      return { status: res.status, code: json['code'], data: json['data'] };
    }

    const offerOf = async (listingId: Types.ObjectId): Promise<Json | null> =>
      (await offerModel.collection.findOne({ listingId })) as Json | null;
    const imagesOf = async (listingId: Types.ObjectId): Promise<unknown> =>
      (await offerOf(listingId))?.['images'];
    const listingImage = async (listingId: Types.ObjectId): Promise<unknown> =>
      ((await listingModel.collection.findOne({ _id: listingId })) as Json | null)?.['image'];
    const orders = () => offerModel.db.collection('orders');

    /** Today's bag of `id` on sale, by the owner, with the bag's first photo. */
    async function onSale(id: Types.ObjectId): Promise<void> {
      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect(await imagesOf(id)).toEqual([PHOTO]);
    }

    afterEach(async () => {
      await orders().deleteMany({});
    });

    it('on sale: the offer shows the new photo, the lists are purged, a booked order keeps its own', async () => {
      const id = await bag();
      await onSale(id);
      const offerId = (await offerOf(id))?.['_id'] as Types.ObjectId;
      await offersService.reserveQuantity(String(offerId), 1);
      const order = {
        _id: new Types.ObjectId(),
        orderNumber: 'ORD-PHOTO-1',
        status: 'confirmed',
        items: [{ offerId, offerTitle: 'Panier du soir', quantity: 1, offerImage: PHOTO }],
      };
      await orders().insertOne(order as never);
      invalidateNamespace.mockClear();

      const r = await setPhoto(OWNER, id);

      expect(r.status).toBe(200);
      expect((r.data as Json)['image']).toBe(NEW_PHOTO);
      expect(await listingImage(id)).toBe(NEW_PHOTO);
      expect(await imagesOf(id)).toEqual([NEW_PHOTO]);
      expect(await offerOf(id)).toMatchObject({
        status: OfferStatus.ACTIVE,
        reservedQuantity: 1,
        lastModifiedBy: new Types.ObjectId(OWNER.userId),
      });
      expect(await orders().findOne({ _id: order._id })).toEqual(order);
      expect(invalidateNamespace).toHaveBeenCalled();
      // Today's card shows the bag's photo.
      const row = ((await today()).data as Json[]).find(b => b['listingId'] === id.toHexString());
      expect(row?.['image']).toBe(NEW_PHOTO);
    });

    it.each<[string, (id: Types.ObjectId) => Promise<void>]>([
      [
        'sold out',
        async id => {
          await offerModel.collection.updateOne({ listingId: id }, {
            $set: { status: OfferStatus.SOLD_OUT },
          } as never);
        },
      ],
      [
        'paused with the shop (as a hold or a stop pauses it)',
        async () => {
          await shopPause.pause(shop.toHexString(), OWNER);
        },
      ],
    ])('%s: the offer takes the new photo for when it sells again', async (_label, make) => {
      const id = await bag();
      await onSale(id);
      await make(id);
      const status = (await offerOf(id))?.['status'];
      expect([OfferStatus.SOLD_OUT, OfferStatus.PAUSED]).toContain(status);

      expect((await setPhoto(MANAGER, id)).status).toBe(200);

      expect(await imagesOf(id)).toEqual([NEW_PHOTO]);
      expect((await offerOf(id))?.['status']).toBe(status);
    });

    it('not yet on sale: nothing to change until the publication copies the new photo', async () => {
      const id = await bag();

      expect((await setPhoto(OWNER, id)).status).toBe(200);
      expect(await offers()).toEqual([]);

      expect(stateOf(await publish(OWNER, id))).toBe('published');
      expect(await imagesOf(id)).toEqual([NEW_PHOTO]);
    });

    it("another bag's offer, and the same bag's offer of another day, keep their photo", async () => {
      const id = await bag();
      const other = await bag();
      await onSale(id);
      await onSale(other);
      // A day other than today, written by hand: a pickup ends by midnight,
      // so no other day of a bag is ever on sale today.
      const tomorrow = {
        ...(await offerOf(id)),
        _id: new Types.ObjectId(),
        availabilityDate: '2026-12-03',
        availableUntil: tunis('21:00', '2026-12-03'),
      };
      await offerModel.collection.insertOne(tomorrow as never);

      expect((await setPhoto(OWNER, id)).status).toBe(200);

      expect(await imagesOf(other)).toEqual([PHOTO]);
      expect((await offerModel.collection.findOne({ _id: tomorrow._id }))?.['images']).toEqual([
        PHOTO,
      ]);
      expect(
        (await offerModel.collection.findOne({ listingId: id, availabilityDate: TODAY }))?.[
          'images'
        ],
      ).toEqual([NEW_PHOTO]);
    });

    it.each<[string, OfferStatus]>([
      ['cancelled', OfferStatus.CANCELLED],
      ['back to draft', OfferStatus.DRAFT],
      ['expired', OfferStatus.EXPIRED],
      ['under moderation', OfferStatus.SUSPENDED],
    ])('an offer %s keeps its photo, and the lists are not purged', async (_label, status) => {
      const id = await bag();
      await onSale(id);
      await offerModel.collection.updateOne({ listingId: id }, { $set: { status } } as never);
      invalidateNamespace.mockClear();

      expect((await setPhoto(OWNER, id)).status).toBe(200);

      expect(await imagesOf(id)).toEqual([PHOTO]);
      expect(await listingImage(id)).toBe(NEW_PHOTO);
      expect(invalidateNamespace).not.toHaveBeenCalled();
    });

    it('a deleted offer keeps its photo', async () => {
      const id = await bag();
      await onSale(id);
      await offerModel.collection.updateOne({ listingId: id }, {
        $set: { isDeleted: true },
      } as never);

      expect((await setPhoto(OWNER, id)).status).toBe(200);

      expect(await imagesOf(id)).toEqual([PHOTO]);
    });

    it('once the pickup has ended the offer keeps its photo, even before the expiry sweep', async () => {
      const id = await bag();
      await onSale(id);
      clockAt('21:00');

      expect((await setPhoto(OWNER, id)).status).toBe(200);

      expect((await offerOf(id))?.['status']).toBe(OfferStatus.ACTIVE);
      expect(await imagesOf(id)).toEqual([PHOTO]);
    });

    it('a cancelled day put back on sale shows the photo set while it was cancelled', async () => {
      const id = await bag();
      await onSale(id);
      const offerId = String((await offerOf(id))?.['_id']);
      await offersService.updateStatus(offerId, OfferStatus.CANCELLED, OWNER);
      expect((await setPhoto(OWNER, id)).status).toBe(200);
      expect(await imagesOf(id)).toEqual([PHOTO]);

      expect(stateOf(await publish(OWNER, id))).toBe('published');

      expect(await offerOf(id)).toMatchObject({
        _id: new Types.ObjectId(offerId),
        status: OfferStatus.ACTIVE,
        images: [NEW_PHOTO],
      });
    });

    it('a cancelled day of a bag with no photo goes back on sale as it was', async () => {
      const id = await bag({ image: undefined });
      expect(stateOf(await publish(OWNER, id))).toBe('published');
      const offerId = String((await offerOf(id))?.['_id']);
      await offersService.updateStatus(offerId, OfferStatus.CANCELLED, OWNER);

      expect(stateOf(await publish(OWNER, id))).toBe('published');

      expect(await imagesOf(id)).toEqual([]);
    });

    it.each(STRANGERS)(
      '%s is refused: no upload, the bag and its offer unchanged',
      async (_label, who, expected) => {
        const id = await bag();
        await onSale(id);
        const before = await snapshot();

        expect(refusal(await setPhoto(who, id))).toEqual(expected);

        expect(uploadFiles).not.toHaveBeenCalled();
        expect(await snapshot()).toEqual(before);
      },
    );
  });
});
