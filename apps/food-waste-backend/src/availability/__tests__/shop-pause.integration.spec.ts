/**
 * A shop pausing its orders, over real HTTP against a real MongoDB replica
 * set, through the real `RolesGuard`, exception filter and validation pipe.
 * Order creation runs the real `OrdersService.create` transaction.
 *
 * The shop's owner or its location manager stops taking orders for now: its
 * offers on sale are paused with it (scope `shop`), no offer can be put on
 * sale and every new order is refused, while the orders already placed run
 * their course. Resuming puts back on sale only what the shop pause took off
 * sale and is still in its window, as its stock says; an offer paused by
 * itself stays paused. Administrators never pause or resume a shop: they
 * suspend it, a different stop with a different meaning.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { insertActiveShopOwner } from '../../../test/helpers/active-shop-owner';
import { assertFetchContract } from '../../../test/helpers/api-contract';
import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { EstablishmentsController } from '../../establishments/establishments.controller';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OffersController } from '../../offers/offers.controller';
import { OffersService } from '../../offers/offers.service';
import { publishingDayOf } from '../../offers/utils/publish-gate.util';
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { ShopPauseController } from '../shop-pause.controller';
import { ShopPauseService } from '../shop-pause.service';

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
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const SLOT = { startTime: '17:00', endTime: '18:00' };

describe('Pausing a shop (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let orderModel: Model<OrderDocument>;
  let offers: OffersService;
  let orders: OrdersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  const recordListing = jest.fn().mockResolvedValue(undefined);
  const invalidateNamespace = jest.fn().mockResolvedValue(undefined);
  const dropCached = jest.fn().mockResolvedValue(undefined);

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
  const ADMIN = as(UserRole.ADMIN);
  const MODERATOR = as(UserRole.MODERATOR);
  const CONSUMER = as(UserRole.CONSUMER);

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `shop_pause_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const userModel = connection.model('User', UserSchema);

    // A transaction cannot create a collection: every one it writes exists first.
    for (const m of [
      offerModel,
      establishmentModel,
      orderModel,
      userModel,
    ] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const establishmentsService = Object.create(
      EstablishmentsService.prototype,
    ) as EstablishmentsService;
    Object.assign(establishmentsService, {
      establishmentModel,
      cacheService: { del: dropCached },
      logger: noop(),
    });

    offers = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offers, {
      offerModel,
      establishmentsService,
      cacheService: { invalidateNamespace },
      streakService: { recordListing },
      logger: noop(),
    });

    const shopPause = Object.create(ShopPauseService.prototype) as ShopPauseService;
    Object.assign(shopPause, {
      establishmentModel,
      establishmentsService,
      offersService: offers,
      logger: noop(),
    });

    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      userModel,
      establishmentModel,
      configService: { get: (_key: string, fallback?: unknown) => fallback },
      appLogger: noop(),
      logger: noop(),
      cacheService: createMemoryStatsCache(),
      eventEmitter: { emit: jest.fn() },
      // Side channels, not under test.
      notifyMerchantNewOrder: jest.fn().mockResolvedValue(undefined),
      schedulePickupReminder: jest.fn().mockResolvedValue(undefined),
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [ShopPauseController, OffersController, EstablishmentsController],
      providers: [
        { provide: ShopPauseService, useValue: shopPause },
        { provide: EstablishmentsService, useValue: establishmentsService },
        { provide: OffersService, useValue: offers },
        { provide: SupabaseStorageService, useValue: { uploadFiles: jest.fn() } },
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

  /** A trading shop: approved, paid for 30 more days. */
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
    subscriptionExpiresAt: new Date(Date.now() + 30 * DAY_MS),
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
    recordListing.mockClear();
    invalidateNamespace.mockClear();
    dropCached.mockClear();
    await offerModel.collection.deleteMany({});
    await orderModel.collection.deleteMany({});
    await establishmentModel.collection.deleteMany({});
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(otherShop, otherMerchant),
    ] as never[]);
    // The shop's owner, ACTIVE: order creation refuses a shop whose owner is not.
    await insertActiveShopOwner(connection, owner);
  });

  const published = new Date(Date.now() - 2 * HOUR_MS);

  /** An offer of `shop`, five bags, on sale for four more hours, unless `extra` says otherwise. */
  async function put(status: OfferStatus | string, extra: Json = {}): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await offerModel.collection.insertOne({
      _id,
      title: 'Panier du jour',
      description: 'Invendus du jour.',
      merchantId: owner,
      establishmentId: shop,
      type: 'surprise_bag',
      status,
      isActive: true,
      isDeleted: false,
      pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
      totalQuantity: 5,
      soldQuantity: 0,
      reservedQuantity: 0,
      images: ['https://img.test/old.jpg'],
      pickupTimeSlots: [{ ...SLOT, maxOrders: 5, currentOrders: 0 }],
      availableFrom: new Date(Date.now() - HOUR_MS),
      availableUntil: new Date(Date.now() + 4 * HOUR_MS),
      publishedAt: published,
      ...extra,
    } as never);
    return _id;
  }

  /** Ended an hour ago, its status not yet moved by the expiry job. */
  const PAST_WINDOW = {
    availableFrom: new Date(Date.now() - 5 * HOUR_MS),
    availableUntil: new Date(Date.now() - HOUR_MS),
  };

  async function stored(id: Types.ObjectId): Promise<Json> {
    const doc = (await offerModel.collection.findOne({ _id: id } as never)) as unknown as Json;
    return doc;
  }

  async function storedShop(id: Types.ObjectId = shop): Promise<Json> {
    const doc = (await establishmentModel.collection.findOne({
      _id: id,
    } as never)) as unknown as Json;
    return doc;
  }

  const statusOf = async (id: Types.ObjectId): Promise<unknown> => (await stored(id))['status'];
  const scopeOf = async (id: Types.ObjectId): Promise<unknown> =>
    ((await stored(id))['pause'] as Json | undefined)?.['scope'];

  async function send(who: Caller, path: string, body: Json = {}): Promise<Reply & { data: Json }> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'], data: (json['data'] ?? {}) as Json };
  }

  const pauseShop = async (who: Caller, id: Types.ObjectId = shop) => {
    const r = await send(who, `/establishments/${id.toHexString()}/orders/pause`);
    return r;
  };
  const resumeShop = async (who: Caller, id: Types.ObjectId = shop) => {
    const r = await send(who, `/establishments/${id.toHexString()}/orders/resume`);
    return r;
  };

  const reply = (r: Reply): Reply => ({ status: r.status, code: r.code });
  const OK = { status: 200, code: undefined };

  /** The shop as `PATCH .../orders/pause` leaves it, its offers left as they are. */
  const markPaused = async (id: Types.ObjectId = shop): Promise<void> => {
    await establishmentModel.collection.updateOne({ _id: id }, {
      $set: { ordersPause: { at: new Date(Date.now() - HOUR_MS), by: owner } },
    } as never);
  };

  /** An offer the shop pause took off sale. */
  const pausedWithShop = async (status = OfferStatus.PAUSED, extra: Json = {}) => {
    const id = await put(status, {
      pause: { scope: 'shop', at: new Date(Date.now() - HOUR_MS), by: owner },
      ...extra,
    });
    return id;
  };

  /** An offer paused by itself, before or during the shop pause. */
  const pausedByItself = async (extra: Json = {}) => {
    const id = await put(OfferStatus.PAUSED, {
      pause: { scope: 'offer', at: new Date(Date.now() - 2 * HOUR_MS), by: owner },
      ...extra,
    });
    return id;
  };

  // ─── Customers and their orders ───────────────────────────────────────────

  const customer = async (): Promise<string> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      email: `c-${id.toString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
    });
    return id.toString();
  };

  const orderFor = (offerId: Types.ObjectId): CreateOrderDto =>
    ({
      items: [{ offerId: offerId.toString(), quantity: 1 }],
      establishmentId: shop.toString(),
      pickupTimeSlot: SLOT,
      pickupDate: new Date(Date.now() + 2 * HOUR_MS).toISOString(),
      paymentMethod: 'cash_on_pickup',
    }) as CreateOrderDto;

  /** Places one order for one bag of `offerId`; resolves with the stored order's id. */
  const placeOrder = async (offerId: Types.ObjectId): Promise<Types.ObjectId> => {
    const { order } = await orders.createIdempotent(
      orderFor(offerId),
      await customer(),
      `key-${new Types.ObjectId().toString()}`,
    );
    return order._id;
  };

  /** What a refused call threw: its HTTP status and its code. */
  const refusal = (error: unknown): Reply => {
    const e = error as { getStatus?: () => number; getResponse?: () => unknown };
    const body = e.getResponse?.() as Json | undefined;
    return { status: e.getStatus?.() ?? 500, code: body?.['code'] };
  };

  // ─── Pause ────────────────────────────────────────────────────────────────

  describe('PATCH /establishments/:id/orders/pause', () => {
    it.each([
      ['the owner', OWNER],
      ['the location manager of the shop', MANAGER],
    ])(
      '%s pauses the shop: every offer on sale is paused with it, reservations kept',
      async (_label, who) => {
        const active = await put(OfferStatus.ACTIVE, { reservedQuantity: 2, soldQuantity: 1 });
        const soldOut = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 3, soldQuantity: 2 });

        const r = await pauseShop(who);

        expect(reply(r)).toEqual(OK);
        expect(r.data).toMatchObject({ _id: shop.toHexString(), paused: true, offersChanged: 2 });
        expect((r.data['ordersPause'] as Json)['by']).toBe(who.userId);

        const flag = (await storedShop())['ordersPause'] as Json;
        expect(String(flag['by'])).toBe(who.userId);
        expect(flag['at']).toBeInstanceOf(Date);

        for (const [id, reservedQuantity, soldQuantity] of [
          [active, 2, 1],
          [soldOut, 3, 2],
        ] as const) {
          const after = await stored(id);
          expect({
            status: after['status'],
            scope: (after['pause'] as Json)['scope'],
            by: String((after['pause'] as Json)['by']),
            reservedQuantity: after['reservedQuantity'],
            soldQuantity: after['soldQuantity'],
            isActive: after['isActive'],
            publishedAt: after['publishedAt'],
          }).toEqual({
            status: OfferStatus.PAUSED,
            scope: 'shop',
            by: who.userId,
            reservedQuantity,
            soldQuantity,
            isActive: true,
            publishedAt: published,
          });
        }
        // The discovery lists hold offers on sale, and the shop's own read its flag.
        expect(invalidateNamespace).toHaveBeenCalled();
        expect(dropCached).toHaveBeenCalled();
      },
    );

    it('leaves alone what is not on sale: drafts, ended, cancelled, suspended, past their window, paused by itself, another shop', async () => {
      const untouched = [
        await put(OfferStatus.DRAFT),
        await put(OfferStatus.EXPIRED, PAST_WINDOW),
        await put(OfferStatus.CANCELLED),
        await put(OfferStatus.SUSPENDED),
        await put(OfferStatus.ACTIVE, PAST_WINDOW),
        await pausedByItself(),
        await put(OfferStatus.ACTIVE, { establishmentId: otherShop }),
      ];
      const before = await Promise.all(untouched.map(stored));

      const r = await pauseShop(OWNER);

      expect(reply(r)).toEqual(OK);
      expect(r.data['offersChanged']).toBe(0);
      expect(await Promise.all(untouched.map(stored))).toEqual(before);
    });

    it.each([
      ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
      ['a moderator', MODERATOR, { status: 403, code: 'FORBIDDEN' }],
      ['a customer', CONSUMER, { status: 403, code: 'FORBIDDEN' }],
      ['another merchant', OTHER_MERCHANT, { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' }],
      [
        'the manager of another shop',
        OTHER_MANAGER,
        { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' },
      ],
    ])('%s may not pause it, and nothing changes', async (_label, who, expected) => {
      const offer = await put(OfferStatus.ACTIVE);

      expect(reply(await pauseShop(who))).toEqual(expected);
      expect((await storedShop())['ordersPause']).toBeUndefined();
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it('an unknown shop is 404, a malformed id 400', async () => {
      expect(reply(await pauseShop(OWNER, new Types.ObjectId()))).toEqual({
        status: 404,
        code: 'ESTABLISHMENT_NOT_FOUND',
      });
      expect(reply(await send(OWNER, '/establishments/not-an-id/orders/pause'))).toEqual({
        status: 400,
        code: 'INVALID_ID',
      });
    });

    it('pausing a paused shop is refused and changes nothing', async () => {
      await markPaused();
      const before = (await storedShop())['ordersPause'];

      expect(reply(await pauseShop(OWNER))).toEqual({ status: 400, code: 'SHOP_ALREADY_PAUSED' });
      expect((await storedShop())['ordersPause']).toEqual(before);
    });

    it('two pauses at the same moment: one pauses, the other is told it is already paused', async () => {
      const offer = await put(OfferStatus.ACTIVE);

      const replies = await Promise.all([pauseShop(OWNER), pauseShop(MANAGER)]);

      expect(replies.map(reply).sort((a, b) => a.status - b.status)).toEqual([
        OK,
        { status: 400, code: 'SHOP_ALREADY_PAUSED' },
      ]);
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      expect(await scopeOf(offer)).toBe('shop');
    });
  });

  // ─── While paused ─────────────────────────────────────────────────────────

  describe('while the shop is paused', () => {
    it.each([
      ['the owner', OWNER],
      ['the location manager', MANAGER],
      ['an administrator', ADMIN],
    ])('%s cannot put an offer on sale', async (_label, who) => {
      await markPaused();
      const draft = await put(OfferStatus.DRAFT);

      const byStatus = await send(who, `/offers/${draft.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });
      const byEdit = await send(who, `/offers/${draft.toHexString()}`, {
        status: OfferStatus.ACTIVE,
      });

      expect([reply(byStatus), reply(byEdit)]).toEqual([
        { status: 403, code: 'SHOP_PAUSED' },
        { status: 403, code: 'SHOP_PAUSED' },
      ]);
      expect(await statusOf(draft)).toBe(OfferStatus.DRAFT);
    });

    it('a draft is still prepared: its edit without a status is saved', async () => {
      await markPaused();
      const draft = await put(OfferStatus.DRAFT);

      const r = await send(OWNER, `/offers/${draft.toHexString()}`, { title: 'Panier du soir' });

      expect(reply(r)).toEqual(OK);
      expect((await stored(draft))['title']).toBe('Panier du soir');
    });

    it.each([
      ['paused with the shop', pausedWithShop],
      ['paused by itself', pausedByItself],
    ])('an offer %s cannot be resumed on its own', async (_label, make) => {
      await markPaused();
      const offer = await make();

      expect(reply(await send(OWNER, `/offers/${offer.toHexString()}/resume`))).toEqual({
        status: 403,
        code: 'SHOP_PAUSED',
      });
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });

    it('a new order is refused and nothing is reserved', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      expect(reply(await pauseShop(OWNER))).toEqual(OK);

      const outcome = await placeOrder(offer).catch((e: unknown) => refusal(e));

      expect(outcome).toEqual({ status: 403, code: 'STORE_NOT_TRADING' });
      expect((await stored(offer))['reservedQuantity']).toBe(0);
      expect(await orderModel.countDocuments({})).toBe(0);
    });

    it('a new order is refused even on an offer still on sale: the shop decides, not only the offer status', async () => {
      await markPaused();
      const offer = await put(OfferStatus.ACTIVE);

      const outcome = await placeOrder(offer).catch((e: unknown) => refusal(e));

      expect(outcome).toEqual({ status: 403, code: 'STORE_NOT_TRADING' });
      expect((await stored(offer))['reservedQuantity']).toBe(0);
    });

    it('an order placed before the pause is kept as it was, with its reservation', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      const orderId = await placeOrder(offer);
      const before = await orderModel.collection.findOne({ _id: orderId });
      expect(before).not.toBeNull();

      expect(reply(await pauseShop(OWNER))).toEqual(OK);

      expect(await orderModel.collection.findOne({ _id: orderId })).toEqual(before);
      expect((await stored(offer))['reservedQuantity']).toBe(1);
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });

    it('a store stop leaves its paused offers paused, for the shop to resume once it trades again', async () => {
      await markPaused();
      const withShop = await pausedWithShop();
      const byItself = await pausedByItself();

      await offers.deactivateEstablishmentOffers(shop.toHexString(), 'Suspended by an admin');

      expect([await statusOf(withShop), await statusOf(byItself)]).toEqual([
        OfferStatus.PAUSED,
        OfferStatus.PAUSED,
      ]);
    });
  });

  // ─── Resume ───────────────────────────────────────────────────────────────

  describe('PATCH /establishments/:id/orders/resume', () => {
    it.each([
      ['the owner', OWNER],
      ['the location manager of the shop', MANAGER],
    ])(
      '%s resumes: what the shop pause took off sale goes back as its stock says',
      async (_label, who) => {
        await markPaused();
        const bagsLeft = await pausedWithShop(OfferStatus.PAUSED, { reservedQuantity: 2 });
        const allBooked = await pausedWithShop(OfferStatus.PAUSED, {
          reservedQuantity: 3,
          soldQuantity: 2,
        });

        const r = await resumeShop(who);

        expect(reply(r)).toEqual(OK);
        expect(r.data).toMatchObject({ _id: shop.toHexString(), paused: false, offersChanged: 2 });
        expect(r.data['ordersPause']).toBeUndefined();
        expect((await storedShop())['ordersPause']).toBeUndefined();
        expect([await statusOf(bagsLeft), await statusOf(allBooked)]).toEqual([
          OfferStatus.ACTIVE,
          OfferStatus.SOLD_OUT,
        ]);
        // Not a publication: same date, no streak, still visible.
        const after = await stored(bagsLeft);
        expect([after['publishedAt'], after['isActive'], after['reservedQuantity']]).toEqual([
          published,
          true,
          2,
        ]);
        expect(recordListing).not.toHaveBeenCalled();
        expect(invalidateNamespace).toHaveBeenCalled();
        expect(dropCached).toHaveBeenCalled();
      },
    );

    it('an offer paused by itself stays paused, with its own pause', async () => {
      await markPaused();
      const byItself = await pausedByItself();
      const before = await stored(byItself);

      expect(reply(await resumeShop(OWNER))).toEqual(OK);

      expect(await stored(byItself)).toEqual(before);
    });

    it('an offer past its window is not put back on sale: the expiry job ends it', async () => {
      await markPaused();
      const ended = await pausedWithShop(OfferStatus.PAUSED, PAST_WINDOW);
      const endedAllBooked = await pausedWithShop(OfferStatus.PAUSED, {
        ...PAST_WINDOW,
        reservedQuantity: 5,
      });

      const r = await resumeShop(OWNER);

      expect(reply(r)).toEqual(OK);
      expect(r.data['offersChanged']).toBe(0);
      expect(await statusOf(ended)).toBe(OfferStatus.PAUSED);

      await offers.updateExpiredOffers();
      expect([await statusOf(ended), await statusOf(endedAllBooked)]).toEqual([
        OfferStatus.EXPIRED,
        OfferStatus.SOLD_OUT,
      ]);
    });

    it('takes orders again after a resume', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      expect(reply(await pauseShop(OWNER))).toEqual(OK);
      expect(reply(await resumeShop(OWNER))).toEqual(OK);

      const orderId = await placeOrder(offer);

      expect(await orderModel.countDocuments({ _id: orderId, 'items.offerId': offer })).toBe(1);
      expect((await stored(offer))['reservedQuantity']).toBe(1);
    });

    it('resuming a shop that is not paused is refused', async () => {
      const offer = await put(OfferStatus.ACTIVE);

      expect(reply(await resumeShop(OWNER))).toEqual({ status: 400, code: 'SHOP_NOT_PAUSED' });
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it.each([
      [
        'suspended by an administrator',
        { status: EstablishmentStatus.SUSPENDED },
        { status: 403, code: 'ESTABLISHMENT_SUSPENDED' },
      ],
      [
        'whose subscription ended',
        { subscriptionExpiresAt: new Date(Date.now() - HOUR_MS) },
        { status: 403, code: 'TRIAL_EXPIRED' },
      ],
    ])(
      'a shop %s cannot resume: it stays paused, its offers too',
      async (_label, stop, expected) => {
        await markPaused();
        await establishmentModel.collection.updateOne({ _id: shop }, { $set: stop } as never);
        const offer = await pausedWithShop();

        expect(reply(await resumeShop(OWNER))).toEqual(expected);
        expect((await storedShop())['ordersPause']).toBeDefined();
        expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      },
    );

    it.each([
      ['an administrator', ADMIN, { status: 403, code: 'FORBIDDEN' }],
      ['a customer', CONSUMER, { status: 403, code: 'FORBIDDEN' }],
      ['another merchant', OTHER_MERCHANT, { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' }],
      [
        'the manager of another shop',
        OTHER_MANAGER,
        { status: 403, code: 'ESTABLISHMENT_NOT_YOURS' },
      ],
    ])('%s may not resume it', async (_label, who, expected) => {
      await markPaused();
      const offer = await pausedWithShop();

      expect(reply(await resumeShop(who))).toEqual(expected);
      expect((await storedShop())['ordersPause']).toBeDefined();
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });
  });

  // The state the dashboard reads (GET /establishments/my-establishment)

  describe("the shop's orders state, as GET /establishments/my-establishment reports it", () => {
    /** The shop's `ordersState` as `who` reads it. */
    const ordersStateOf = async (who: Caller = OWNER): Promise<Json> => {
      caller = who;
      const path = '/establishments/my-establishment';
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      await assertFetchContract('GET', path, res);
      const rows = ((await res.json()) as Json)['data'] as Json[];
      const row = rows.find(r => r['_id'] === shop.toHexString());
      return row?.['ordersState'] as Json;
    };

    const TODAY = publishingDayOf(new Date());
    const YESTERDAY = publishingDayOf(new Date(Date.now() - DAY_MS));
    const PAUSED_AT = new Date(Date.now() - HOUR_MS);
    const PAUSE = { ordersPause: { at: PAUSED_AT, by: owner } };
    const ENDED = new Date(Date.now() - HOUR_MS);
    const RUNNING = new Date(Date.now() + 30 * DAY_MS);

    /** How the shop stands (set on the trading shop), and the block it reports. */
    const STANDINGS: Array<[string, Json, string | null]> = [
      ['approved and paid for', {}, null],
      ['status pending', { status: EstablishmentStatus.PENDING }, 'ESTABLISHMENT_PENDING_APPROVAL'],
      ['status suspended', { status: EstablishmentStatus.SUSPENDED }, 'ESTABLISHMENT_SUSPENDED'],
      ['status rejected', { status: EstablishmentStatus.REJECTED }, 'ESTABLISHMENT_REJECTED'],
      ['status inactive', { status: EstablishmentStatus.INACTIVE }, 'ESTABLISHMENT_INACTIVE'],
      [
        'held for its owner’s account (OwnerHoldService), its owner suspended',
        { ownerHold: { at: ENDED, status: UserStatus.SUSPENDED } },
        'ESTABLISHMENT_SUSPENDED',
      ],
      ['on a trial still running', { subscriptionStatus: 'trial', trialEndsAt: RUNNING }, null],
      [
        'on a trial that ended, the scan not run yet',
        { subscriptionStatus: 'trial', trialEndsAt: ENDED },
        'TRIAL_EXPIRED',
      ],
      ['paid, its period ended', { subscriptionExpiresAt: ENDED }, 'TRIAL_EXPIRED'],
      ['paid, with no end recorded', { subscriptionExpiresAt: null }, 'TRIAL_EXPIRED'],
      [
        'marked suspended by the scan',
        { subscriptionStatus: 'suspended', subscriptionExpiresAt: ENDED },
        'TRIAL_EXPIRED',
      ],
      [
        'pending, its trial ended too',
        { status: EstablishmentStatus.PENDING, subscriptionStatus: 'trial', trialEndsAt: ENDED },
        'ESTABLISHMENT_PENDING_APPROVAL',
      ],
    ];

    const stopLabel = (day: string | null): string =>
      day === null ? 'no stop' : day === TODAY ? 'stopped today' : 'stopped yesterday';

    const CASES = STANDINGS.flatMap(([label, standing, block]) =>
      [false, true].flatMap(paused =>
        [null, YESTERDAY, TODAY].map(stopDay => ({
          label: `${label}, ${paused ? 'paused' : 'not paused'}, ${stopLabel(stopDay)}`,
          fields: {
            ...standing,
            ...(paused ? PAUSE : {}),
            ...(stopDay === null ? {} : { publishingStop: { date: stopDay, at: new Date() } }),
          },
          expected: {
            block,
            paused,
            pausedAt: paused ? PAUSED_AT.toISOString() : null,
            publishingStopped: stopDay === TODAY,
          },
        })),
      ),
    );

    /**
     * The trading shop again, standing as `fields` say; its owner suspended
     * when the shop is held, ACTIVE otherwise, as the hold follows the
     * account (Resume reads the owner now: `OffersService.settleOwnerHold`).
     */
    const standAs = async (fields: Json): Promise<void> => {
      await establishmentModel.collection.deleteOne({ _id: shop });
      await establishmentModel.collection.insertOne(tradingShop(shop, owner, fields) as never);
      await connection
        .collection('users')
        .updateOne(
          { _id: owner },
          { $set: { status: fields['ownerHold'] ? UserStatus.SUSPENDED : UserStatus.ACTIVE } },
        );
    };

    it.each(CASES)(
      '$label: says so, and offers exactly the switch the routes accept',
      async ({ fields, expected }) => {
        await standAs(fields);
        const state = await ordersStateOf();

        expect(state).toEqual({
          ...expected,
          canPause: expect.any(Boolean),
          canResume: expect.any(Boolean),
        });

        // What the routes answer, each from the same standing.
        const paused = (await pauseShop(OWNER)).status === 200;
        await standAs(fields);
        const resumed = (await resumeShop(OWNER)).status === 200;
        expect({ canPause: state['canPause'], canResume: state['canResume'] }).toEqual({
          canPause: paused,
          canResume: resumed,
        });
      },
    );

    it('the location manager reads the same state as the owner', async () => {
      await standAs({ ...PAUSE, publishingStop: { date: TODAY, at: new Date() } });

      const managers = await ordersStateOf(MANAGER);

      expect(managers).toEqual(await ordersStateOf(OWNER));
      expect(managers).toMatchObject({
        block: null,
        paused: true,
        publishingStopped: true,
        canPause: false,
        canResume: true,
      });
    });

    it('follows a pause and a resume', async () => {
      expect(await ordersStateOf()).toMatchObject({
        paused: false,
        canPause: true,
        canResume: false,
      });
      expect(reply(await pauseShop(OWNER))).toEqual(OK);
      expect(await ordersStateOf()).toMatchObject({
        paused: true,
        canPause: false,
        canResume: true,
      });
      expect(reply(await resumeShop(OWNER))).toEqual(OK);
      expect(await ordersStateOf()).toMatchObject({
        paused: false,
        pausedAt: null,
        canPause: true,
        canResume: false,
      });
    });
  });

  // What the dashboard reads of each shop (GET /establishments/my-establishment)

  describe('the shop as GET /establishments/my-establishment sends it', () => {
    const UPLOADED_AT = new Date('2026-11-20T09:00:00.000Z');
    const TRIAL_ENDS = new Date('2027-01-15T00:00:00.000Z');
    const EXPIRES = new Date('2027-06-01T00:00:00.000Z');
    const HOURS = { open: '08:00', close: '19:00', closed: false };

    /** Everything the dashboard reads, plus fields it must never be sent. */
    const FULL: Json = {
      description: 'Pain et viennoiseries du jour',
      email: 'shop@example.tn',
      website: 'https://shop.example.tn',
      images: ['establishments/a.webp'],
      cuisineTypes: ['bakery'],
      businessHours: {
        monday: HOURS,
        tuesday: HOURS,
        wednesday: HOURS,
        thursday: HOURS,
        friday: HOURS,
        saturday: HOURS,
        sunday: { open: '08:00', close: '12:00', closed: true },
      },
      acceptsReservations: true,
      isVerified: true,
      averageRating: 4.5,
      totalReviews: 12,
      completedOrders: 40,
      rejectionReason: 'Photo floue',
      legalDocuments: {
        siret: 'internal-siret',
        businessLicenseUrl: 'establishments/x/documents/business_license.pdf',
        businessLicenseMetadata: {
          fileName: 'licence.pdf',
          fileSize: 1000,
          mimeType: 'application/pdf',
          uploadedAt: UPLOADED_AT,
          uploadedBy: 'internal-user-id',
          verified: true,
          verifiedBy: 'internal-admin-id',
        },
      },
      subscriptionStatus: 'trial',
      trialEndsAt: TRIAL_ENDS,
      subscriptionTier: 'pro',
      subscriptionExpiresAt: EXPIRES,
      publicSlug: 'boulangerie-marseille-tunis',
      // Never sent: the dashboard reads none of these.
      googlePlaceId: 'internal-place',
      organizationId: new Types.ObjectId(),
      totalOffers: 7,
      subscriptionCycle: 'monthly',
      tradingStop: { kind: 'unpaid', reason: 'internal' },
      ordersPause: { at: new Date(), by: owner },
      publishingStop: { date: '2026-01-01', at: new Date() },
    };

    /** The shop's row of `who`'s answer, contract-checked. */
    const rowOf = async (who: Caller): Promise<Json | undefined> => {
      caller = who;
      const path = '/establishments/my-establishment';
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      await assertFetchContract('GET', path, res);
      const rows = ((await res.json()) as Json)['data'] as Json[];
      return rows.find(r => r['_id'] === shop.toHexString());
    };

    const SENT = (state: Json): Json => ({
      _id: shop.toHexString(),
      name: `Shop ${shop.toHexString().slice(-4)}`,
      status: EstablishmentStatus.ACTIVE,
      ordersState: state,
      type: 'bakery',
      phoneNumber: '+21671000000',
      address: { street: '1 Rue de Marseille', city: 'Tunis', postalCode: '1000' },
      description: 'Pain et viennoiseries du jour',
      email: 'shop@example.tn',
      website: 'https://shop.example.tn',
      images: ['establishments/a.webp'],
      cuisineTypes: ['bakery'],
      businessHours: FULL['businessHours'],
      acceptsReservations: true,
      isVerified: true,
      averageRating: 4.5,
      totalReviews: 12,
      completedOrders: 40,
      rejectionReason: 'Photo floue',
      legalDocuments: {
        businessLicenseUrl: 'establishments/x/documents/business_license.pdf',
        businessLicenseMetadata: { uploadedAt: UPLOADED_AT.toISOString(), verified: true },
      },
      subscriptionStatus: 'trial',
      trialEndsAt: TRIAL_ENDS.toISOString(),
      subscriptionTier: 'pro',
      subscriptionExpiresAt: EXPIRES.toISOString(),
      publicSlug: 'boulangerie-marseille-tunis',
    });

    it.each<[string, Caller]>([
      ['its owner', OWNER],
      ['its location manager', MANAGER],
    ])('%s gets exactly the fields the dashboard reads, nothing internal', async (_who, who) => {
      await establishmentModel.collection.deleteOne({ _id: shop });
      await establishmentModel.collection.insertOne(tradingShop(shop, owner, FULL) as never);

      const row = await rowOf(who);

      expect(row).toEqual(SENT(row?.['ordersState'] as Json));
      expect(row?.['ordersState']).toMatchObject({ paused: true, canPause: false });
    });

    it.each<[string, Caller]>([
      ['its owner', OWNER],
      ['its location manager', MANAGER],
    ])(
      '%s: a field the shop never set is left out, and a counter reads its default',
      async (_who, who) => {
        const row = await rowOf(who);

        expect(row).toEqual({
          _id: shop.toHexString(),
          name: `Shop ${shop.toHexString().slice(-4)}`,
          status: EstablishmentStatus.ACTIVE,
          ordersState: row?.['ordersState'],
          type: 'bakery',
          phoneNumber: '+21671000000',
          address: { street: '1 Rue de Marseille', city: 'Tunis', postalCode: '1000' },
          images: [],
          cuisineTypes: [],
          acceptsReservations: false,
          isVerified: false,
          averageRating: 0,
          totalReviews: 0,
          completedOrders: 0,
          subscriptionStatus: 'paid',
          subscriptionExpiresAt: expect.any(String),
        });
      },
    );

    it("the owner's row is the manager's: the owner's read projects every field the answer needs", async () => {
      await establishmentModel.collection.deleteOne({ _id: shop });
      await establishmentModel.collection.insertOne(
        tradingShop(shop, owner, {
          ...FULL,
          trialEndsAt: new Date(Date.now() - HOUR_MS),
          publishingStop: { date: publishingDayOf(new Date()), at: new Date() },
        }) as never,
      );

      const ownerRow = await rowOf(OWNER);

      expect(ownerRow?.['ordersState']).toMatchObject({
        block: expect.any(String),
        paused: true,
        publishingStopped: true,
      });
      expect(ownerRow).toEqual(await rowOf(MANAGER));
    });

    it("a shop suspended for its subscription keeps its page's address, for its owner and its manager", async () => {
      await establishmentModel.collection.deleteOne({ _id: shop });
      await establishmentModel.collection.insertOne(
        tradingShop(shop, owner, {
          status: EstablishmentStatus.SUSPENDED,
          tradingStop: { kind: 'subscription', code: 'SUBSCRIPTION_EXPIRED', at: new Date() },
          publicSlug: 'boulangerie-marseille-tunis',
        }) as never,
      );

      const ownerRow = await rowOf(OWNER);

      expect(ownerRow?.['publicSlug']).toBe('boulangerie-marseille-tunis');
      expect(ownerRow).toEqual(await rowOf(MANAGER));
    });

    it('an owner with 21 shops gets all 21, oldest first', async () => {
      const t0 = Date.now() - 1000 * HOUR_MS;
      await establishmentModel.collection.deleteOne({ _id: shop });
      const shops = Array.from({ length: 21 }, (_, i) => (i === 0 ? shop : new Types.ObjectId()));
      // Stored newest first, so only the read's own order puts them oldest first.
      await establishmentModel.collection.insertMany(
        shops
          .map((id, i) => tradingShop(id, owner, { createdAt: new Date(t0 + i * HOUR_MS) }))
          .reverse() as never[],
      );

      caller = OWNER;
      const path = '/establishments/my-establishment';
      const res = await fetch(`${base}${path}`);
      expect(res.status).toBe(200);
      await assertFetchContract('GET', path, res);
      const rows = ((await res.json()) as Json)['data'] as Json[];

      expect(rows.map(r => r['_id'])).toEqual(shops.map(id => id.toHexString()));
    });

    it("the owner's list reads only the fields the answer is built from", async () => {
      await establishmentModel.collection.deleteOne({ _id: shop });
      await establishmentModel.collection.insertOne(tradingShop(shop, owner, FULL) as never);
      const service = Object.assign(Object.create(EstablishmentsService.prototype), {
        establishmentModel,
      }) as EstablishmentsService;

      const [read] = await service.findOwnShops(owner.toHexString());

      expect(read).toMatchObject({
        _id: shop,
        name: expect.any(String),
        ordersPause: expect.any(Object),
      });
      for (const internal of ['googlePlaceId', 'totalOffers', 'subscriptionCycle', 'ownerId']) {
        expect(read).not.toHaveProperty(internal);
      }
    });
  });

  // ─── Races ────────────────────────────────────────────────────────────────

  // ─── Offers made by hand (owner, 2026-12-02) ──────────────────────────────

  describe('a pause landing while an offer made by hand goes on sale', () => {
    /**
     * The shop pauses after every check has let the next write through and
     * before the write itself: the write alone must see it.
     */
    function pauseJustBeforeTheWrite(): void {
      const writer = offers as unknown as {
        writeWithEffects: (...args: never[]) => Promise<unknown>;
      };
      const writeWithEffects = writer.writeWithEffects.bind(offers);
      jest.spyOn(writer, 'writeWithEffects').mockImplementationOnce(async (...args) => {
        expect(reply(await pauseShop(OWNER))).toEqual(OK);
        const written = await writeWithEffects(...args);
        return written;
      });
    }

    const REACTIVATION = {
      availableFrom: new Date(Date.now() + 10 * 60 * 1000).toISOString(),
      availableUntil: new Date(Date.now() + 4 * HOUR_MS).toISOString(),
      pickupTimeSlots: [{ ...SLOT, maxOrders: 5 }],
    } as never;

    it.each<[string, OfferStatus, (id: string) => Promise<unknown>]>([
      [
        'its status set to active',
        OfferStatus.DRAFT,
        async id => {
          const r = await offers.updateStatus(id, OfferStatus.ACTIVE, OWNER);
          return r;
        },
      ],
      [
        'its form saved with the status active',
        OfferStatus.DRAFT,
        async id => {
          const r = await offers.update(
            id,
            { status: OfferStatus.ACTIVE } as never,
            MANAGER.userId,
            MANAGER.role,
            MANAGER.assignedEstablishmentId,
          );
          return r;
        },
      ],
      [
        'a reactivation',
        OfferStatus.CANCELLED,
        async id => {
          const r = await offers.reactivateOffer(id, REACTIVATION, OWNER.userId, OWNER.role);
          return r;
        },
      ],
      [
        'resuming its own pause',
        OfferStatus.PAUSED,
        async id => {
          const r = await offers.resumeOffer(id, OWNER);
          return r;
        },
      ],
    ])(
      '%s is refused: never on sale in the paused shop, and an order agrees',
      async (_label, from, goOnSale) => {
        const offer =
          from === OfferStatus.PAUSED
            ? await pausedByItself()
            : await put(from, { isActive: false });
        const before = await stored(offer);
        pauseJustBeforeTheWrite();

        const outcome = await goOnSale(offer.toHexString()).catch((e: unknown) => refusal(e));

        expect(outcome).toEqual({ status: 403, code: 'SHOP_PAUSED' });
        expect(await stored(offer)).toEqual(before);
        expect(
          await offerModel.countDocuments({
            establishmentId: shop,
            status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] },
          }),
        ).toBe(0);
        expect(await placeOrder(offer).catch((e: unknown) => refusal(e))).toEqual({
          status: 403,
          code: 'STORE_NOT_TRADING',
        });

        // Once the shop resumes, the offer is as it was and goes on sale the usual way.
        expect(reply(await resumeShop(OWNER))).toEqual(OK);
        expect(await statusOf(offer)).toBe(from);
        await goOnSale(offer.toHexString());
        expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
      },
    );
  });

  describe('a pause and an order at the same moment', () => {
    it.each(Array.from({ length: 5 }, (_, round) => [round + 1]))(
      'round %i: the order is either placed and kept or refused, never a lost reservation',
      async () => {
        const offer = await put(OfferStatus.ACTIVE, { totalQuantity: 1 });

        const [paused, ordered] = await Promise.allSettled([pauseShop(OWNER), placeOrder(offer)]);

        expect(paused.status === 'fulfilled' && reply(paused.value)).toEqual(OK);
        const after = await stored(offer);
        const placed = await orderModel.countDocuments({ 'items.offerId': offer });
        expect(after['status']).toBe(OfferStatus.PAUSED);
        expect(after['reservedQuantity']).toBe(placed);
        if (ordered.status === 'fulfilled') {
          expect(placed).toBe(1);
        } else {
          expect(placed).toBe(0);
          // A clean refusal: the shop is paused or the offer no longer on sale.
          expect([403, 400]).toContain(refusal(ordered.reason).status);
        }
      },
    );
  });
});
