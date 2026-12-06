/**
 * A shop whose owner's account is not ACTIVE stops taking new orders, over
 * real HTTP against a real MongoDB replica set (owner, 2026-12-05, option B
 * of `.claude/work/owner-status-stops-shop.md`).
 *
 * Order creation runs the real `OrdersService.create` transaction and reads
 * the owner itself. An administrator's status change runs the real admin
 * path (`UserManagementService.updateUserStatus`), whose event reaches the
 * real `OwnerHoldListener`: the shop's offers on sale are paused with scope
 * `owner`, nothing goes on sale, and booked orders are kept. ACTIVE again,
 * only what the hold took and is still in its window comes back. The
 * catch-up (`OwnerHoldService.reconcile`) brings in line any shop an event
 * missed.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { UserManagementService } from '../../admin/services/user-management.service';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import {
  USER_STATUS_WRITTEN_EVENT,
  type UserStatusWrittenEvent,
} from '../../common/events/user-status.events';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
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
import { OfferSchema, OfferStatus, type OfferDocument } from '../../offers/schemas/offer.schema';
import type { CreateOrderDto } from '../../orders/DTO/create-order.dto';
import { OrdersService } from '../../orders/order.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { OwnerHoldListener } from '../owner-hold.listener';
import { OwnerHoldService } from '../owner-hold.service';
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

describe('A shop whose owner is not active (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let offerModel: Model<OfferDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let orderModel: Model<OrderDocument>;
  let userModel: Model<UserDocument>;
  let offers: OffersService;
  let orders: OrdersService;
  let ownerHold: OwnerHoldService;
  let admin: UserManagementService;
  let users: UsersService;
  let app: INestApplication;
  let base: string;
  let caller: Caller;
  /** The listener's runs, awaited by `settle` (the bus does not await them). */
  let pending: Array<Promise<void>> = [];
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
  const otherOwner = new Types.ObjectId();
  const manager = new Types.ObjectId();
  const adminId = new Types.ObjectId();
  const shop = new Types.ObjectId();
  const secondShop = new Types.ObjectId();
  const otherShop = new Types.ObjectId();

  const MANAGER: Caller = {
    userId: manager.toHexString(),
    role: UserRole.LOCATION_MANAGER,
    assignedEstablishmentId: shop.toHexString(),
  };
  const ADMIN: Caller = { userId: adminId.toHexString(), role: UserRole.ADMIN };
  const OWNER: Caller = { userId: owner.toHexString(), role: UserRole.MERCHANT };

  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `owner_hold_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;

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
      streakService: { recordListing: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });

    const shopPause = Object.create(ShopPauseService.prototype) as ShopPauseService;
    Object.assign(shopPause, { establishmentModel, establishmentsService, offersService: offers });

    ownerHold = Object.create(OwnerHoldService.prototype) as OwnerHoldService;
    Object.assign(ownerHold, {
      establishmentModel,
      userModel,
      offerModel,
      establishmentsService,
      offersService: offers,
      logger: noop(),
    });
    const listener = Object.create(OwnerHoldListener.prototype) as OwnerHoldListener;
    Object.assign(listener, { ownerHold, logger: noop() });

    // Every status write's event delivered to the listener as EventEmitter2
    // does (not awaited by the emitter: `settle` awaits it): the admin path
    // and the account's own paths (`UsersService`).
    const emitter = new EventEmitter2();
    emitter.on(USER_STATUS_WRITTEN_EVENT, (event: UserStatusWrittenEvent) => {
      pending.push(listener.onStatusWritten(event));
    });
    const eventBus = new EventBusService(emitter);
    admin = Object.create(UserManagementService.prototype) as UserManagementService;
    Object.assign(admin, {
      userModel,
      auditService: { logUserAction: jest.fn().mockResolvedValue(undefined) },
      eventBus,
      logger: noop(),
    });
    users = Object.create(UsersService.prototype) as UsersService;
    Object.assign(users, { userModel, eventBus, logger: noop() });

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
    description: 'Boulangerie du quartier.',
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

  const account = (_id: Types.ObjectId, status: UserStatus, role = UserRole.MERCHANT): Json => ({
    _id,
    email: `u-${_id.toHexString()}@example.test`,
    firstName: 'Salma',
    lastName: 'Trabelsi',
    role,
    status,
    isEmailVerified: status !== UserStatus.PENDING,
  });

  beforeEach(async () => {
    jest.restoreAllMocks();
    invalidateNamespace.mockReset().mockResolvedValue(undefined);
    dropCached.mockReset().mockResolvedValue(undefined);
    pending = [];
    for (const m of [offerModel, orderModel, establishmentModel, userModel]) {
      await m.collection.deleteMany({});
    }
    await establishmentModel.collection.insertMany([
      tradingShop(shop, owner),
      tradingShop(secondShop, owner),
      tradingShop(otherShop, otherOwner),
    ] as never[]);
    await userModel.collection.insertMany([
      account(owner, UserStatus.ACTIVE),
      account(otherOwner, UserStatus.ACTIVE),
      account(manager, UserStatus.ACTIVE, UserRole.LOCATION_MANAGER),
    ] as never[]);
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

  const PAST_WINDOW = {
    availableFrom: new Date(Date.now() - 5 * HOUR_MS),
    availableUntil: new Date(Date.now() - HOUR_MS),
  };

  const pausedByItself = async (extra: Json = {}): Promise<Types.ObjectId> => {
    const id = await put(OfferStatus.PAUSED, {
      pause: { scope: 'offer', at: new Date(Date.now() - 2 * HOUR_MS), by: owner },
      ...extra,
    });
    return id;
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
  const pauseOf = async (id: Types.ObjectId): Promise<Json | undefined> =>
    (await stored(id))['pause'] as Json | undefined;

  /** The owner's status as the admin route writes it, then the listener's run awaited. */
  const adminSets = async (status: UserStatus, id: Types.ObjectId = owner): Promise<void> => {
    await admin.updateUserStatus(
      id.toHexString(),
      { status, reason: 'Account review' },
      adminId.toHexString(),
      'admin@test.tn',
      '127.0.0.1',
      'jest',
    );
    await settle();
  };

  const settle = async (): Promise<void> => {
    const running = pending;
    pending = [];
    await Promise.all(running);
  };

  /** The owner's status written straight to the database: no event, as when one is lost. */
  const writeStatus = async (status: UserStatus, id: Types.ObjectId = owner): Promise<void> => {
    await userModel.collection.updateOne({ _id: id }, { $set: { status } });
  };

  async function send(
    who: Caller,
    path: string,
    body: Json = {},
    method = 'PATCH',
  ): Promise<Reply & { data: Json }> {
    caller = who;
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
    });
    const json = (await res.json().catch(() => ({}))) as Json;
    return { status: res.status, code: json['code'], data: (json['data'] ?? {}) as Json };
  }

  const reply = (r: Reply): Reply => ({ status: r.status, code: r.code });
  const OK = { status: 200, code: undefined };
  const HELD = { status: 403, code: 'ESTABLISHMENT_SUSPENDED' };
  const NOT_TRADING = { status: 403, code: 'STORE_NOT_TRADING' };

  const customer = async (): Promise<string> => {
    const id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id: id,
      email: `c-${id.toString()}@example.test`,
      firstName: 'Amira',
      lastName: 'Ben Salah',
      phoneNumber: '+21620123456',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
    } as never);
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

  const placeOrder = async (offerId: Types.ObjectId): Promise<Types.ObjectId> => {
    const { order } = await orders.createIdempotent(
      orderFor(offerId),
      await customer(),
      `key-${new Types.ObjectId().toString()}`,
    );
    return order._id;
  };

  const refusal = (error: unknown): Reply => {
    const e = error as { getStatus?: () => number; getResponse?: () => unknown };
    const body = e.getResponse?.() as Json | undefined;
    return { status: e.getStatus?.() ?? 500, code: body?.['code'] };
  };

  const onSaleIn = async (id: Types.ObjectId = shop): Promise<number> => {
    const n = await offerModel.countDocuments({
      establishmentId: id,
      status: { $in: [OfferStatus.ACTIVE, OfferStatus.SOLD_OUT] },
    });
    return n;
  };

  // ─── Checkout reads the owner ─────────────────────────────────────────────

  describe('an order, whatever the shop has been told yet (the owner read at checkout)', () => {
    const STATUSES = Object.values(UserStatus).map(status => ({
      status,
      takes: status === UserStatus.ACTIVE,
    }));

    it('covers every account status', () => {
      expect(STATUSES.map(row => row.status).sort()).toEqual(Object.values(UserStatus).sort());
    });

    it.each(STATUSES)(
      'owner $status: taken only when ACTIVE; otherwise STORE_NOT_TRADING and nothing reserved',
      async ({ status, takes }) => {
        await writeStatus(status);
        const offer = await put(OfferStatus.ACTIVE);

        const outcome = await placeOrder(offer).then(
          () => OK,
          (e: unknown) => refusal(e),
        );

        expect(outcome).toEqual(takes ? OK : NOT_TRADING);
        expect((await stored(offer))['reservedQuantity']).toBe(takes ? 1 : 0);
        expect(await orderModel.countDocuments({})).toBe(takes ? 1 : 0);
      },
    );

    it('an owner who cannot be found: refused, nothing reserved', async () => {
      await userModel.collection.deleteOne({ _id: owner });
      const offer = await put(OfferStatus.ACTIVE);

      expect(await placeOrder(offer).catch((e: unknown) => refusal(e))).toEqual(NOT_TRADING);
      expect((await stored(offer))['reservedQuantity']).toBe(0);
      expect(await orderModel.countDocuments({})).toBe(0);
    });

    it("another owner's status does not reach this shop", async () => {
      await writeStatus(UserStatus.SUSPENDED, otherOwner);
      const offer = await put(OfferStatus.ACTIVE);

      expect(await placeOrder(offer).then(() => OK)).toEqual(OK);
    });
  });

  // ─── The admin status path ─────────────────────────────────────────────────

  describe('an administrator takes the owner out of ACTIVE', () => {
    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.PENDING])(
      '%s: every shop of the owner is held, its offers on sale paused with scope owner, booked orders kept',
      async status => {
        const active = await put(OfferStatus.ACTIVE);
        const soldOut = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 3, soldQuantity: 2 });
        const second = await put(OfferStatus.ACTIVE, { establishmentId: secondShop });
        const booked = await placeOrder(active);
        const orderBefore = await orderModel.collection.findOne({ _id: booked });
        const untouched = [
          await put(OfferStatus.DRAFT),
          await put(OfferStatus.EXPIRED, PAST_WINDOW),
          await put(OfferStatus.CANCELLED),
          await put(OfferStatus.SUSPENDED),
          await put(OfferStatus.ACTIVE, PAST_WINDOW),
          await pausedByItself(),
          await put(OfferStatus.ACTIVE, { establishmentId: otherShop, merchantId: otherOwner }),
        ];
        const before = await Promise.all(untouched.map(stored));

        await adminSets(status);

        for (const [id, reservedQuantity, soldQuantity] of [
          [active, 1, 0],
          [soldOut, 3, 2],
          [second, 0, 0],
        ] as const) {
          const after = await stored(id);
          expect({
            status: after['status'],
            pause: after['pause'],
            reservedQuantity: after['reservedQuantity'],
            soldQuantity: after['soldQuantity'],
            isActive: after['isActive'],
          }).toEqual({
            status: OfferStatus.PAUSED,
            pause: { scope: 'owner', at: expect.any(Date) },
            reservedQuantity,
            soldQuantity,
            isActive: true,
          });
        }
        expect(await Promise.all(untouched.map(stored))).toEqual(before);
        expect((await storedShop())['ownerHold']).toEqual({ at: expect.any(Date), status });
        expect((await storedShop(secondShop))['ownerHold']).toEqual({
          at: expect.any(Date),
          status,
        });
        expect((await storedShop(otherShop))['ownerHold']).toBeUndefined();
        // The booked order is untouched: not cancelled, not refunded.
        expect(await orderModel.collection.findOne({ _id: booked })).toEqual(orderBefore);
        // The lists hold offers on sale, the shop's own read its hold.
        expect(invalidateNamespace).toHaveBeenCalled();
        expect(dropCached).toHaveBeenCalled();
      },
    );

    it('a new order is refused while held', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);

      expect(await placeOrder(offer).catch((e: unknown) => refusal(e))).toEqual(NOT_TRADING);
      expect(await orderModel.countDocuments({})).toBe(0);
    });

    it('SUSPENDED then BLOCKED: one hold, its first moment kept, its status the newest', async () => {
      await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      const first = (await storedShop())['ownerHold'] as Json;

      await adminSets(UserStatus.BLOCKED);

      expect((await storedShop())['ownerHold']).toEqual({
        at: first['at'],
        status: UserStatus.BLOCKED,
      });
    });
  });

  // ─── While held ───────────────────────────────────────────────────────────

  describe('while the shop is held', () => {
    beforeEach(async () => {
      await adminSets(UserStatus.SUSPENDED);
    });

    it.each([
      ['the location manager', MANAGER],
      ['an administrator', ADMIN],
    ])('%s cannot put an offer on sale', async (_label, who) => {
      const draft = await put(OfferStatus.DRAFT);

      const byStatus = await send(who, `/offers/${draft.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });
      const byEdit = await send(who, `/offers/${draft.toHexString()}`, {
        status: OfferStatus.ACTIVE,
      });

      expect([reply(byStatus), reply(byEdit)]).toEqual([HELD, HELD]);
      expect(await statusOf(draft)).toBe(OfferStatus.DRAFT);
    });

    it('an offer the hold paused cannot be resumed on its own', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await ownerHold.syncShop(shop);
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);

      expect(reply(await send(MANAGER, `/offers/${offer.toHexString()}/resume`))).toEqual(HELD);
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });

    it("the shop's own Resume does not lift it: refused, the pause kept", async () => {
      const path = `/establishments/${shop.toHexString()}/orders`;
      expect(reply(await send(MANAGER, `${path}/pause`))).toEqual(OK);

      expect(reply(await send(MANAGER, `${path}/resume`))).toEqual(HELD);
      expect((await storedShop())['ordersPause']).toBeDefined();
      expect((await storedShop())['ownerHold']).toBeDefined();
    });

    it.each([
      ['its location manager', MANAGER],
      ['its owner (signed in before the hold)', OWNER],
    ])("the shop's dashboard tells %s why, and offers no Resume", async (_label, who) => {
      caller = { ...who };
      const res = await fetch(`${base}/establishments/my-establishment`);
      const rows = ((await res.json()) as Json)['data'] as Json[];
      const row = rows.find(r => r['_id'] === shop.toHexString());

      expect(row?.['ordersState']).toMatchObject({
        block: 'ESTABLISHMENT_SUSPENDED',
        canResume: false,
      });
      expect(row).not.toHaveProperty('ownerHold');
    });
  });

  // ─── Back to ACTIVE ───────────────────────────────────────────────────────

  describe('the owner ACTIVE again', () => {
    it('only what the hold took comes back, as its stock says; nothing else moves', async () => {
      const active = await put(OfferStatus.ACTIVE, { reservedQuantity: 2 });
      const full = await put(OfferStatus.SOLD_OUT, { reservedQuantity: 3, soldQuantity: 2 });
      const byItself = await pausedByItself();
      const endsDuringHold = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      // Its window ends while held, the expiry job not run yet.
      await offerModel.collection.updateOne({ _id: endsDuringHold }, { $set: PAST_WINDOW });
      const pauseBefore = await pauseOf(byItself);

      await adminSets(UserStatus.ACTIVE);

      expect(await statusOf(active)).toBe(OfferStatus.ACTIVE);
      expect(await statusOf(full)).toBe(OfferStatus.SOLD_OUT);
      expect(await statusOf(byItself)).toBe(OfferStatus.PAUSED);
      expect(await pauseOf(byItself)).toEqual(pauseBefore);
      expect(await statusOf(endsDuringHold)).toBe(OfferStatus.PAUSED);
      expect((await stored(active))['reservedQuantity']).toBe(2);
      expect((await stored(active))['publishedAt']).toEqual(published);
      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect((await storedShop(secondShop))['ownerHold']).toBeUndefined();
      expect(await placeOrder(active).then(() => OK)).toEqual(OK);
    });

    it('a shop that paused itself during the hold keeps its pause, and its Resume brings them back', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      const path = `/establishments/${shop.toHexString()}/orders`;
      expect(reply(await send(MANAGER, `${path}/pause`))).toEqual(OK);

      await adminSets(UserStatus.ACTIVE);

      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      expect((await pauseOf(offer))?.['scope']).toBe('shop');
      expect((await storedShop())['ordersPause']).toBeDefined();
      expect(await placeOrder(offer).catch((e: unknown) => refusal(e))).toEqual(NOT_TRADING);

      expect(reply(await send(MANAGER, `${path}/resume`))).toEqual(OK);
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it('a shop paused before the hold: its own pause and offers as they were', async () => {
      const path = `/establishments/${shop.toHexString()}/orders`;
      const offer = await put(OfferStatus.ACTIVE);
      expect(reply(await send(MANAGER, `${path}/pause`))).toEqual(OK);
      const pauseBefore = await pauseOf(offer);

      await adminSets(UserStatus.SUSPENDED);
      await adminSets(UserStatus.ACTIVE);

      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      expect(await pauseOf(offer)).toEqual(pauseBefore);
    });

    it("a store that may not trade keeps them paused, handed to the shop's own pause scope, the hold lifted", async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { subscriptionExpiresAt: new Date(Date.now() - HOUR_MS) } },
      );

      await adminSets(UserStatus.ACTIVE);

      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      // No longer the hold's: a later hold's release cannot put it back on
      // sale; nobody paused it, so no `by`.
      expect(await pauseOf(offer)).toEqual({ scope: 'shop', at: expect.any(Date) });
      expect((await storedShop())['ownerHold']).toBeUndefined();
    });

    it("a shop that paused itself during the hold: the offers join its pause, under the pause's author", async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      const path = `/establishments/${shop.toHexString()}/orders`;
      expect(reply(await send(MANAGER, `${path}/pause`))).toEqual(OK);

      await adminSets(UserStatus.ACTIVE);

      expect(await pauseOf(offer)).toEqual({ scope: 'shop', at: expect.any(Date), by: manager });
    });

    it('the purge runs after the release commits: a read in between sees the offers back on sale', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      const seenByPurge: unknown[] = [];
      invalidateNamespace.mockImplementation(async () => {
        seenByPurge.push(await statusOf(offer));
      });
      dropCached.mockImplementation(async () => {
        seenByPurge.push((await storedShop())['ownerHold'] ?? 'no hold');
      });

      await adminSets(UserStatus.ACTIVE);

      expect(seenByPurge.length).toBeGreaterThan(1);
      expect(new Set(seenByPurge)).toEqual(new Set([OfferStatus.ACTIVE, 'no hold']));
    });
  });

  // ─── Idempotence and concurrency ──────────────────────────────────────────

  describe('safe to repeat, and to run twice at once', () => {
    it('a second sync changes nothing', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await writeStatus(UserStatus.SUSPENDED);

      const first = await ownerHold.syncShop(shop);
      const shopAfter = await storedShop();
      const offerAfter = await stored(offer);
      const second = await ownerHold.syncShop(shop);

      expect(first).toMatchObject({ action: 'held', offersChanged: 1 });
      expect(second).toMatchObject({ action: 'kept', offersChanged: 0 });
      expect((await storedShop())['ownerHold']).toEqual(shopAfter['ownerHold']);
      expect(await stored(offer)).toEqual(offerAfter);
    });

    it('five syncs at once: one hold, each offer paused once', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await writeStatus(UserStatus.SUSPENDED);

      const results = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const r = await ownerHold.syncShop(shop);
          return r;
        }),
      );

      expect(results.filter(r => r?.action === 'held')).toHaveLength(1);
      expect(results.reduce((sum, r) => sum + (r?.offersChanged ?? 0), 0)).toBe(1);
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });

    it.each(Array.from({ length: 5 }, (_, round) => [round + 1]))(
      'round %i: suspended then at once ACTIVE, two syncs racing: the shop ends on sale',
      async () => {
        const offer = await put(OfferStatus.ACTIVE);
        await writeStatus(UserStatus.SUSPENDED);
        const stale = ownerHold.syncShop(shop);
        await writeStatus(UserStatus.ACTIVE);
        const fresh = ownerHold.syncShop(shop);
        await Promise.all([stale, fresh]);

        expect((await storedShop())['ownerHold']).toBeUndefined();
        expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
      },
    );

    /** The hold lands after every check let the publication through, before its write. */
    function holdJustBeforeTheWrite(): void {
      const writer = offers as unknown as {
        writeWithEffects: (...args: never[]) => Promise<unknown>;
      };
      const writeWithEffects = writer.writeWithEffects.bind(offers);
      jest.spyOn(writer, 'writeWithEffects').mockImplementationOnce(async (...args) => {
        await writeStatus(UserStatus.SUSPENDED);
        expect(await ownerHold.syncShop(shop)).toMatchObject({ action: 'held' });
        const written = await writeWithEffects(...args);
        return written;
      });
    }

    it('a publication racing the hold is refused: never on sale in a held shop', async () => {
      const draft = await put(OfferStatus.DRAFT, { isActive: false });
      holdJustBeforeTheWrite();

      const outcome = await offers
        .updateStatus(draft.toHexString(), OfferStatus.ACTIVE, MANAGER)
        .catch((e: unknown) => refusal(e));

      expect(outcome).toEqual(HELD);
      expect(await statusOf(draft)).toBe(OfferStatus.DRAFT);
      expect(await onSaleIn()).toBe(0);
    });
  });

  // ─── The catch-up ─────────────────────────────────────────────────────────

  describe('the catch-up (a lost event, an email confirmed, an offer on sale while held)', () => {
    it('holds a shop whose owner left ACTIVE with no event, and touches nothing else', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      const elsewhere = await put(OfferStatus.ACTIVE, {
        establishmentId: otherShop,
        merchantId: otherOwner,
      });
      await writeStatus(UserStatus.PENDING);
      const otherBefore = await storedShop(otherShop);

      expect(await ownerHold.reconcile()).toEqual({ held: 2, released: 0, kept: 0, failed: 0 });

      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.PENDING });
      expect(await statusOf(elsewhere)).toBe(OfferStatus.ACTIVE);
      expect(await storedShop(otherShop)).toEqual(otherBefore);
    });

    it('a run with every shop in line writes nothing', async () => {
      await put(OfferStatus.ACTIVE);
      await writeStatus(UserStatus.SUSPENDED);
      await ownerHold.reconcile();
      const shops = await establishmentModel.collection.find({}).sort({ _id: 1 }).toArray();

      expect(await ownerHold.reconcile()).toEqual({ held: 0, released: 0, kept: 0, failed: 0 });
      expect(await establishmentModel.collection.find({}).sort({ _id: 1 }).toArray()).toEqual(
        shops,
      );
    });

    it('releases a held shop whose owner is ACTIVE again with no event (an email confirmed)', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.PENDING);
      await writeStatus(UserStatus.ACTIVE);

      expect(await ownerHold.reconcile()).toEqual({ held: 0, released: 2, kept: 0, failed: 0 });

      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
      expect((await storedShop())['ownerHold']).toBeUndefined();
    });

    it('pauses an offer that went on sale in a held shop', async () => {
      await adminSets(UserStatus.BLOCKED);
      const slipped = await put(OfferStatus.ACTIVE);

      expect(await ownerHold.reconcile()).toEqual({ held: 0, released: 0, kept: 1, failed: 0 });

      expect(await statusOf(slipped)).toBe(OfferStatus.PAUSED);
      expect((await pauseOf(slipped))?.['scope']).toBe('owner');
    });

    it('a kept run purges after it commits: a read in between sees the leaked offer paused', async () => {
      await adminSets(UserStatus.BLOCKED);
      const slipped = await put(OfferStatus.ACTIVE);
      const seenByPurge: unknown[] = [];
      invalidateNamespace.mockImplementation(async () => {
        seenByPurge.push(await statusOf(slipped));
      });

      expect(await ownerHold.reconcile()).toMatchObject({ kept: 1 });

      expect(seenByPurge.length).toBeGreaterThan(0);
      expect(new Set(seenByPurge)).toEqual(new Set([OfferStatus.PAUSED]));
      expect(dropCached).toHaveBeenCalled();
    });

    it('a held shop whose only live offer is past its window is not synced again on every run', async () => {
      await adminSets(UserStatus.SUSPENDED);
      await put(OfferStatus.ACTIVE, PAST_WINDOW);
      const shops = await establishmentModel.collection.find({}).sort({ _id: 1 }).toArray();
      const sync = jest.spyOn(ownerHold, 'syncShop');

      expect(await ownerHold.reconcile()).toEqual({ held: 0, released: 0, kept: 0, failed: 0 });
      expect(await ownerHold.reconcile()).toEqual({ held: 0, released: 0, kept: 0, failed: 0 });

      expect(sync).not.toHaveBeenCalled();
      expect(await establishmentModel.collection.find({}).sort({ _id: 1 }).toArray()).toEqual(
        shops,
      );
    });

    it("one shop's sync throwing: the run goes on to the others and counts it failed", async () => {
      await writeStatus(UserStatus.SUSPENDED);
      const sync = ownerHold.syncShop.bind(ownerHold);
      jest.spyOn(ownerHold, 'syncShop').mockImplementation(async id => {
        if (id.equals(shop)) {
          throw new Error('write conflict');
        }
        const done = await sync(id);
        return done;
      });

      expect(await ownerHold.reconcile()).toEqual({ held: 1, released: 0, kept: 0, failed: 1 });

      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect((await storedShop(secondShop))['ownerHold']).toBeDefined();
    });

    it('an ACTIVE row closed by older code (deletedAt set) is held, its hold saying DELETED', async () => {
      await userModel.collection.updateOne({ _id: owner }, { $set: { deletedAt: new Date() } });

      expect(await ownerHold.reconcile()).toMatchObject({ held: 2, failed: 0 });

      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.DELETED });
    });

    it('holds a shop whose owner cannot be found', async () => {
      await userModel.collection.deleteOne({ _id: otherOwner });

      await ownerHold.reconcile();

      expect((await storedShop(otherShop))['ownerHold']).toMatchObject({ status: 'missing' });
    });

    it('a closed shop is never held', async () => {
      await establishmentModel.collection.updateOne({ _id: shop }, { $set: { isDeleted: true } });
      await writeStatus(UserStatus.SUSPENDED);

      await ownerHold.reconcile();

      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect((await storedShop(secondShop))['ownerHold']).toBeDefined();
    });
  });

  // ─── Status writes outside the admin path ─────────────────────────────────

  describe("the owner's account written outside the admin path: the shops follow at once", () => {
    const AUDIT = { ipAddress: '127.0.0.1', userAgent: 'jest' };

    /** The owner unverified and PENDING, both shops held, an offer of `shop` paused by the hold. */
    const heldPending = async (): Promise<Types.ObjectId> => {
      const offer = await put(OfferStatus.ACTIVE);
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.PENDING, isEmailVerified: false } },
      );
      await ownerHold.syncOwner(owner.toHexString());
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      return offer;
    };

    it('the owner confirms their email: released at once, the offers back on sale', async () => {
      const offer = await heldPending();

      expect(await users.verifyEmail(owner.toHexString())).toBe(UserStatus.ACTIVE);
      await settle();

      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect((await storedShop(secondShop))['ownerHold']).toBeUndefined();
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it('a Google sign-in takes over the unverified account: released at once', async () => {
      const offer = await heldPending();

      await users.linkGoogleToSquattedAccount(owner.toHexString(), 'google-sub-1');
      await settle();

      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it('the owner closes their account: held at once, booked orders kept', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      const booked = await placeOrder(offer);
      const orderBefore = await orderModel.collection.findOne({ _id: booked });

      await users.softDelete(owner.toHexString(), 'Closing my account', AUDIT);
      await settle();

      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.DELETED });
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
      expect(await orderModel.collection.findOne({ _id: booked })).toEqual(orderBefore);
    });

    it('the account erased now: held at once', async () => {
      const offer = await put(OfferStatus.ACTIVE);

      await users.eraseAccount(owner.toHexString(), 'Privacy request', AUDIT);
      await settle();

      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.ANONYMIZED });
      expect(await statusOf(offer)).toBe(OfferStatus.PAUSED);
    });

    it('the daily anonymisation of a closed account: the hold follows the account', async () => {
      await userModel.collection.updateOne(
        { _id: owner },
        { $set: { status: UserStatus.DELETED, deletedAt: new Date(Date.now() - 40 * DAY_MS) } },
      );
      await ownerHold.syncOwner(owner.toHexString());

      expect(await users.anonymizeClosedAccounts()).toMatchObject({ anonymized: 1 });
      await settle();

      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.ANONYMIZED });
    });

    it('a closed account restored: released at once', async () => {
      const offer = await put(OfferStatus.ACTIVE);
      await users.softDelete(owner.toHexString(), 'Closing my account', AUDIT);
      await settle();

      await users.restore(owner.toHexString(), AUDIT, {
        adminId: adminId.toHexString(),
        adminEmail: 'admin@test.tn',
      });
      await settle();

      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
    });

    it('an order for a shop whose owner row is closed but still says ACTIVE is refused', async () => {
      await userModel.collection.updateOne({ _id: owner }, { $set: { deletedAt: new Date() } });
      const offer = await put(OfferStatus.ACTIVE);

      expect(await placeOrder(offer).catch((e: unknown) => refusal(e))).toEqual(NOT_TRADING);
      expect(await orderModel.countDocuments({})).toBe(0);
    });
  });

  // ─── Putting an offer on sale reads the owner now ─────────────────────────

  describe('putting an offer on sale reads the owner now, not only the stored hold', () => {
    it('the owner left ACTIVE and no hold is written yet: refused, and the hold written', async () => {
      const draft = await put(OfferStatus.DRAFT, { isActive: false });
      await writeStatus(UserStatus.SUSPENDED);

      const r = await send(MANAGER, `/offers/${draft.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(reply(r)).toEqual(HELD);
      expect(await statusOf(draft)).toBe(OfferStatus.DRAFT);
      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.SUSPENDED });
    });

    it('the owner leaves ACTIVE after the gate, before the write: refused, never on sale', async () => {
      const draft = await put(OfferStatus.DRAFT, { isActive: false });
      const writer = offers as unknown as {
        writeWithEffects: (...args: never[]) => Promise<unknown>;
      };
      const writeWithEffects = writer.writeWithEffects.bind(offers);
      jest.spyOn(writer, 'writeWithEffects').mockImplementationOnce(async (...args) => {
        await writeStatus(UserStatus.BLOCKED);
        const written = await writeWithEffects(...args);
        return written;
      });

      const outcome = await offers
        .updateStatus(draft.toHexString(), OfferStatus.ACTIVE, MANAGER)
        .catch((e: unknown) => refusal(e));

      expect(outcome).toEqual(HELD);
      expect(await onSaleIn()).toBe(0);
    });

    it('a hold left behind by an owner ACTIVE again: the publication goes through and lifts it', async () => {
      const held = await put(OfferStatus.ACTIVE);
      await adminSets(UserStatus.SUSPENDED);
      await writeStatus(UserStatus.ACTIVE);
      const draft = await put(OfferStatus.DRAFT, { isActive: false });

      const r = await send(MANAGER, `/offers/${draft.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(reply(r)).toEqual(OK);
      expect(await statusOf(draft)).toBe(OfferStatus.ACTIVE);
      expect(await statusOf(held)).toBe(OfferStatus.ACTIVE);
      expect((await storedShop())['ownerHold']).toBeUndefined();
    });

    it("a hold left behind by an owner ACTIVE again: the shop's Resume goes through", async () => {
      const path = `/establishments/${shop.toHexString()}/orders`;
      expect(reply(await send(MANAGER, `${path}/pause`))).toEqual(OK);
      await adminSets(UserStatus.SUSPENDED);
      await writeStatus(UserStatus.ACTIVE);

      expect(reply(await send(MANAGER, `${path}/resume`))).toEqual(OK);
      expect((await storedShop())['ownerHold']).toBeUndefined();
      expect((await storedShop())['ordersPause']).toBeUndefined();
    });

    it("a hold left behind by an owner ACTIVE again: an offer's own Resume goes through and lifts it", async () => {
      const offer = await put(OfferStatus.PAUSED, {
        pause: { scope: 'offer', at: new Date(), by: owner },
      });
      await establishmentModel.collection.updateOne(
        { _id: shop },
        { $set: { ownerHold: { at: new Date(), status: UserStatus.SUSPENDED } } },
      );

      expect(reply(await send(MANAGER, `/offers/${offer.toHexString()}/resume`))).toEqual(OK);
      expect(await statusOf(offer)).toBe(OfferStatus.ACTIVE);
      expect((await storedShop())['ownerHold']).toBeUndefined();
    });

    it('an administrator publishing for a shop whose owner left ACTIVE, no hold yet: refused, the hold written', async () => {
      const draft = await put(OfferStatus.DRAFT, { isActive: false });
      await writeStatus(UserStatus.PENDING);

      const r = await send(ADMIN, `/offers/${draft.toHexString()}/status`, {
        status: OfferStatus.ACTIVE,
      });

      expect(reply(r)).toEqual(HELD);
      expect(await statusOf(draft)).toBe(OfferStatus.DRAFT);
      expect((await storedShop())['ownerHold']).toMatchObject({ status: UserStatus.PENDING });
    });

    it('a draft is still prepared in a held shop: only selling stops', async () => {
      await adminSets(UserStatus.SUSPENDED);

      const r = await send(
        MANAGER,
        '/offers',
        {
          title: 'Panier du soir',
          description: 'Viennoiseries et pain du jour, a recuperer avant la fermeture.',
          establishmentId: shop.toHexString(),
          type: 'surprise_bag',
          pricing: { originalPrice: 20, discountedPrice: 8 },
          totalQuantity: 4,
          availableFrom: new Date(Date.now() + HOUR_MS).toISOString(),
          availableUntil: new Date(Date.now() + 3 * HOUR_MS).toISOString(),
          pickupTimeSlots: [{ startTime: '10:00', endTime: '12:00' }],
          isPickupToday: true,
          timezone: 'Africa/Tunis',
        },
        'POST',
      );

      expect(r.status).toBe(201);
      expect(await offerModel.countDocuments({ status: OfferStatus.DRAFT })).toBe(1);
      expect(await onSaleIn()).toBe(0);
    });
  });

  // ─── A store stop during the hold ─────────────────────────────────────────

  describe('a store stop during the hold', () => {
    it("withdraws the offers the hold paused, as it does those on sale; the shop's own pauses stay", async () => {
      const heldOffer = await put(OfferStatus.ACTIVE);
      const byItself = await pausedByItself();
      await adminSets(UserStatus.SUSPENDED);
      const byShop = await put(OfferStatus.PAUSED, {
        pause: { scope: 'shop', at: new Date(), by: manager },
      });

      await offers.deactivateEstablishmentOffers(shop.toHexString(), 'Store suspended');

      expect(await statusOf(heldOffer)).toBe(OfferStatus.SUSPENDED);
      expect(await statusOf(byItself)).toBe(OfferStatus.PAUSED);
      expect(await statusOf(byShop)).toBe(OfferStatus.PAUSED);

      // The owner back: nothing the stop withdrew comes back.
      await adminSets(UserStatus.ACTIVE);
      expect(await statusOf(heldOffer)).toBe(OfferStatus.SUSPENDED);
    });
  });

  describe("an owner's shops synced one by one", () => {
    it("one shop's sync throwing does not stop the owner's other shops", async () => {
      await writeStatus(UserStatus.SUSPENDED);
      const sync = ownerHold.syncShop.bind(ownerHold);
      jest.spyOn(ownerHold, 'syncShop').mockImplementation(async id => {
        if (id.equals(shop)) {
          throw new Error('write conflict');
        }
        const done = await sync(id);
        return done;
      });

      const synced = await ownerHold.syncOwner(owner.toHexString());

      expect(synced.map(done => [String(done._id), done.action])).toEqual([
        [secondShop.toHexString(), 'held'],
      ]);
      expect((await storedShop(secondShop))['ownerHold']).toBeDefined();
    });
  });
});
