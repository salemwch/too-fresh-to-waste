/**
 * The order handover code, over HTTP against a real MongoDB replica set.
 *
 * One code per order proves the food reached the person who ordered it
 * (`.claude/work/order-handover-code.md`):
 * - pickup: the consumer types it at the shop (`PATCH /orders/:id/confirm-pickup`).
 *   Only the consumer, merchant, location manager and admin who may hand the
 *   order over reach the code check; anyone else is refused before the order's
 *   lock, status or expiry is revealed, and never counts a failed attempt.
 * - delivery: the consumer holds the code and the driver types it at the door
 *   (`POST /drivers/orders/:id/deliver`, body `{ deliveryCode }`).
 * - the consumer sees `deliveryCode` on their own delivery order only; a driver
 *   response never carries `pickupDetails.pickupCode` or `qrCode`.
 *
 * Real: OrdersController and DriversController with RolesGuard and the app's
 * validation pipe, filter and envelope; OrdersService, DriversService,
 * DriverCashService and CommissionService on the database.
 * Stand-ins: the JWT guard (the caller is the `x-test-user` header), the rate
 * limiters, the payout ledger and Konnect wallet (online pickups only), the
 * event bus, the delivery-timeout queue, push notifications, caches, logging.
 *
 *   pnpm --filter @foodwaste/backend test:db:local test/flows/order-handover-code
 */

import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { JwtAuthGuard } from '../../src/auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../src/common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../src/common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../src/common/guards/app-version.guard';
import { QueryComplexityGuard } from '../../src/common/guards/query-complexity.guard';
import { UserThrottlerGuard } from '../../src/common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../src/common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../src/common/services/logger.service';
import { DriversController } from '../../src/drivers/drivers.controller';
import { DriversService } from '../../src/drivers/drivers.service';
import {
  DriverCashHandoverSchema,
  type DriverCashHandoverDocument,
} from '../../src/drivers/schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCashSchema,
  type DriverDeliveryCashDocument,
} from '../../src/drivers/schemas/driver-delivery-cash.schema';
import {
  DriverFloatMovementSchema,
  type DriverFloatMovementDocument,
} from '../../src/drivers/schemas/driver-float-movement.schema';
import {
  DriverProfileSchema,
  type DriverProfileDocument,
} from '../../src/drivers/schemas/driver-profile.schema';
import { DriverCashService } from '../../src/drivers/services/driver-cash.service';
import { DriverReportsService } from '../../src/drivers/services/driver-reports.service';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../src/establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../src/merchant-sales/merchant-sales.service';
import { OfferSchema, type OfferDocument } from '../../src/offers/schemas/offer.schema';
import { PickupThrottlerGuard } from '../../src/orders/guards/pickup-throttler.guard';
import { OrdersController } from '../../src/orders/order.controller';
import { OrdersService } from '../../src/orders/order.service';
import { recordFailedCodeAttempt } from '../../src/orders/utils/failed-code-attempt.util';
import {
  OrderSchema,
  OrderStatus,
  type OrderDocument,
} from '../../src/orders/schemas/order.schema';
import {
  CommissionLedgerSchema,
  type CommissionLedgerDocument,
} from '../../src/payments/schemas/commission-ledger.schema';
import {
  PaymentSchema,
  PaymentStatus,
  type PaymentDocument,
} from '../../src/payments/schemas/payment.schema';
import {
  PlatformTransactionSchema,
  type PlatformTransactionDocument,
} from '../../src/payments/schemas/platform-transaction.schema';
import { CommissionService } from '../../src/payments/services/commission.service';
import { KonnectOrderService } from '../../src/payments/services/konnect-order.service';
import { UnpaidOrderService } from '../../src/payments/services/unpaid-order.service';
import { UserSchema } from '../../src/users/schemas/user.schema';
import { requireMongoTestUri } from '../helpers/mongo-test-uri';

const MONGO_URI = requireMongoTestUri();

const CODE = '7395';
const WRONG = '1111';
const SUBTOTAL = 10;
const DELIVERY_FEE = 4;
const HOUR = 60 * 60 * 1000;
/** The first build with the 4-digit code, as MIN_ANDROID_VERSION_CODE would be set. */
const MIN_BUILD = 40;
/** A lock as the attempt counter leaves it, with everything that must stay private. */
const LOCK = {
  pickupLocked: true,
  pickupLockedAt: new Date(),
  pickupLockedReason: 'Locked after 5 failed code attempts',
  failedPickupAttempts: 5,
  lastFailedPickupAt: new Date(),
};
/** Where every seeded shop stands, and where the drivers ask from. */
const SHOP = { lat: 36.8065, lng: 10.1815 };

const noopLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

type Method = 'cash' | 'online';

interface Seeded {
  orderId: Types.ObjectId;
  customerId: Types.ObjectId;
  merchantId: Types.ObjectId;
  establishmentId: Types.ObjectId;
  offerId: Types.ObjectId;
  qrCode: string;
}

interface Reply {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

describe('order handover code - HTTP, real MongoDB', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let paymentModel: Model<PaymentDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let cashModel: Model<DriverDeliveryCashDocument>;
  let profileModel: Model<DriverProfileDocument>;
  let orders: OrdersService;
  let eventBus: { emit: jest.Mock };
  let deliveryQueue: { add: jest.Mock; getJob: jest.Mock };
  let statsCache: { delByPrefix: jest.Mock };
  let driverNotifications: Record<string, jest.Mock>;
  let app: INestApplication;
  let base: string;

  /** Stands in for JwtAuthGuard: `x-test-user` is `userId:role[:assignedEstablishmentId]`. */
  const testAuth: CanActivate = {
    canActivate: (context: ExecutionContext) => {
      const req = context.switchToHttp().getRequest<{
        headers: Record<string, string | undefined>;
        user?: unknown;
      }>();
      const [userId, role, assignedEstablishmentId] = (req.headers['x-test-user'] ?? '').split(':');
      if (!userId) {
        return false;
      }
      req.user = {
        userId,
        role,
        email: 'x@test.local',
        ...(assignedEstablishmentId ? { assignedEstablishmentId } : {}),
      };
      return true;
    },
  };
  const allow: CanActivate = { canActivate: () => true };

  const as = (id: Types.ObjectId | string, role: UserRole, estId?: Types.ObjectId): string =>
    `${id.toString()}:${role}${estId ? `:${estId.toString()}` : ''}`;

  const call = async (
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    user: string,
    body?: unknown,
    headers: Record<string, string> = {},
  ): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-user': user, ...headers },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, text };
  };

  // ─── Fixtures ─────────────────────────────────────────────────────────────

  const seed = async (opts: {
    mode: 'pickup' | 'delivery';
    status: OrderStatus;
    code?: string;
    method?: Method;
    driverId?: Types.ObjectId;
    extra?: Record<string, unknown>;
  }): Promise<Seeded> => {
    const orderId = new Types.ObjectId();
    const customerId = new Types.ObjectId();
    const merchantId = new Types.ObjectId();
    const establishmentId = new Types.ObjectId();
    const offerId = new Types.ObjectId();
    const delivery = opts.mode === 'delivery';
    const online = opts.method === 'online';
    const fee = delivery ? DELIVERY_FEE : 0;
    const qrCode = `QR-${orderId.toString()}`;

    await connection.collection('users').insertMany([
      { _id: customerId, firstName: 'Amel', email: `c-${orderId.toString()}@test.tn` },
      { _id: merchantId, firstName: 'Karim', email: `m-${orderId.toString()}@test.tn` },
    ]);
    await establishmentModel.collection.insertOne({
      _id: establishmentId,
      name: 'Boulangerie Test',
      ownerId: merchantId,
      commissionDue: 0,
    } as never);
    await offerModel.collection.insertOne({
      _id: offerId,
      title: 'Panier surprise',
      reservedQuantity: 1,
      soldQuantity: 0,
    } as never);
    await orderModel.collection.insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId,
      merchantId,
      establishmentId,
      status: opts.status,
      deliveryMode: opts.mode,
      paymentStatus: online ? 'paid' : 'pending',
      ...(online ? { paymentProvider: 'konnect' } : {}),
      paymentDetails: {
        method: online ? 'online' : delivery ? 'pay_on_delivery' : 'cash_on_pickup',
        amount: SUBTOTAL + fee,
        currency: 'TND',
      },
      paymentControl: delivery
        ? { controlledBy: 'TFTW', collector: online ? 'PAYMENT_GATEWAY' : 'DRIVER' }
        : { controlledBy: 'MERCHANT', collector: 'MERCHANT' },
      pricing: {
        subtotal: SUBTOTAL,
        discountAmount: 0,
        taxAmount: 0,
        deliveryFee: fee,
        total: SUBTOTAL + fee,
        currency: 'TND',
      },
      ...(delivery
        ? {
            deliveryFee: fee,
            driverEarnings: 3.2,
            platformDeliveryCommission: 0.8,
            establishmentAddress: {
              street: '1 rue Test',
              city: 'Tunis',
              coordinates: { type: 'Point', coordinates: [SHOP.lng, SHOP.lat] },
            },
            collectionStartTime: new Date(Date.now() - HOUR),
            collectionEndTime: new Date(Date.now() + HOUR),
          }
        : {}),
      ...(opts.driverId ? { driverId: opts.driverId, driverAssignedAt: new Date() } : {}),
      items: [
        {
          offerId,
          offerTitle: 'Panier surprise',
          quantity: 1,
          unitPrice: SUBTOTAL,
          originalPrice: SUBTOTAL * 2,
          discountAmount: SUBTOTAL,
          totalPrice: SUBTOTAL,
        },
      ],
      pickupDetails: {
        pickupCode: opts.code ?? CODE,
        qrCode,
        scheduledDate: new Date(),
        timeSlot: { startTime: '18:00', endTime: '19:00' },
      },
      expiresAt: new Date(Date.now() + HOUR),
      createdAt: new Date(),
      ...opts.extra,
    } as never);
    if (online) {
      await paymentModel.collection.insertOne({
        orderId,
        status: PaymentStatus.HELD,
        amount: SUBTOTAL + fee,
        merchantTransactionId: `MTX-${orderId.toString()}`,
      } as never);
    }
    return { orderId, customerId, merchantId, establishmentId, offerId, qrCode };
  };

  const onlineDriver = async (): Promise<Types.ObjectId> => {
    const driverId = new Types.ObjectId();
    await profileModel.collection.insertOne({
      userId: driverId,
      cin: `CIN-${driverId.toString()}`,
      address: 'Tunis',
      isOnline: true,
    } as never);
    return driverId;
  };

  const raw = async (orderId: Types.ObjectId) => {
    const order = await orderModel.findById(orderId).lean();
    return {
      status: order?.status,
      paymentStatus: order?.paymentStatus,
      attempts: order?.failedPickupAttempts ?? 0,
      locked: order?.pickupLocked === true,
    };
  };

  const stockOf = async (offerId: Types.ObjectId) => {
    const offer = await offerModel.findById(offerId).lean();
    return { reserved: offer?.reservedQuantity, sold: offer?.soldQuantity };
  };

  /**
   * Runs `work` in the gap between confirmPickup's checks and its claim: the
   * claim's transaction is the next session the order model's connection opens.
   */
  const beforeNextPickupClaim = (work: () => Promise<void>): jest.SpyInstance => {
    const start = orderModel.db.startSession.bind(orderModel.db);
    return jest.spyOn(orderModel.db, 'startSession').mockImplementationOnce(async () => {
      await work();
      const session = await start();
      return session;
    });
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_handover_code_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    const model = <T>(name: string, schema: mongoose.Schema) =>
      connection.model(name, schema) as unknown as Model<T>;
    orderModel = model<OrderDocument>('Order', OrderSchema);
    offerModel = model<OfferDocument>('Offer', OfferSchema);
    paymentModel = model<PaymentDocument>('Payment', PaymentSchema);
    establishmentModel = model<EstablishmentDocument>('Establishment', EstablishmentSchema);
    cashModel = model<DriverDeliveryCashDocument>('DriverDeliveryCash', DriverDeliveryCashSchema);
    profileModel = model<DriverProfileDocument>('DriverProfile', DriverProfileSchema);
    // The driver routes populate the customer.
    model('User', UserSchema);
    const ledgerModel = model<CommissionLedgerDocument>('CommissionLedger', CommissionLedgerSchema);
    const platformTxModel = model<PlatformTransactionDocument>(
      'PlatformTransaction',
      PlatformTransactionSchema,
    );
    const handoverModel = model<DriverCashHandoverDocument>(
      'DriverCashHandover',
      DriverCashHandoverSchema,
    );
    const floatModel = model<DriverFloatMovementDocument>(
      'DriverFloatMovement',
      DriverFloatMovementSchema,
    );

    // Collections must exist before a transaction writes to them; the 2dsphere
    // index is what the driver pool's $near reads.
    await Promise.all(
      [
        orderModel,
        offerModel,
        paymentModel,
        establishmentModel,
        ledgerModel,
        platformTxModel,
        cashModel,
        handoverModel,
        floatModel,
        profileModel,
      ].map(async m => {
        await m.createCollection();
        await m.syncIndexes();
      }),
    );

    const commission = Object.create(CommissionService.prototype) as CommissionService;
    Object.assign(commission, {
      establishmentModel,
      ledgerModel,
      orderModel,
      platformTxModel,
      configService: {
        get: (key: string) =>
          key === 'COMMISSION_MODEL_EFFECTIVE_AT' ? '2026-01-01T00:00:00+01:00' : undefined,
      },
      logger: noopLogger(),
    });

    eventBus = { emit: jest.fn().mockResolvedValue(undefined) };
    orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      paymentModel,
      commissionService: commission,
      payoutService: { findByOrderId: jest.fn(), createLedgerEntry: jest.fn() },
      konnectOrderService: { processPickupConfirmation: jest.fn() },
      eventBus,
      appLogger: noopLogger(),
      cacheService: { delByPrefix: jest.fn().mockResolvedValue(undefined) },
    });

    const driverCash = new DriverCashService(
      connection,
      orderModel,
      cashModel,
      handoverModel,
      floatModel,
      paymentModel,
      commission,
      offerModel,
    );
    statsCache = { delByPrefix: jest.fn().mockResolvedValue(0) };
    deliveryQueue = {
      add: jest.fn().mockResolvedValue(undefined),
      getJob: jest.fn().mockResolvedValue(null),
    };
    driverNotifications = {
      notifyCustomerDriverAssigned: jest.fn(),
      notifyCustomerOrderPickedUp: jest.fn(),
      notifyCustomerOrderDelivered: jest.fn(),
    };
    const drivers = new DriversService(
      orderModel,
      profileModel,
      deliveryQueue as never,
      { get: () => undefined } as never,
      driverNotifications as never,
      driverCash,
      eventBus as never,
      statsCache as never,
      commission, // the pool's and active order's pay estimate
      // The FAILURE row a failed delivery writes; proven in drivers/__tests__/driver-reports.
      { recordFailure: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never, // DriverTrailService
    );

    const moduleRef = await Test.createTestingModule({
      controllers: [OrdersController, DriversController],
      providers: [
        { provide: OrdersService, useValue: orders },
        { provide: DriversService, useValue: drivers },
        // DriversController's report route; this flow files no report.
        { provide: DriverReportsService, useValue: {} },
        { provide: AppLoggerService, useValue: noopLogger() },
        { provide: KonnectOrderService, useValue: {} },
        { provide: MerchantSalesService, useValue: { cutoff: () => new Date('2026-01-01') } },
        {
          provide: UnpaidOrderService,
          useValue: { checkOrderPayment: jest.fn().mockResolvedValue(undefined) },
        },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(testAuth)
      .overrideGuard(PickupThrottlerGuard)
      .useValue(allow)
      .overrideGuard(UserThrottlerGuard)
      .useValue(allow)
      .overrideGuard(QueryComplexityGuard)
      .useValue(allow)
      // The real guard, so the routes that carry it are proved to carry it. It
      // only reads mobile requests, and only the version tests below send one.
      .overrideGuard(AppVersionGuard)
      .useValue(new AppVersionGuard({ get: () => MIN_BUILD } as never))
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

  beforeEach(() => {
    jest.clearAllMocks();
  });

  // ─── confirm-pickup ───────────────────────────────────────────────────────

  describe('PATCH /orders/:id/confirm-pickup', () => {
    const confirm = async (s: Seeded, user: string, body: object): Promise<Reply> => {
      const reply = await call(
        'PATCH',
        `/orders/${s.orderId.toString()}/confirm-pickup`,
        user,
        body,
      );
      return reply;
    };

    /**
     * Every caller the route can meet, with the credential it would send.
     * `owns` = may hand this order over; the merchant's credential is its QR.
     */
    interface Actor {
      owns: boolean;
      /** The code a stranger is refused with. */
      refusal?: string;
      user: (s: Seeded) => string;
      body: (s: Seeded, right: boolean) => object;
    }
    const ACTORS: Record<string, Actor> = {
      'the consumer who ordered': {
        owns: true,
        user: s => as(s.customerId, UserRole.CONSUMER),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
      'another consumer': {
        owns: false,
        refusal: 'PICKUP_OWNER_ONLY',
        user: () => as(new Types.ObjectId(), UserRole.CONSUMER),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
      'the merchant': {
        owns: true,
        user: s => as(s.merchantId, UserRole.MERCHANT),
        body: (s, right) => ({ pickupCode: WRONG, qrCode: right ? s.qrCode : 'QR-WRONG' }),
      },
      'another merchant': {
        owns: false,
        refusal: 'PICKUP_MERCHANT_ONLY',
        user: () => as(new Types.ObjectId(), UserRole.MERCHANT),
        body: (s, right) => ({ pickupCode: WRONG, qrCode: right ? s.qrCode : 'QR-WRONG' }),
      },
      "the shop's location manager": {
        owns: true,
        user: s => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, s.establishmentId),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
      "another shop's location manager": {
        owns: false,
        refusal: 'PICKUP_MERCHANT_ONLY',
        user: () => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, new Types.ObjectId()),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
      'a location manager with no shop': {
        owns: false,
        refusal: 'PICKUP_MERCHANT_ONLY',
        user: () => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
      'an admin': {
        owns: true,
        user: () => as(new Types.ObjectId(), UserRole.ADMIN),
        body: (_s, right) => ({ pickupCode: right ? CODE : WRONG }),
      },
    };
    const OWNERS = Object.entries(ACTORS)
      .filter(([, a]) => a.owns)
      .map(([name]) => name);
    const STRANGERS = Object.entries(ACTORS)
      .filter(([, a]) => !a.owns)
      .map(([name]) => name);
    const actorNamed = (name: string): Actor => {
      const actor = ACTORS[name];
      if (!actor) {
        throw new Error(`unknown actor ${name}`);
      }
      return actor;
    };

    it.each(OWNERS)('%s confirms with the right code', async actor => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const a = actorNamed(actor);

      const res = await confirm(s, a.user(s), a.body(s, true));

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.PICKED_UP,
        paymentStatus: 'paid',
        attempts: 0,
      });
      expect(await stockOf(s.offerId)).toEqual({ reserved: 0, sold: 1 });
    });

    it.each(OWNERS)('%s with a wrong code: 400, one attempt counted', async actor => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const a = actorNamed(actor);

      const res = await confirm(s, a.user(s), a.body(s, false));

      expect(res.status).toBe(400);
      expect(res.body['code']).toBe('PICKUP_CODE_INVALID');
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.READY_FOR_PICKUP,
        attempts: 1,
        locked: false,
      });
    });

    describe.each([true, false])('right code: %s', right => {
      it.each(STRANGERS)('%s is refused with 403 and counts nothing', async actor => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
        const a = actorNamed(actor);

        const res = await confirm(s, a.user(s), a.body(s, right));

        expect([res.status, res.body['code']]).toEqual([403, a.refusal]);
        expect(await raw(s.orderId)).toEqual({
          status: OrderStatus.READY_FOR_PICKUP,
          paymentStatus: 'pending',
          attempts: 0,
          locked: false,
        });
        expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
      });
    });

    it.each([UserRole.DRIVER, UserRole.MODERATOR])(
      'a %s is refused before the order is read, even with the right code',
      async role => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        const res = await confirm(s, as(new Types.ObjectId(), role), { pickupCode: CODE });
        // An order that does not exist answers the same 403, not 404.
        const missing = await call(
          'PATCH',
          `/orders/${new Types.ObjectId().toString()}/confirm-pickup`,
          as(new Types.ObjectId(), role),
          { pickupCode: CODE },
        );

        expect(res.status).toBe(403);
        expect(missing.status).toBe(403);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.READY_FOR_PICKUP,
          attempts: 0,
        });
      },
    );

    it("a stranger's five wrong codes leave the order unlocked for its customer", async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const stranger = as(new Types.ObjectId(), UserRole.CONSUMER);

      for (let i = 0; i < 6; i++) {
        expect((await confirm(s, stranger, { pickupCode: WRONG })).status).toBe(403);
      }

      expect(await raw(s.orderId)).toMatchObject({ attempts: 0, locked: false });
      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: CODE });
      expect(res.status).toBe(200);
    });

    it('a stranger never learns the order is locked, its status or its expiry', async () => {
      const locked = await seed({
        mode: 'pickup',
        status: OrderStatus.READY_FOR_PICKUP,
        extra: { pickupLocked: true, pickupLockedAt: new Date(), failedPickupAttempts: 5 },
      });
      const done = await seed({ mode: 'pickup', status: OrderStatus.PICKED_UP });
      const expired = await seed({
        mode: 'pickup',
        status: OrderStatus.READY_FOR_PICKUP,
        extra: { expiresAt: new Date(Date.now() - HOUR) },
      });
      const delivery = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });

      for (const s of [locked, done, expired, delivery]) {
        const res = await confirm(s, as(new Types.ObjectId(), UserRole.CONSUMER), {
          pickupCode: CODE,
        });
        expect([res.status, res.body['code']]).toEqual([403, 'PICKUP_OWNER_ONLY']);
      }
      // Its customer is told.
      const owner = await confirm(locked, as(locked.customerId, UserRole.CONSUMER), {
        pickupCode: CODE,
      });
      expect([owner.status, owner.body['code']]).toEqual([403, 'PICKUP_LOCKED']);
    });

    it('five wrong codes from the customer lock it; the right code is then refused', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const owner = as(s.customerId, UserRole.CONSUMER);

      for (let i = 0; i < 4; i++) {
        const wrong = await confirm(s, owner, { pickupCode: WRONG });
        expect([wrong.status, wrong.body['code']]).toEqual([400, 'PICKUP_CODE_INVALID']);
      }
      // The attempt that reaches the lock says so itself.
      const fifth = await confirm(s, owner, { pickupCode: WRONG });
      expect([fifth.status, fifth.body['code']]).toEqual([403, 'PICKUP_LOCKED']);
      // The app shows when it locked and offers support from these.
      const lockDetails = { lockedAt: expect.any(String), contactSupport: true };
      expect(fifth.body['details']).toEqual(lockDetails);

      const res = await confirm(s, owner, { pickupCode: CODE });

      expect([res.status, res.body['code']]).toEqual([403, 'PICKUP_LOCKED']);
      expect(res.body['details']).toEqual(lockDetails);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.READY_FOR_PICKUP,
        attempts: 5,
        locked: true,
      });
    });

    it('a lock landing between the check and the claim: the right code answers locked', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const spy = beforeNextPickupClaim(async () => {
        await orderModel.collection.updateOne({ _id: s.orderId }, { $set: { pickupLocked: true } });
      });

      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: CODE });
      spy.mockRestore();

      expect([res.status, res.body['code']]).toEqual([403, 'PICKUP_LOCKED']);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.READY_FOR_PICKUP });
      expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
    });

    it('a claim lost to another confirmation is still "already done", not locked', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const spy = beforeNextPickupClaim(async () => {
        await orderModel.collection.updateOne(
          { _id: s.orderId },
          { $set: { status: OrderStatus.PICKED_UP } },
        );
      });

      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: CODE });
      spy.mockRestore();

      expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_ALREADY_DONE']);
      expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
    });

    it('counts concurrent wrong codes exactly, and locks at five', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const owner = as(s.customerId, UserRole.CONSUMER);

      const results = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const reply = await confirm(s, owner, { pickupCode: WRONG });
          return reply;
        }),
      );

      // Four answer "wrong code"; the fifth reaches the lock, and the rest find
      // it, so all of those answer locked.
      expect(results.map(r => r.status).sort()).toEqual([400, 400, 400, 400, 403, 403, 403, 403]);
      expect(await raw(s.orderId)).toMatchObject({ attempts: 5, locked: true });
    });

    it.each([
      ['a new four-digit code with a leading zero', '0427'],
      ['an open order still holding a six-digit code', '482913'],
    ])('confirms %s', async (_label, code) => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP, code });

      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: code });

      expect(res.status).toBe(200);
    });

    it.each([
      ['three digits', '427'],
      ['five digits', '04271'],
    ])('refuses %s before reading the order', async (_label, code) => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: code });

      expect(res.status).toBe(400);
      expect(await raw(s.orderId)).toMatchObject({ attempts: 0 });
    });

    it("never sends the code back in the consumer's confirmation", async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), { pickupCode: CODE });

      expect(res.status).toBe(200);
      const data = res.body['data'] as Record<string, unknown>;
      expect(data['pickupDetails']).not.toHaveProperty('pickupCode');
      expect(data).not.toHaveProperty('deliveryCode');
    });

    it('the merchant with the right code but no QR: 403, nothing moved, nothing counted', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await confirm(s, as(s.merchantId, UserRole.MERCHANT), { pickupCode: CODE });

      expect([res.status, res.body['code']]).toEqual([403, 'PICKUP_QR_REQUIRED']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.READY_FOR_PICKUP,
        attempts: 0,
      });
    });

    it("an admin's confirmation returns the order as stored, its code included", async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await confirm(s, as(new Types.ObjectId(), UserRole.ADMIN), { pickupCode: CODE });

      expect(res.status).toBe(200);
      const data = res.body['data'] as Record<string, unknown>;
      expect(data['pickupDetails']).toHaveProperty('pickupCode', CODE);
    });

    describe('each role answers with its own credential, in the check and in the claim', () => {
      it("a consumer's wrong code with their own real QR is refused and counts an attempt", async () => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), {
          pickupCode: WRONG,
          qrCode: s.qrCode,
        });

        expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_CODE_INVALID']);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.READY_FOR_PICKUP,
          attempts: 1,
        });
        expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
      });

      it('a QR sent by a consumer is ignored: the right code with a fake QR confirms', async () => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        const res = await confirm(s, as(s.customerId, UserRole.CONSUMER), {
          pickupCode: CODE,
          qrCode: 'QR-FAKE',
        });

        expect(res.status).toBe(200);
        expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.PICKED_UP, attempts: 0 });
      });

      it("a merchant's fake QR with the right pickup code is refused and counts an attempt", async () => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        const res = await confirm(s, as(s.merchantId, UserRole.MERCHANT), {
          pickupCode: CODE,
          qrCode: 'QR-FAKE',
        });

        expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_CODE_INVALID']);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.READY_FOR_PICKUP,
          attempts: 1,
        });
      });

      it.each<[string, (s: Seeded) => string]>([
        [
          'a location manager',
          s => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, s.establishmentId),
        ],
        ['an admin', () => as(new Types.ObjectId(), UserRole.ADMIN)],
      ])('%s answers with the code: a wrong one with the real QR is refused', async (_l, user) => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        const res = await confirm(s, user(s), { pickupCode: WRONG, qrCode: s.qrCode });

        expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_CODE_INVALID']);
        expect(await raw(s.orderId)).toMatchObject({ attempts: 1 });
      });

      it.each<[string, 'pickupCode' | 'qrCode', (s: Seeded) => string, (s: Seeded) => object]>([
        [
          "a consumer's",
          'pickupCode',
          s => as(s.customerId, UserRole.CONSUMER),
          () => ({ pickupCode: CODE }),
        ],
        [
          "a merchant's",
          'qrCode',
          s => as(s.merchantId, UserRole.MERCHANT),
          s => ({ pickupCode: WRONG, qrCode: s.qrCode }),
        ],
      ])('the claim itself repeats %s credential', async (_label, field, user, body) => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
        // The stored credential moves after the check, before the claim.
        const spy = beforeNextPickupClaim(async () => {
          await orderModel.collection.updateOne(
            { _id: s.orderId },
            { $set: { [`pickupDetails.${field}`]: 'CHANGED' } },
          );
        });

        const res = await confirm(s, user(s), body(s));
        spy.mockRestore();

        expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_ALREADY_DONE']);
        expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.READY_FOR_PICKUP });
      });
    });

    // @Roles stops these two over HTTP (see the 403 test above): this is the
    // service's own refusal, for a caller that reaches it another way.
    it.each([UserRole.DRIVER, UserRole.MODERATOR])(
      'the service itself refuses a %s even with the right code',
      async role => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

        await expect(
          orders.confirmPickup(
            s.orderId.toString(),
            { pickupCode: CODE },
            new Types.ObjectId().toString(),
            role,
          ),
        ).rejects.toMatchObject({ status: 403, response: { code: 'FORBIDDEN' } });
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.READY_FOR_PICKUP,
          attempts: 0,
        });
      },
    );
  });

  // ─── unlock-pickup ────────────────────────────────────────────────────────

  describe('PATCH /orders/:id/unlock-pickup', () => {
    const unlock = async (s: Seeded, user: string): Promise<Reply> => {
      const reply = await call('PATCH', `/orders/${s.orderId.toString()}/unlock-pickup`, user);
      return reply;
    };

    const ALLOWED: Array<[string, (s: Seeded) => string]> = [
      ['an admin, on any order', () => as(new Types.ObjectId(), UserRole.ADMIN)],
      ['its merchant', s => as(s.merchantId, UserRole.MERCHANT)],
      [
        'the location manager of its shop',
        s => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, s.establishmentId),
      ],
    ];
    const REFUSED: Array<[string, (s: Seeded) => string]> = [
      ['another merchant', () => as(new Types.ObjectId(), UserRole.MERCHANT)],
      [
        "another shop's location manager",
        () => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, new Types.ObjectId()),
      ],
      [
        'a location manager with no shop',
        () => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER),
      ],
      [
        "a location manager carrying only the merchant's user id",
        s => as(s.merchantId, UserRole.LOCATION_MANAGER),
      ],
    ];

    describe.each(['pickup', 'delivery'] as const)('a locked %s order', mode => {
      const statusOf =
        mode === 'pickup' ? OrderStatus.READY_FOR_PICKUP : OrderStatus.OUT_FOR_DELIVERY;

      it.each(ALLOWED)('%s unlocks it: 200, counter cleared', async (_label, user) => {
        const s = await seed({ mode, status: statusOf, extra: LOCK });

        const res = await unlock(s, user(s));

        expect(res.status).toBe(200);
        expect(await raw(s.orderId)).toMatchObject({
          status: statusOf,
          attempts: 0,
          locked: false,
        });
      });

      it.each(REFUSED)('%s is refused: 403, still locked', async (_label, user) => {
        const s = await seed({ mode, status: statusOf, extra: LOCK });

        const res = await unlock(s, user(s));

        expect([res.status, res.body['code']]).toEqual([403, 'ORDER_NOT_YOURS']);
        expect(await raw(s.orderId)).toMatchObject({ attempts: 5, locked: true });
      });
    });

    it.each(REFUSED)('%s does not learn that an order is not locked', async (_label, user) => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await unlock(s, user(s));

      expect([res.status, res.body['code']]).toEqual([403, 'ORDER_NOT_YOURS']);
    });

    it('an order that is not locked: 400 for those who may unlock it', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      const res = await unlock(s, as(new Types.ObjectId(), UserRole.ADMIN));

      expect([res.status, res.body['code']]).toEqual([400, 'ORDER_NOT_LOCKED']);
    });

    it.each([UserRole.CONSUMER, UserRole.DRIVER, UserRole.MODERATOR])(
      'a %s never reaches it',
      async role => {
        const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP, extra: LOCK });

        const res = await unlock(s, as(s.customerId, role));

        expect(res.status).toBe(403);
        expect(await raw(s.orderId)).toMatchObject({ locked: true });
      },
    );

    it('the service refuses any other role even when it reaches it another way', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP, extra: LOCK });

      await expect(
        orders.unlockPickup(s.orderId.toString(), s.customerId.toString(), UserRole.CONSUMER),
      ).rejects.toMatchObject({ status: 403, response: { code: 'ORDER_NOT_YOURS' } });
      expect(await raw(s.orderId)).toMatchObject({ locked: true });
    });

    it('a delivery unlocked by support can then be delivered with its code', async () => {
      const driverId = await onlineDriver();
      const s = await seed({ mode: 'delivery', status: OrderStatus.DRIVER_ASSIGNED, driverId });
      const me = as(driverId, UserRole.DRIVER);
      const id = s.orderId.toString();
      await call('POST', `/drivers/orders/${id}/pickup`, me);
      await orderModel.collection.updateOne({ _id: s.orderId }, { $set: LOCK });

      const locked = await call('POST', `/drivers/orders/${id}/deliver`, me, {
        deliveryCode: CODE,
      });
      expect([locked.status, locked.body['code']]).toEqual([403, 'DELIVERY_LOCKED']);

      expect((await unlock(s, as(new Types.ObjectId(), UserRole.ADMIN))).status).toBe(200);

      const delivered = await call('POST', `/drivers/orders/${id}/deliver`, me, {
        deliveryCode: CODE,
      });
      expect(delivered.status).toBeLessThan(300);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.DELIVERED });
    });
  });

  // ─── The attempt counter ──────────────────────────────────────────────────

  describe('recordFailedCodeAttempt', () => {
    const stored = async (id: Types.ObjectId): Promise<Record<string, unknown>> => {
      const doc = await orderModel.collection.findOne({ _id: id });
      return doc as Record<string, unknown>;
    };

    it('tallies each attempt, locks at the fifth, then counts nothing more', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });

      for (let attempt = 1; attempt <= 4; attempt++) {
        await expect(recordFailedCodeAttempt(orderModel, s.orderId)).resolves.toEqual({
          attempts: attempt,
          locked: false,
        });
      }
      const beforeLock = await stored(s.orderId);
      expect(beforeLock['lastFailedPickupAt']).toBeInstanceOf(Date);
      expect(beforeLock['pickupLocked']).toBe(false);
      expect(beforeLock).not.toHaveProperty('pickupLockedAt');
      expect(beforeLock).not.toHaveProperty('pickupLockedReason');

      await expect(recordFailedCodeAttempt(orderModel, s.orderId.toString())).resolves.toEqual({
        attempts: 5,
        locked: true,
      });
      const locked = await stored(s.orderId);
      expect(locked['pickupLocked']).toBe(true);
      expect(locked['pickupLockedAt']).toBeInstanceOf(Date);
      expect(locked['pickupLockedReason']).toBe('Locked after 5 failed code attempts');

      await expect(recordFailedCodeAttempt(orderModel, s.orderId)).resolves.toBeNull();
      const after = await stored(s.orderId);
      expect(after['failedPickupAttempts']).toBe(5);
      expect(after['pickupLockedAt']).toEqual(locked['pickupLockedAt']);
    });
  });

  // ─── Consumer views ───────────────────────────────────────────────────────

  describe('deliveryCode in the order views', () => {
    const rowOf = (reply: Reply, id: Types.ObjectId): Record<string, unknown> | undefined =>
      (reply.body['data'] as Array<Record<string, unknown>>).find(o => o['_id'] === id.toString());

    it('the customer sees the code on their delivery order, and only there', async () => {
      const delivery = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });
      // Same customer, a pickup order.
      const pickup = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      await orderModel.updateOne({ _id: pickup.orderId }, { customerId: delivery.customerId });
      const me = as(delivery.customerId, UserRole.CONSUMER);

      const detail = await call('GET', `/orders/${delivery.orderId.toString()}`, me);
      const pickupDetail = await call('GET', `/orders/${pickup.orderId.toString()}`, me);
      const page = await call('GET', '/orders/my-orders', me);
      const cursor = await call(
        'GET',
        `/orders/my-orders?cursor=${new Date(Date.now() + HOUR).toISOString()}`,
        me,
      );
      const list = await call('GET', '/orders', me);

      const detailData = detail.body['data'] as Record<string, unknown>;
      expect(detailData['deliveryCode']).toBe(CODE);
      expect(detailData['pickupDetails']).not.toHaveProperty('pickupCode');
      expect(pickupDetail.body['data']).not.toHaveProperty('deliveryCode');
      expect(pickupDetail.body['data']).toHaveProperty('pickupDetails');
      expect(
        (pickupDetail.body['data'] as Record<string, unknown>)['pickupDetails'],
      ).not.toHaveProperty('pickupCode');
      for (const reply of [page, cursor, list]) {
        expect(reply.status).toBe(200);
        expect(rowOf(reply, delivery.orderId)?.['deliveryCode']).toBe(CODE);
        expect(rowOf(reply, pickup.orderId)).toBeDefined();
        expect(rowOf(reply, pickup.orderId)).not.toHaveProperty('deliveryCode');
        expect(reply.text).not.toContain('"pickupCode"');
      }
    });

    it('a new delivery order carries its code in the creation response', async () => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });
      const created = await orders.findById(
        s.orderId.toString(),
        s.customerId.toString(),
        UserRole.CONSUMER,
      );
      jest.spyOn(orders, 'createIdempotent').mockResolvedValueOnce({
        order: created,
        replayed: false,
      } as never);

      const res = await call('POST', '/orders', as(s.customerId, UserRole.CONSUMER), {
        items: [{ offerId: s.offerId.toString(), quantity: 1 }],
        establishmentId: s.establishmentId.toString(),
        pickupTimeSlot: { startTime: '18:00', endTime: '19:00' },
        pickupDate: new Date(Date.now() + HOUR).toISOString(),
        paymentMethod: 'pay_on_delivery',
        deliveryMode: 'delivery',
        deliveryAddress: { city: 'Tunis', coordinates: { lat: SHOP.lat, lng: SHOP.lng } },
      });

      expect(res.status).toBe(201);
      expect((res.body['data'] as Record<string, unknown>)['deliveryCode']).toBe(CODE);
    });

    it.each([
      ['the merchant', (s: Seeded) => as(s.merchantId, UserRole.MERCHANT)],
      ['an admin', () => as(new Types.ObjectId(), UserRole.ADMIN)],
    ])('%s gets no deliveryCode field', async (_label, user) => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });

      const res = await call('GET', `/orders/${s.orderId.toString()}`, user(s));

      expect(res.status).toBe(200);
      expect(res.body['data']).not.toHaveProperty('deliveryCode');
    });

    it.each([
      ['the merchant', (s: Seeded) => as(s.merchantId, UserRole.MERCHANT)],
      [
        'a location manager of its establishment',
        (s: Seeded) => as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, s.establishmentId),
      ],
      ['an admin', () => as(new Types.ObjectId(), UserRole.ADMIN)],
    ])('GET /orders gives %s no deliveryCode on any row', async (_label, user) => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });

      const list = await call('GET', '/orders', user(s));

      expect(list.status).toBe(200);
      expect((list.body['data'] as unknown[]).length).toBeGreaterThan(0);
      expect(list.text).not.toContain('"deliveryCode"');
    });
  });

  // ─── pickupLocked and the list fields ─────────────────────────────────────

  describe('what an order view says about its lock, fulfilment and payment way', () => {
    const PRIVATE_LOCK_FIELDS = [
      'failedPickupAttempts',
      'pickupLockedReason',
      'lastFailedPickupAt',
    ];

    const rowOf = (reply: Reply, id: Types.ObjectId): Record<string, unknown> => {
      const row = (reply.body['data'] as Array<Record<string, unknown>>).find(
        o => o['_id'] === id.toString(),
      );
      if (!row) {
        throw new Error(`no row for ${id.toString()}: ${reply.text.slice(0, 200)}`);
      }
      return row;
    };

    const expectLockOnly = (view: Record<string, unknown>, locked: boolean): void => {
      expect(view['pickupLocked']).toBe(locked);
      for (const field of PRIVATE_LOCK_FIELDS) {
        expect(view).not.toHaveProperty(field);
      }
    };

    describe.each([
      ['locked', LOCK, true],
      ['not locked', { pickupLocked: false }, false],
    ] as const)('an order %s', (_label, extra, locked) => {
      const seedIt = async (): Promise<Seeded> => {
        const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED, extra });
        return s;
      };

      it("the consumer's detail and lists carry pickupLocked and nothing else of the lock", async () => {
        const s = await seedIt();
        const me = as(s.customerId, UserRole.CONSUMER);
        const id = s.orderId;

        const detail = await call('GET', `/orders/${id.toString()}`, me);
        expectLockOnly(detail.body['data'] as Record<string, unknown>, locked);
        expect(detail.body['data']).not.toHaveProperty('pickupLockedAt');

        const cursor = `cursor=${new Date(Date.now() + HOUR).toISOString()}`;
        for (const path of ['/orders/my-orders', `/orders/my-orders?${cursor}`, '/orders']) {
          const row = rowOf(await call('GET', path, me), id);
          expectLockOnly(row, locked);
          expect(row).not.toHaveProperty('pickupLockedAt');
          expect(row['deliveryMode']).toBe('delivery');
          expect(row['paymentDetails']).toMatchObject({ method: 'pay_on_delivery' });
        }
      });

      it("the merchant's detail and lists carry it too", async () => {
        const s = await seedIt();
        const me = as(s.merchantId, UserRole.MERCHANT);

        const detail = await call('GET', `/orders/${s.orderId.toString()}`, me);
        expectLockOnly(detail.body['data'] as Record<string, unknown>, locked);
        expect(detail.body['data']).not.toHaveProperty('pickupLockedAt');

        for (const path of ['/orders/merchant-orders', '/orders']) {
          const row = rowOf(await call('GET', path, me), s.orderId);
          expectLockOnly(row, locked);
          expect(row['deliveryMode']).toBe('delivery');
          expect(row['paymentDetails']).toEqual({ method: 'pay_on_delivery' });
        }
      });

      it("an admin's detail and list carry it too", async () => {
        const s = await seedIt();
        const me = as(new Types.ObjectId(), UserRole.ADMIN);

        const detail = await call('GET', `/orders/${s.orderId.toString()}`, me);
        expectLockOnly(detail.body['data'] as Record<string, unknown>, locked);

        const row = rowOf(await call('GET', '/orders', me), s.orderId);
        expectLockOnly(row, locked);
        expect(row['deliveryMode']).toBe('delivery');
        expect(row['paymentDetails']).toEqual({ method: 'pay_on_delivery' });
      });
    });

    it('a real GET /orders/merchant-orders row: what it says, and its own code', async () => {
      const pickup = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const online = await seed({
        mode: 'delivery',
        status: OrderStatus.CONFIRMED,
        method: 'online',
      });
      await orderModel.updateOne({ _id: online.orderId }, { merchantId: pickup.merchantId });

      const page = await call(
        'GET',
        '/orders/merchant-orders?limit=50',
        as(pickup.merchantId, UserRole.MERCHANT),
      );

      expect(page.status).toBe(200);
      const pickupRow = rowOf(page, pickup.orderId);
      const onlineRow = rowOf(page, online.orderId);
      expect(pickupRow).toMatchObject({
        deliveryMode: 'pickup',
        paymentDetails: { method: 'cash_on_pickup' },
        status: OrderStatus.READY_FOR_PICKUP,
      });
      expect(onlineRow).toMatchObject({
        deliveryMode: 'delivery',
        paymentDetails: { method: 'online' },
      });
      // The merchant's order card shows the code, so the list carries it, as the
      // detail does: one glance at the counter.
      expect(pickupRow['pickupDetails']).toHaveProperty('pickupCode', CODE);
      expect(onlineRow['pickupDetails']).toHaveProperty('pickupCode', CODE);
      expect(pickupRow['pickupDetails']).toHaveProperty('timeSlot');
      // No money the merchant may not see came in with the new field.
      expect(onlineRow['paymentDetails']).not.toHaveProperty('amount');
      const detail = await call(
        'GET',
        `/orders/${pickup.orderId.toString()}`,
        as(pickup.merchantId, UserRole.MERCHANT),
      );
      expect(
        (detail.body['data'] as { pickupDetails: Record<string, unknown> }).pickupDetails,
      ).toHaveProperty('pickupCode', CODE);
    });

    it('a list row carries the code to those who handle the order, and no one else lists it', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      // [who, caller, lists the row and its code]
      const viewers: Array<[string, string, boolean]> = [
        ['its merchant', as(s.merchantId, UserRole.MERCHANT), true],
        ['an admin', as(new Types.ObjectId(), UserRole.ADMIN), true],
        [
          'a location manager of its establishment',
          as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, s.establishmentId),
          true,
        ],
        [
          'a location manager of another establishment',
          as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, new Types.ObjectId()),
          false,
        ],
        [
          'a location manager with no establishment',
          as(new Types.ObjectId(), UserRole.LOCATION_MANAGER),
          false,
        ],
      ];

      // Filtered to this establishment so the row is on the page for every viewer
      // who may list it, and a missing code is a real absence, not a missing row.
      const path = `/orders?limit=50&establishmentId=${s.establishmentId.toString()}`;
      for (const [who, user, handles] of viewers) {
        const reply = await call('GET', path, user);
        expect([who, reply.status]).toEqual([who, 200]);
        const row = (reply.body['data'] as Array<Record<string, unknown>>).find(
          o => o['_id'] === s.orderId.toString(),
        );
        expect([who, row?.['_id']]).toEqual([who, handles ? s.orderId.toString() : undefined]);
        const code = (row?.['pickupDetails'] as Record<string, unknown> | undefined)?.[
          'pickupCode'
        ];
        expect([who, code]).toEqual([who, handles ? CODE : undefined]);
        if (!handles) {
          expect([who, reply.text.includes(CODE)]).toEqual([who, false]);
        }
      }

      // Another merchant's list never holds the row at all.
      const other = await call(
        'GET',
        '/orders/merchant-orders?limit=50',
        as(new Types.ObjectId(), UserRole.MERCHANT),
      );
      expect(other.status).toBe(200);
      expect(other.body['data']).toEqual([]);
      expect(other.text).not.toContain(CODE);

      // The customer's own list: never the pickup code (theirs to type, not to read).
      const mine = await call('GET', '/orders/my-orders', as(s.customerId, UserRole.CONSUMER));
      expect(mine.status).toBe(200);
      expect(mine.text).not.toContain('"pickupCode"');
    });

    it('the consumer order view drops pickupLockedAt on the routes with no response DTO', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP, extra: LOCK });

      const res = await call(
        'PATCH',
        `/orders/${s.orderId.toString()}/cancel`,
        as(s.customerId, UserRole.CONSUMER),
        {
          reason: 'Plans changed',
        },
      );

      expect(res.status).toBe(200);
      expectLockOnly(res.body['data'] as Record<string, unknown>, true);
      expect(res.body['data']).not.toHaveProperty('pickupLockedAt');
    });
  });

  // ─── A consumer's own rows, and the routes that hand an order back ────────

  describe('a consumer sees their own orders only', () => {
    const MINE = '4821';
    const THEIRS = '9173';
    const CURSOR = () => `cursor=${new Date(Date.now() + HOUR).toISOString()}`;

    it.each([
      ['paged', () => '/orders/my-orders'],
      ['by cursor', () => `/orders/my-orders?${CURSOR()}`],
      ['the generic list', () => '/orders'],
    ])("%s: never another customer's row or delivery code", async (_label, path) => {
      const mine = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED, code: MINE });
      const theirs = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED, code: THEIRS });

      const res = await call('GET', path(), as(mine.customerId, UserRole.CONSUMER));

      expect(res.status).toBe(200);
      const ids = (res.body['data'] as Array<{ _id: string }>).map(o => o._id);
      expect(ids).toEqual([mine.orderId.toString()]);
      expect(res.text).toContain(MINE);
      expect(res.text).not.toContain(theirs.orderId.toString());
      expect(res.text).not.toContain(THEIRS);
    });
  });

  describe('routes that hand an order back to its consumer', () => {
    it('POST /orders/:id/payment/check keeps deliveryCode on their delivery order', async () => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED, method: 'online' });

      const res = await call(
        'POST',
        `/orders/${s.orderId.toString()}/payment/check`,
        as(s.customerId, UserRole.CONSUMER),
        {},
      );

      expect(res.status).toBe(200);
      expect((res.body['data'] as Record<string, unknown>)['deliveryCode']).toBe(CODE);
      expect(res.text).not.toContain('"pickupCode"');
    });

    it('POST /orders/:id/payment/check gives no code on their pickup order', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.RESERVED, method: 'online' });

      const res = await call(
        'POST',
        `/orders/${s.orderId.toString()}/payment/check`,
        as(s.customerId, UserRole.CONSUMER),
        {},
      );

      expect(res.status).toBe(200);
      expect(res.body['data']).not.toHaveProperty('deliveryCode');
      expect(res.text).not.toContain('"pickupCode"');
      expect(res.text).not.toContain(CODE);
    });

    it.each(['pickup', 'delivery'] as const)(
      'PATCH /orders/:id/cancel returns no pickupCode to the consumer of a %s order',
      async mode => {
        const s = await seed({ mode, status: OrderStatus.CONFIRMED });

        const res = await call(
          'PATCH',
          `/orders/${s.orderId.toString()}/cancel`,
          as(s.customerId, UserRole.CONSUMER),
          { reason: 'Plans changed' },
        );

        expect(res.status).toBe(200);
        expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.CANCELLED });
        expect(res.text).not.toContain('"pickupCode"');
        expect(res.text).not.toContain('"commission"');
      },
    );
  });

  // ─── PATCH /orders/:id/status ─────────────────────────────────────────────

  describe('PATCH /orders/:id/status: READY_FOR_PICKUP', () => {
    const setReady = async (s: Seeded, user: string): Promise<Reply> => {
      const reply = await call('PATCH', `/orders/${s.orderId.toString()}/status`, user, {
        status: OrderStatus.READY_FOR_PICKUP,
      });
      return reply;
    };

    it.each<[string, (s: Seeded) => string]>([
      ['its merchant', s => as(s.merchantId, UserRole.MERCHANT)],
      ['an admin', () => as(new Types.ObjectId(), UserRole.ADMIN)],
    ])('%s cannot take a delivery order out of the driver pool', async (_label, user) => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });

      const res = await setReady(s, user(s));

      expect([res.status, res.body['code']]).toEqual([400, 'PICKUP_DELIVERY_ORDER']);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.CONFIRMED });
    });

    it('a pickup order still moves to READY_FOR_PICKUP', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.CONFIRMED });

      const res = await setReady(s, as(s.merchantId, UserRole.MERCHANT));

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.READY_FOR_PICKUP });
    });

    it('a delivery order still confirms: only READY_FOR_PICKUP is refused', async () => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.PENDING });

      const res = await call(
        'PATCH',
        `/orders/${s.orderId.toString()}/status`,
        as(s.merchantId, UserRole.MERCHANT),
        { status: OrderStatus.CONFIRMED },
      );

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.CONFIRMED });
    });

    it('another merchant learns nothing about how the order is fulfilled', async () => {
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });

      const res = await setReady(s, as(new Types.ObjectId(), UserRole.MERCHANT));

      expect([res.status, res.body['code']]).toEqual([403, 'ACCESS_DENIED']);
    });
  });

  // ─── An app too old for the handover code ─────────────────────────────────

  describe('AppVersionGuard on the two handover routes', () => {
    const OLD = {
      'x-platform': 'mobile',
      'x-app-version': '1.0.0',
      'x-app-build': String(MIN_BUILD - 1),
    };
    const CURRENT = {
      'x-platform': 'mobile',
      'x-app-version': '1.0.0',
      'x-app-build': String(MIN_BUILD),
    };
    const NO_VERSION = { 'x-platform': 'mobile' };

    it('PATCH confirm-pickup: an old app is told to update, nothing moved or counted', async () => {
      const s = await seed({ mode: 'pickup', status: OrderStatus.READY_FOR_PICKUP });
      const path = `/orders/${s.orderId.toString()}/confirm-pickup`;
      const me = as(s.customerId, UserRole.CONSUMER);

      const old = await call('PATCH', path, me, { pickupCode: WRONG }, OLD);
      const noVersion = await call('PATCH', path, me, { pickupCode: WRONG }, NO_VERSION);

      expect([old.status, old.body['code']]).toEqual([426, 'APP_UPDATE_REQUIRED']);
      expect([noVersion.status, noVersion.body['code']]).toEqual([400, 'APP_UPDATE_REQUIRED']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.READY_FOR_PICKUP,
        attempts: 0,
      });

      const current = await call('PATCH', path, me, { pickupCode: CODE }, CURRENT);
      expect(current.status).toBe(200);
    });

    it('POST deliver: an old app is told to update, nothing moved or counted', async () => {
      const driverId = await onlineDriver();
      const me = as(driverId, UserRole.DRIVER);
      const s = await seed({ mode: 'delivery', status: OrderStatus.DRIVER_ASSIGNED, driverId });
      const id = s.orderId.toString();
      await call('POST', `/drivers/orders/${id}/pickup`, me);
      const path = `/drivers/orders/${id}/deliver`;

      const old = await call('POST', path, me, { deliveryCode: WRONG }, OLD);
      const noVersion = await call('POST', path, me, { deliveryCode: WRONG }, NO_VERSION);

      expect([old.status, old.body['code']]).toEqual([426, 'APP_UPDATE_REQUIRED']);
      expect([noVersion.status, noVersion.body['code']]).toEqual([400, 'APP_UPDATE_REQUIRED']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        attempts: 0,
      });

      const current = await call('POST', path, me, { deliveryCode: CODE }, CURRENT);
      expect(current.status).toBe(200);
    });
  });

  // ─── Driver views ─────────────────────────────────────────────────────────

  describe('driver responses never carry the code', () => {
    const hasNoCode = (reply: Reply, s: Seeded): void => {
      expect(reply.text).not.toContain('"pickupCode"');
      expect(reply.text).not.toContain('"qrCode"');
      expect(reply.text).not.toContain(s.qrCode);
    };

    it('pool, accept, active, pickup, deliver, history', async () => {
      const driverId = await onlineDriver();
      const me = as(driverId, UserRole.DRIVER);
      const s = await seed({ mode: 'delivery', status: OrderStatus.CONFIRMED });
      const id = s.orderId.toString();

      const pool = await call(
        'GET',
        `/drivers/orders/available?lat=${SHOP.lat}&lng=${SHOP.lng}`,
        me,
      );
      expect(pool.text).toContain(id); // not vacuous: the order is in the pool
      hasNoCode(pool, s);

      const accept = await call('POST', `/drivers/orders/${id}/accept`, me);
      expect(accept.status).toBe(201);
      hasNoCode(accept, s);

      const active = await call('GET', '/drivers/orders/active', me);
      expect(active.text).toContain(id);
      hasNoCode(active, s);

      const pickup = await call('POST', `/drivers/orders/${id}/pickup`, me);
      expect(pickup.status).toBe(201);
      hasNoCode(pickup, s);

      const deliver = await call('POST', `/drivers/orders/${id}/deliver`, me, {
        deliveryCode: CODE,
      });
      expect(deliver.status).toBe(200);
      hasNoCode(deliver, s);

      const repeat = await call('POST', `/drivers/orders/${id}/deliver`, me, {
        deliveryCode: CODE,
      });
      expect(repeat.status).toBe(200);
      expect(repeat.text).toContain(id);
      hasNoCode(repeat, s);

      const history = await call('GET', '/drivers/orders/history', me);
      expect(history.text).toContain(id);
      hasNoCode(history, s);
    });

    it('unassign and fail', async () => {
      const driverId = await onlineDriver();
      const me = as(driverId, UserRole.DRIVER);
      const dropped = await seed({
        mode: 'delivery',
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
      });
      const unassign = await call(
        'POST',
        `/drivers/orders/${dropped.orderId.toString()}/unassign`,
        me,
        {},
      );
      expect(unassign.status).toBe(201);
      expect(unassign.text).toContain(dropped.orderId.toString());
      hasNoCode(unassign, dropped);

      const failed = await seed({
        mode: 'delivery',
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
      });
      await call('POST', `/drivers/orders/${failed.orderId.toString()}/pickup`, me);
      const fail = await call('POST', `/drivers/orders/${failed.orderId.toString()}/fail`, me, {
        reason: 'CUSTOMER_UNREACHABLE',
        recovery: 'RETURNED_TO_MERCHANT',
      });
      expect(fail.status).toBe(201);
      expect(fail.text).toContain(failed.orderId.toString());
      hasNoCode(fail, failed);
    });
  });

  // ─── deliver ──────────────────────────────────────────────────────────────

  describe('POST /drivers/orders/:id/deliver', () => {
    /** A delivery collected from the shop by its driver, through the real pickup step. */
    const outForDelivery = async (method: Method = 'cash') => {
      const driverId = await onlineDriver();
      const s = await seed({
        mode: 'delivery',
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
        method,
      });
      const pickup = await call(
        'POST',
        `/drivers/orders/${s.orderId.toString()}/pickup`,
        as(driverId, UserRole.DRIVER),
      );
      expect(pickup.status).toBe(201);
      return { ...s, driverId, me: as(driverId, UserRole.DRIVER) };
    };

    const deliver = async (
      orderId: Types.ObjectId,
      user: string,
      body: unknown,
    ): Promise<Reply> => {
      const reply = await call('POST', `/drivers/orders/${orderId.toString()}/deliver`, user, body);
      return reply;
    };

    const completedEvents = () =>
      eventBus.emit.mock.calls.filter(([name]) => name === 'order.completed').length;

    it('the right code delivers a cash order: PAID, full collection, stock sold, completed', async () => {
      const s = await outForDelivery('cash');

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.DELIVERED,
        paymentStatus: 'paid',
      });
      expect(await cashModel.findOne({ orderId: s.orderId }).lean()).toMatchObject({
        expectedCash: SUBTOTAL + DELIVERY_FEE,
        collectedCash: SUBTOTAL + DELIVERY_FEE,
        collectionConfirmedByDriver: true,
        shortfall: 0,
        status: 'COLLECTED',
      });
      expect(await stockOf(s.offerId)).toEqual({ reserved: 0, sold: 1 });
      expect(completedEvents()).toBe(1);
    });

    it('the right code delivers an online order: payment earned, nothing collected', async () => {
      const s = await outForDelivery('online');

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.DELIVERED,
        paymentStatus: 'paid',
      });
      expect(await cashModel.findOne({ orderId: s.orderId }).lean()).toMatchObject({
        expectedCash: 0,
        collectedCash: 0,
        collectionConfirmedByDriver: true,
      });
      expect((await paymentModel.findOne({ orderId: s.orderId }).lean())?.status).toBe(
        PaymentStatus.EARNED,
      );
    });

    it("the right code leaves an online order's payment status alone", async () => {
      const s = await outForDelivery('online');
      await orderModel.collection.updateOne(
        { _id: s.orderId },
        { $set: { paymentStatus: 'pending' } },
      );

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect(res.status).toBe(200);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.DELIVERED,
        paymentStatus: 'pending',
      });
    });

    /**
     * Runs `work` between the checks and the claim: the claim's transaction is
     * the next session this connection opens.
     */
    const beforeNextDeliveryClaim = (work: () => Promise<void>): jest.SpyInstance => {
      const start = connection.startSession.bind(connection);
      return jest.spyOn(connection, 'startSession').mockImplementationOnce(async () => {
        await work();
        const session = await start();
        return session;
      });
    };

    it('a lock that lands after the checks still wins: 403 locked, nothing sold', async () => {
      const s = await outForDelivery();
      const spy = beforeNextDeliveryClaim(async () => {
        await orderModel.collection.updateOne({ _id: s.orderId }, { $set: { pickupLocked: true } });
      });

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });
      spy.mockRestore();

      expect([res.status, res.body['code']]).toEqual([403, 'DELIVERY_LOCKED']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        paymentStatus: 'pending',
      });
      expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
      expect(completedEvents()).toBe(0);
    });

    it('a wrong code: 400 DELIVERY_CODE_INVALID, one attempt, nothing delivered', async () => {
      const s = await outForDelivery();

      const res = await deliver(s.orderId, s.me, { deliveryCode: WRONG });

      expect([res.status, res.body['code']]).toEqual([400, 'DELIVERY_CODE_INVALID']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        paymentStatus: 'pending',
        attempts: 1,
        locked: false,
      });
      expect(await cashModel.findOne({ orderId: s.orderId }).lean()).toMatchObject({
        status: 'EXPECTED',
      });
      expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
      expect(completedEvents()).toBe(0);
    });

    it('five wrong codes lock it: the right code then answers 403 DELIVERY_LOCKED', async () => {
      const s = await outForDelivery();

      for (let i = 0; i < 4; i++) {
        const wrong = await deliver(s.orderId, s.me, { deliveryCode: WRONG });
        expect([wrong.status, wrong.body['code']]).toEqual([400, 'DELIVERY_CODE_INVALID']);
      }
      // The attempt that reaches the lock says so itself.
      const fifth = await deliver(s.orderId, s.me, { deliveryCode: WRONG });
      expect([fifth.status, fifth.body['code']]).toEqual([403, 'DELIVERY_LOCKED']);

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect([res.status, res.body['code']]).toEqual([403, 'DELIVERY_LOCKED']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        attempts: 5,
        locked: true,
      });
      expect(completedEvents()).toBe(0);
    });

    it.each([CODE, WRONG])('another driver gets 404 with %s and counts nothing', async code => {
      const s = await outForDelivery();
      const other = as(await onlineDriver(), UserRole.DRIVER);

      const res = await deliver(s.orderId, other, { deliveryCode: code });

      expect([res.status, res.body['code']]).toEqual([404, 'DRIVER_ORDER_NOT_YOURS']);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        attempts: 0,
      });
    });

    it.each([CODE, WRONG])(
      'an order not yet collected from the shop: 404 with %s, nothing counted',
      async code => {
        const driverId = await onlineDriver();
        const s = await seed({
          mode: 'delivery',
          status: OrderStatus.DRIVER_ASSIGNED,
          driverId,
        });

        const res = await deliver(s.orderId, as(driverId, UserRole.DRIVER), { deliveryCode: code });

        expect([res.status, res.body['code']]).toEqual([404, 'DRIVER_ORDER_NOT_YOURS']);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.DRIVER_ASSIGNED,
          attempts: 0,
        });
      },
    );

    /** What one sale leaves behind; a repeated deliver must leave exactly this. */
    const saleOf = async (s: Seeded) => {
      const order = await orderModel.findById(s.orderId).lean();
      const cash = await cashModel.find({ orderId: s.orderId }).lean();
      return {
        status: order?.status,
        deliveredAt: order?.deliveredAt,
        stock: await stockOf(s.offerId),
        cash: cash.map(c => ({ status: c.status, at: c.collectedAt, amount: c.collectedCash })),
        completed: completedEvents(),
        notified: driverNotifications['notifyCustomerOrderDelivered']?.mock.calls.length,
        timeoutsCancelled: deliveryQueue.getJob.mock.calls.length,
      };
    };

    it('this driver repeating the right code: 200 with the order, nothing happens twice', async () => {
      const s = await outForDelivery();

      const first = await deliver(s.orderId, s.me, { deliveryCode: CODE });
      expect(first.status).toBe(200);
      const after = await saleOf(s);
      expect(after).toMatchObject({
        status: OrderStatus.DELIVERED,
        stock: { reserved: 0, sold: 1 },
        completed: 1,
        notified: 1,
        timeoutsCancelled: 1,
      });
      expect(after.cash).toEqual([
        { status: 'COLLECTED', at: expect.any(Date), amount: SUBTOTAL + DELIVERY_FEE },
      ]);

      const again = await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect(again.status).toBe(200);
      expect(again.body['_id'] ?? (again.body['data'] as Record<string, unknown>)['_id']).toBe(
        s.orderId.toString(),
      );
      expect(await saleOf(s)).toEqual(after);
    });

    it('a wrong code on a delivered order: the same 404, nothing counted', async () => {
      const s = await outForDelivery();
      await deliver(s.orderId, s.me, { deliveryCode: CODE });

      const res = await deliver(s.orderId, s.me, { deliveryCode: WRONG });

      expect([res.status, res.body['code']]).toEqual([404, 'DRIVER_ORDER_NOT_YOURS']);
      expect(await raw(s.orderId)).toMatchObject({ status: OrderStatus.DELIVERED, attempts: 0 });
    });

    it.each([CODE, WRONG])('another driver on a delivered order: 404 with %s', async code => {
      const s = await outForDelivery();
      await deliver(s.orderId, s.me, { deliveryCode: CODE });
      const before = await saleOf(s);

      const res = await deliver(s.orderId, as(await onlineDriver(), UserRole.DRIVER), {
        deliveryCode: code,
      });

      expect([res.status, res.body['code']]).toEqual([404, 'DRIVER_ORDER_NOT_YOURS']);
      expect(await saleOf(s)).toEqual(before);
    });

    it('clears the orders:stats caches of its merchant, customer and establishment, on the first call only', async () => {
      const s = await outForDelivery();
      // The pickup that collected it cleared them too (a status move of its own).
      statsCache.delByPrefix.mockClear();

      await deliver(s.orderId, s.me, { deliveryCode: CODE });

      expect(statsCache.delByPrefix.mock.calls.map(([prefix]) => prefix as string).sort()).toEqual(
        [
          `orders:stats:${s.merchantId.toString()}`,
          `orders:stats:${s.customerId.toString()}`,
          `orders:stats:${s.establishmentId.toString()}`,
        ].sort(),
      );

      statsCache.delByPrefix.mockClear();
      await deliver(s.orderId, s.me, { deliveryCode: CODE });
      expect(statsCache.delByPrefix).not.toHaveBeenCalled();
    });

    describe('an order stored before paymentControl existed', () => {
      /** Collected through the real pickup step, with the field removed first. */
      const legacyOutForDelivery = async (paid: {
        paymentProvider?: string;
        method: string;
        paymentStatus: string;
      }) => {
        const driverId = await onlineDriver();
        const s = await seed({
          mode: 'delivery',
          status: OrderStatus.DRIVER_ASSIGNED,
          driverId,
        });
        await orderModel.collection.updateOne(
          { _id: s.orderId },
          {
            $unset: { paymentControl: '' },
            $set: {
              ...(paid.paymentProvider ? { paymentProvider: paid.paymentProvider } : {}),
              'paymentDetails.method': paid.method,
              paymentStatus: paid.paymentStatus,
            },
          },
        );
        const me = as(driverId, UserRole.DRIVER);
        await call('POST', `/drivers/orders/${s.orderId.toString()}/pickup`, me);
        return { ...s, me };
      };

      it.each([
        ['Konnect', { paymentProvider: 'konnect', method: 'online', paymentStatus: 'pending' }],
        [
          'Konnect, legacy method',
          { paymentProvider: 'konnect', method: 'card', paymentStatus: 'pending' },
        ],
        ['online with no provider stored', { method: 'online', paymentStatus: 'pending' }],
      ])('%s: not written PAID at the door, and nothing to collect', async (_label, paid) => {
        const s = await legacyOutForDelivery(paid);

        const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

        expect(res.status).toBe(200);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.DELIVERED,
          paymentStatus: 'pending',
        });
        expect(await cashModel.findOne({ orderId: s.orderId }).lean()).toMatchObject({
          paymentMethod: 'online',
          expectedCash: 0,
        });
      });

      it('cash at the door: PAID, the full amount collected', async () => {
        const s = await legacyOutForDelivery({
          method: 'pay_on_delivery',
          paymentStatus: 'pending',
        });

        const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });

        expect(res.status).toBe(200);
        expect(await raw(s.orderId)).toMatchObject({
          status: OrderStatus.DELIVERED,
          paymentStatus: 'paid',
        });
        expect(await cashModel.findOne({ orderId: s.orderId }).lean()).toMatchObject({
          paymentMethod: 'pay_on_delivery',
          collectedCash: SUBTOTAL + DELIVERY_FEE,
        });
      });
    });

    it('two concurrent right codes: both 200, one sale', async () => {
      const s = await outForDelivery();

      const results = await Promise.all([
        deliver(s.orderId, s.me, { deliveryCode: CODE }),
        deliver(s.orderId, s.me, { deliveryCode: CODE }),
      ]);

      expect(results.map(r => r.status)).toEqual([200, 200]);
      expect(await saleOf(s)).toMatchObject({
        status: OrderStatus.DELIVERED,
        stock: { reserved: 0, sold: 1 },
        completed: 1,
        notified: 1,
        timeoutsCancelled: 1,
      });
      expect(await raw(s.orderId)).toMatchObject({ attempts: 0 });
    });

    it('a right code losing the claim to another delivery of the order: 200, one sale', async () => {
      const s = await outForDelivery();
      // The other call has already delivered it when this one reaches its claim.
      const spy = beforeNextDeliveryClaim(async () => {
        await orderModel.collection.updateOne(
          { _id: s.orderId },
          { $set: { status: OrderStatus.DELIVERED, deliveredAt: new Date() } },
        );
      });

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });
      spy.mockRestore();

      expect(res.status).toBe(200);
      expect(completedEvents()).toBe(0);
      expect(await stockOf(s.offerId)).toEqual({ reserved: 1, sold: 0 });
    });

    it('a right code losing the claim to a failed delivery: 404, not locked', async () => {
      const s = await outForDelivery();
      const spy = beforeNextDeliveryClaim(async () => {
        await orderModel.collection.updateOne(
          { _id: s.orderId },
          { $set: { status: OrderStatus.CANCELLED } },
        );
      });

      const res = await deliver(s.orderId, s.me, { deliveryCode: CODE });
      spy.mockRestore();

      expect([res.status, res.body['code']]).toEqual([404, 'DRIVER_ORDER_NOT_YOURS']);
    });

    it('five concurrent wrong codes: exactly five counted, the lock answered from the fifth', async () => {
      const s = await outForDelivery();

      const results = await Promise.all(
        Array.from({ length: 8 }, async () => {
          const reply = await deliver(s.orderId, s.me, { deliveryCode: WRONG });
          return reply;
        }),
      );

      expect(results.map(r => r.status).sort()).toEqual([400, 400, 400, 400, 403, 403, 403, 403]);
      expect(await raw(s.orderId)).toMatchObject({ attempts: 5, locked: true });
    });

    it.each<[string, unknown]>([
      ['no code', {}],
      ['the old cash amount instead of the code', { collectedCash: 14 }],
      ['three digits', { deliveryCode: '739' }],
      ['letters', { deliveryCode: 'abcd' }],
    ])('refuses %s with 400, before reading the order', async (_label, body) => {
      const s = await outForDelivery();

      const res = await deliver(s.orderId, s.me, body);

      expect(res.status).toBe(400);
      expect(await raw(s.orderId)).toMatchObject({
        status: OrderStatus.OUT_FOR_DELIVERY,
        attempts: 0,
      });
    });

    it('accepts an open order still holding a six-digit code', async () => {
      const driverId = await onlineDriver();
      const s = await seed({
        mode: 'delivery',
        status: OrderStatus.DRIVER_ASSIGNED,
        driverId,
        code: '482913',
      });
      const me = as(driverId, UserRole.DRIVER);
      await call('POST', `/drivers/orders/${s.orderId.toString()}/pickup`, me);

      const res = await deliver(s.orderId, me, { deliveryCode: '482913' });

      expect(res.status).toBe(200);
    });
  });
});
