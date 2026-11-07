/**
 * A location manager runs the orders of the one point they are assigned to
 * (`req.user.assignedEstablishmentId`), over HTTP against a real MongoDB.
 *
 * One owner, two points (Sousse, Monastir), and a point of another owner
 * (Nabeul). The manager of Sousse must never read or act on Monastir's
 * orders, though both belong to the same owner; a manager with no assignment
 * gets nothing, never everything.
 *
 * What was wrong:
 * - `GET /orders` and `GET /orders/merchant-orders` gave a location manager
 *   no scope: an unassigned one listed every order on the platform, an
 *   assigned one any point's orders through `?establishmentId=`.
 * - `GET /orders/merchant-customer-locations` counted every order on the
 *   platform for an unassigned manager.
 * - `GET /orders/stats` counted an unassigned manager's own orders as a
 *   customer, and a manager's figures were cached under their own id, which
 *   nothing cleared when an order of their point moved.
 * - One order of their own point: its detail, receipt and QR code answered
 *   403, cancelling it and approving its pickup extension answered 403, and
 *   approving it for expiry answered 200 and wrote nothing. Each route now
 *   asks `OrdersService.handlesOrder`, the rule confirm-pickup and unlock use.
 *
 * Real: OrdersController with RolesGuard, the app's validation pipe, filter
 * and envelope; OrdersService on the database; an in-memory cache with the
 * real get-or-set and prefix-delete semantics.
 * Stand-ins: the JWT guard (`x-test-user` is `userId:role[:assignedEstablishmentId]`),
 * the rate limiters, the payment services, logging.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/orders/__tests__/location-manager-order-scope
 */

import { UserRole } from '@foodwaste/shared';
import type { CanActivate, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  asUser as as,
  createPointsFixture,
  accountAuthGuard,
  asAccount,
  createStaleAssignmentFixture,
  seedPoints,
  seedStaleAssignments,
} from '../../../test/helpers/location-manager-points';
import { createMemoryStatsCache } from '../../../test/helpers/memory-stats-cache';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../common/guards/app-version.guard';
import { QueryComplexityGuard } from '../../common/guards/query-complexity.guard';
import { UserThrottlerGuard } from '../../common/guards/user-throttler.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { AppLoggerService } from '../../common/services/logger.service';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { PaymentAttemptSchema } from '../../payments/schemas/payment-attempt.schema';
import { KonnectOrderService } from '../../payments/services/konnect-order.service';
import { UnpaidOrderService } from '../../payments/services/unpaid-order.service';
import { PickupThrottlerGuard } from '../guards/pickup-throttler.guard';
import { OrdersController } from '../order.controller';
import { OrdersService } from '../order.service';
import { OrderSchema, OrderStatus, type OrderDocument } from '../schemas/order.schema';

const MONGO_URI = requireMongoTestUri();
const HOUR = 60 * 60 * 1000;

const noopLogger = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

interface Reply {
  status: number;
  body: Record<string, unknown>;
  text: string;
}

type Row = Record<string, unknown> & { _id: string };

describe('a location manager sees and acts on their own point only - HTTP, real MongoDB', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let offerModel: Model<OfferDocument>;
  let app: INestApplication;
  let base: string;
  /** The cache `getOrderStats` reads through: get-or-set and prefix delete, in memory. */
  const cache = createMemoryStatsCache();

  /** One owner with Sousse and Monastir, another with Nabeul (shared fixture). */
  const points = createPointsFixture();
  /** Managers whose point was closed or moved to another company, and one whose point is paused. */
  const lapsed = createStaleAssignmentFixture();
  const { owner, otherOwner, sousse, monastir, nabeul, unassignedManager } = points;
  const customer = new Types.ObjectId();

  /** The one stocked offer: the Sousse delivery order's bag, reserved until it is cancelled. */
  const sousseOffer = new Types.ObjectId();

  /** Each order's own code, so a leaked row is visible in the raw text. */
  const ORDERS = {
    sousse: { id: new Types.ObjectId(), at: sousse, merchant: owner, code: '1111' },
    /** A delivery: its customer's view carries the code as `deliveryCode`, and it has delivery money. */
    sousse2: {
      id: new Types.ObjectId(),
      at: sousse,
      merchant: owner,
      code: '2222',
      delivery: true,
      offer: sousseOffer,
    },
    monastir: { id: new Types.ObjectId(), at: monastir, merchant: owner, code: '3333' },
    nabeul: { id: new Types.ObjectId(), at: nabeul, merchant: otherOwner, code: '4444' },
    /** Placed at Monastir by the unassigned manager, as a customer. */
    managersOwn: {
      id: new Types.ObjectId(),
      at: monastir,
      merchant: owner,
      code: '5555',
      customer: unassignedManager,
    },
  };
  const NOT_SOUSSE = [ORDERS.monastir, ORDERS.nabeul, ORDERS.managersOwn];

  const allow: CanActivate = { canActivate: () => true };

  const SOUSSE_MANAGER = as(points.sousseManager, UserRole.LOCATION_MANAGER, sousse);
  const UNASSIGNED_MANAGER = as(unassignedManager, UserRole.LOCATION_MANAGER);
  const OWNER = as(owner, UserRole.MERCHANT);

  const call = async (
    method: 'GET' | 'PATCH',
    path: string,
    user: string,
    body?: unknown,
  ): Promise<Reply> => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { 'content-type': 'application/json', 'x-test-user': user },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: JSON.parse(text) as Record<string, unknown>, text };
  };

  const rows = (reply: Reply): Row[] => reply.body['data'] as Row[];
  const idsOf = (reply: Reply): string[] =>
    rows(reply)
      .map(r => r._id)
      .sort();
  const sousseIds = [ORDERS.sousse.id.toString(), ORDERS.sousse2.id.toString()].sort();

  const seedOrders = async (): Promise<void> => {
    await orderModel.collection.deleteMany({});
    await offerModel.collection.deleteMany({});
    await offerModel.collection.insertOne({
      _id: sousseOffer,
      title: 'Panier surprise',
      reservedQuantity: 1,
      soldQuantity: 0,
    } as never);
    await orderModel.collection.insertMany(
      Object.values(ORDERS).map(o => ({
        _id: o.id,
        orderNumber: `ORD-${o.id.toString().slice(-8)}`,
        customerId: 'customer' in o ? o.customer : customer,
        merchantId: o.merchant,
        establishmentId: o.at,
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'delivery' in o ? 'delivery' : 'pickup',
        paymentStatus: 'pending',
        ...('delivery' in o
          ? { deliveryFee: 4, driverEarnings: 3.2, platformDeliveryCommission: 0.8 }
          : {}),
        paymentDetails: {
          method: 'delivery' in o ? 'pay_on_delivery' : 'cash_on_pickup',
          amount: 'delivery' in o ? 14 : 10,
          currency: 'TND',
        },
        pricing: {
          subtotal: 10,
          discountAmount: 0,
          taxAmount: 0,
          deliveryFee: 'delivery' in o ? 4 : 0,
          total: 'delivery' in o ? 14 : 10,
          currency: 'TND',
        },
        items: [
          {
            offerId: 'offer' in o ? o.offer : new Types.ObjectId(),
            offerTitle: 'Panier surprise',
            quantity: 1,
            unitPrice: 10,
            originalPrice: 20,
            discountAmount: 10,
            totalPrice: 10,
          },
        ],
        pickupDetails: {
          pickupCode: o.code,
          qrCode: `QR-${o.id.toString()}`,
          scheduledDate: new Date(),
          timeSlot: { startTime: '18:00', endTime: '19:00' },
        },
        pickupExtensionRequest: { newDate: new Date(Date.now() + HOUR), approved: null },
        expiresAt: new Date(Date.now() + HOUR),
        createdAt: new Date(),
      })) as never[],
    );
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `location_manager_order_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;
    const establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;

    await seedPoints(connection, points);
    await seedStaleAssignments(connection, points, lapsed);
    await connection
      .collection('users')
      .insertOne({ _id: customer, firstName: 'Amel', email: 'customer@test.tn' });

    const orders = Object.create(OrdersService.prototype) as OrdersService;
    Object.assign(orders, {
      orderModel,
      offerModel,
      establishmentModel,
      appLogger: noopLogger(),
      cacheService: cache,
      // The cancel branches below: unpaid, paid online, reserved.
      paymentAttemptModel: connection.model('PaymentAttempt', PaymentAttemptSchema),
      konnectOrderService: { processRefundRequest: jest.fn().mockResolvedValue(undefined) },
      refundService: {
        processCancelledOrderRefund: jest
          .fn()
          .mockResolvedValue({ success: true, amount: 0, paymentId: '' }),
      },
      eventEmitter: { emit: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [OrdersController],
      providers: [
        { provide: OrdersService, useValue: orders },
        { provide: AppLoggerService, useValue: noopLogger() },
        { provide: KonnectOrderService, useValue: {} },
        { provide: MerchantSalesService, useValue: { cutoff: () => new Date('2026-01-01') } },
        { provide: UnpaidOrderService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(accountAuthGuard(connection))
      .overrideGuard(PickupThrottlerGuard)
      .useValue(allow)
      .overrideGuard(UserThrottlerGuard)
      .useValue(allow)
      .overrideGuard(QueryComplexityGuard)
      .useValue(allow)
      .overrideGuard(AppVersionGuard)
      .useValue(allow)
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

  beforeEach(async () => {
    cache.store.clear();
    await seedOrders();
  });

  const expectNoneOf = (
    reply: Reply,
    orders: ReadonlyArray<{ id: Types.ObjectId; code: string }>,
  ) => {
    for (const o of orders) {
      expect(reply.text).not.toContain(o.id.toString());
      expect(reply.text).not.toContain(`"${o.code}"`);
    }
  };

  // ─── Lists ────────────────────────────────────────────────────────────────

  describe.each([
    ['GET /orders', '/orders?limit=50'],
    ['GET /orders/merchant-orders', '/orders/merchant-orders?limit=50'],
  ])('%s', (_name, path) => {
    it("the manager of Sousse lists Sousse's orders, each with its code", async () => {
      const res = await call('GET', path, SOUSSE_MANAGER);

      expect(res.status).toBe(200);
      expect(idsOf(res)).toEqual(sousseIds);
      const codes = rows(res).map(
        r => (r['pickupDetails'] as Record<string, unknown>)['pickupCode'],
      );
      expect(codes.sort()).toEqual([ORDERS.sousse.code, ORDERS.sousse2.code]);
      expect(res.body['meta']).toMatchObject({ total: 2 });
      expectNoneOf(res, NOT_SOUSSE);
    });

    it('naming Monastir (same owner) or Nabeul still lists none of their orders', async () => {
      for (const other of [monastir, nabeul]) {
        const res = await call(
          'GET',
          `${path}&establishmentId=${other.toString()}`,
          SOUSSE_MANAGER,
        );

        expect(res.status).toBe(200);
        expect(rows(res).every(r => sousseIds.includes(r._id))).toBe(true);
        expectNoneOf(res, NOT_SOUSSE);
      }
    });

    it('a manager with no assignment lists nothing, not even orders they placed', async () => {
      const res = await call('GET', path, UNASSIGNED_MANAGER);

      expect(res.status).toBe(200);
      expect(rows(res)).toEqual([]);
      expect(res.body['meta']).toMatchObject({ total: 0 });
    });
  });

  // ─── Figures ──────────────────────────────────────────────────────────────

  describe('GET /orders/stats', () => {
    it("the manager of Sousse counts Sousse's orders only", async () => {
      const res = await call('GET', '/orders/stats', SOUSSE_MANAGER);

      expect(res.status).toBe(200);
      expect(res.body['data']).toMatchObject({ totalOrders: 2, confirmedOrders: 2 });
    });

    it('a manager with no assignment counts nothing, not even orders they placed', async () => {
      const res = await call('GET', '/orders/stats', UNASSIGNED_MANAGER);

      expect(res.status).toBe(200);
      expect(res.body['data']).toMatchObject({ totalOrders: 0, confirmedOrders: 0 });
    });

    it("the manager's figures follow an order of their point that moved", async () => {
      const before = await call('GET', '/orders/stats', SOUSSE_MANAGER);
      expect(before.body['data']).toMatchObject({ confirmedOrders: 2, readyOrders: 0 });

      const moved = await call('PATCH', `/orders/${ORDERS.sousse.id.toString()}/status`, OWNER, {
        status: OrderStatus.READY_FOR_PICKUP,
      });
      expect(moved.status).toBe(200);

      const after = await call('GET', '/orders/stats', SOUSSE_MANAGER);
      expect(after.body['data']).toMatchObject({ confirmedOrders: 1, readyOrders: 1 });
    });
  });

  describe('GET /orders/merchant-customer-locations', () => {
    it("the manager of Sousse counts Sousse's orders only", async () => {
      const res = await call('GET', '/orders/merchant-customer-locations', SOUSSE_MANAGER);

      expect(res.status).toBe(200);
      expect(res.body['data']).toEqual([{ city: 'Sousse', count: 2 }]);
    });

    it('a manager with no assignment counts nothing', async () => {
      const res = await call('GET', '/orders/merchant-customer-locations', UNASSIGNED_MANAGER);

      expect(res.status).toBe(200);
      expect(res.body['data']).toEqual([]);
    });
  });

  // ─── One order of another point ───────────────────────────────────────────

  describe("the manager of Sousse and one of Monastir's orders (same owner)", () => {
    const target = ORDERS.monastir;
    const stored = async () => {
      const doc = await orderModel.collection.findOne({ _id: target.id });
      const { updatedAt: _u, ...rest } = doc as Record<string, unknown>;
      return rest;
    };

    it.each([
      ['its detail', `/orders/${target.id.toString()}`],
      ['its receipt', `/orders/${target.id.toString()}/receipt`],
      ['its QR code', `/orders/${target.id.toString()}/qr-code`],
    ])('reading %s is refused', async (_label, path) => {
      const res = await call('GET', path, SOUSSE_MANAGER);

      // The error echoes the requested path, so only the code is checked here.
      expect([res.status, res.body['code']]).toEqual([403, 'ACCESS_DENIED']);
      expect(res.text).not.toContain(`"${target.code}"`);
    });

    it.each([
      ['cancelling it', `/orders/${target.id.toString()}/cancel`, { reason: 'Plus de stock' }],
      [
        'approving its pickup extension',
        `/orders/${target.id.toString()}/approve-pickup-extension`,
        { approved: true },
      ],
    ])('%s is refused and nothing is written', async (_label, path, body) => {
      const before = await stored();

      const res = await call('PATCH', path, SOUSSE_MANAGER, body);

      expect(res.status).toBe(403);
      expect(await stored()).toEqual(before);
    });

    it('approving it for expiry writes nothing', async () => {
      const before = await stored();

      const res = await call('PATCH', '/orders/approve-expiration', SOUSSE_MANAGER, {
        orderIds: [target.id.toString()],
      });

      expect(res.status).toBe(200);
      expect(await stored()).toEqual(before);
    });
  });

  // ─── One order, every shop-side route, every actor ────────────────────────

  describe('one Sousse delivery order, opened and acted on by each actor', () => {
    const target = ORDERS.sousse2;
    const id = target.id.toString();

    const stored = async () => {
      const doc = await orderModel.collection.findOne({ _id: target.id });
      const { updatedAt: _u, ...rest } = doc as Record<string, unknown>;
      return rest;
    };
    const reservedStock = async (): Promise<unknown> => {
      const offer = await offerModel.collection.findOne({ _id: sousseOffer });
      return offer?.['reservedQuantity'];
    };

    /** Who asks; `view` is the order shape they must get back. */
    const ACTORS = {
      'the manager of Sousse': { user: SOUSSE_MANAGER, view: 'shop' },
      'the manager of Monastir (same owner)': {
        user: as(new Types.ObjectId(), UserRole.LOCATION_MANAGER, monastir),
        view: 'shop',
      },
      'a manager with no assignment': { user: UNASSIGNED_MANAGER, view: 'shop' },
      'the owner': { user: OWNER, view: 'shop' },
      'another owner': { user: as(otherOwner, UserRole.MERCHANT), view: 'shop' },
      'an admin': { user: as(new Types.ObjectId(), UserRole.ADMIN), view: 'full' },
      /** The order's own customer: never the pickup code, their delivery code instead. */
      'the customer': { user: as(customer, UserRole.CONSUMER), view: 'customer' },
    } as const;
    type ActorName = keyof typeof ACTORS;
    type View = (typeof ACTORS)[ActorName]['view'];

    /**
     * `ok`: allowed and done; `refused`: 403 with the route's own refusal;
     * `role`: 403 from the route's RolesGuard; `200-nothing`: answered, nothing written.
     */
    type Outcome = 'ok' | 'refused' | 'role' | '200-nothing';
    interface Route {
      method: 'GET' | 'PATCH';
      path: string;
      body?: unknown;
      outcomes: Record<ActorName, Outcome>;
      /** The error code of a `refused` answer. */
      refusal: string;
      /** What an allowed call must have done, read back from the database or the reply. */
      tookEffect: (reply: Reply, view: View) => Promise<void>;
    }

    const READ_OUTCOMES: Record<ActorName, Outcome> = {
      'the manager of Sousse': 'ok',
      'the manager of Monastir (same owner)': 'refused',
      'a manager with no assignment': 'refused',
      'the owner': 'ok',
      'another owner': 'refused',
      'an admin': 'ok',
      'the customer': 'ok',
    };
    /** The pickup code a receipt or QR answer must carry for `view`: none for the customer. */
    const codeFor = (view: View): string | undefined =>
      view === 'customer' ? undefined : target.code;

    const ROUTES: Record<string, Route> = {
      'GET /orders/:id': {
        method: 'GET',
        path: `/orders/${id}`,
        outcomes: READ_OUTCOMES,
        refusal: 'ACCESS_DENIED',
        tookEffect: async (reply, view) => {
          const data = reply.body['data'] as Record<string, unknown>;
          expect(data['_id']).toBe(id);
          expect((data['pickupDetails'] as Record<string, unknown>)['pickupCode']).toBe(
            codeFor(view),
          );
          if (view === 'customer') {
            expect(data['deliveryCode']).toBe(target.code);
          }
          await Promise.resolve();
        },
      },
      'GET /orders/:id/receipt': {
        method: 'GET',
        path: `/orders/${id}/receipt`,
        outcomes: READ_OUTCOMES,
        refusal: 'ACCESS_DENIED',
        tookEffect: async (reply, view) => {
          const data = reply.body['data'] as Record<string, unknown>;
          expect(data['orderNumber']).toBe(`ORD-${id.slice(-8)}`);
          expect(data['pickupCode']).toBe(codeFor(view));
          await Promise.resolve();
        },
      },
      'GET /orders/:id/qr-code': {
        method: 'GET',
        path: `/orders/${id}/qr-code`,
        outcomes: READ_OUTCOMES,
        refusal: 'ACCESS_DENIED',
        tookEffect: async (reply, view) => {
          const data = reply.body['data'] as Record<string, unknown>;
          expect(data['qrCode']).toBe(`QR-${id}`);
          expect(data['pickupCode']).toBe(codeFor(view));
          await Promise.resolve();
        },
      },
      'PATCH /orders/:id/cancel': {
        method: 'PATCH',
        path: `/orders/${id}/cancel`,
        body: { reason: 'Plus de stock' },
        outcomes: READ_OUTCOMES,
        refusal: 'ACCESS_DENIED',
        tookEffect: async reply => {
          expect((reply.body['data'] as Record<string, unknown>)['status']).toBe(
            OrderStatus.CANCELLED,
          );
          expect((await stored())['status']).toBe(OrderStatus.CANCELLED);
          expect(await reservedStock()).toBe(0);
        },
      },
      'PATCH /orders/:id/approve-pickup-extension': {
        method: 'PATCH',
        path: `/orders/${id}/approve-pickup-extension`,
        body: { approved: true },
        // The route admits merchants and managers only (RolesGuard).
        outcomes: { ...READ_OUTCOMES, 'an admin': 'role', 'the customer': 'role' },
        refusal: 'ORDER_NOT_YOURS',
        tookEffect: async () => {
          const doc = await stored();
          const request = doc['pickupExtensionRequest'] as { approved: unknown; newDate: Date };
          expect(request.approved).toBe(true);
          expect((doc['pickupDetails'] as { scheduledDate: Date }).scheduledDate).toEqual(
            request.newDate,
          );
        },
      },
      'PATCH /orders/approve-expiration': {
        method: 'PATCH',
        path: '/orders/approve-expiration',
        body: { orderIds: [id] },
        // Bulk: an order the caller does not handle is left out, as a merchant's
        // was before; a manager with no point handles none and is refused.
        outcomes: {
          ...READ_OUTCOMES,
          'the manager of Monastir (same owner)': '200-nothing',
          'another owner': '200-nothing',
          'an admin': 'role',
          'the customer': 'role',
        },
        refusal: 'ORDER_NOT_YOURS',
        tookEffect: async reply => {
          expect(reply.body['data']).toMatchObject({ modifiedCount: 1 });
          expect((await stored())['merchantApprovedExpiration']).toBe(true);
        },
      },
    };

    const CASES = Object.entries(ROUTES).flatMap(([routeName, route]) =>
      (Object.keys(ACTORS) as ActorName[]).map(
        actor => [routeName, actor, route.outcomes[actor]] as const,
      ),
    );

    it.each(CASES)('%s by %s: %s', async (routeName, actor, outcome) => {
      const route = ROUTES[routeName] as Route;
      const { user, view } = ACTORS[actor];
      const before = await stored();
      const stockBefore = await reservedStock();

      const res = await call(route.method, route.path, user, route.body);

      if (outcome !== 'ok') {
        expect(res.status).toBe(outcome === '200-nothing' ? 200 : 403);
        if (outcome === 'refused') {
          expect(res.body['code']).toBe(route.refusal);
        }
        expect(await stored()).toEqual(before);
        expect(await reservedStock()).toBe(stockBefore);
        expect(res.text).not.toContain(`"${target.code}"`);
        return;
      }

      expect(res.status).toBe(200);
      await route.tookEffect(res, view);
      if (view === 'customer') {
        return;
      }
      // Never the customer's view: no deliveryCode, whoever asks from the shop side.
      expect(res.text).not.toContain('deliveryCode');
      // approve-pickup-extension answers a bare message: no order in `data`.
      const data = (res.body['data'] ?? {}) as Record<string, unknown>;
      const pricing = data['pricing'] as Record<string, unknown> | undefined;
      if (view === 'shop') {
        // The merchant view: no delivery money.
        expect(data).not.toHaveProperty('deliveryFee');
        expect(data).not.toHaveProperty('driverEarnings');
        if (pricing) {
          expect(pricing).not.toHaveProperty('total');
          expect(pricing).not.toHaveProperty('deliveryFee');
        }
      } else if (pricing) {
        expect(pricing['total']).toBe(14);
      }
    });

    it.each([`/orders/${id}`, `/orders/${id}/receipt`, `/orders/${id}/qr-code`])(
      'the manager of Sousse reads %s exactly as the owner does',
      async path => {
        const manager = await call('GET', path, SOUSSE_MANAGER);
        const ownerReply = await call('GET', path, OWNER);

        expect(manager.status).toBe(200);
        const { qrCodeImage: _m, ...managerData } = manager.body['data'] as Record<string, unknown>;
        const { qrCodeImage: _o, ...ownerData } = ownerReply.body['data'] as Record<
          string,
          unknown
        >;
        expect(managerData).toEqual(ownerData);
      },
    );
  });

  // ─── PATCH /orders/:id/status ─────────────────────────────────────────────

  /**
   * Marking an order ready for pickup (or confirming it) was MERCHANT and
   * ADMIN only: the manager of the point could accept and progress none of
   * its orders. Who may is `OrdersService.handlesOrder`, as on every other
   * shop-side route, so a manager who placed an order as a customer cannot
   * set its status either.
   */
  describe('PATCH /orders/:id/status to READY_FOR_PICKUP on a Sousse pickup order', () => {
    const target = ORDERS.sousse;
    const path = `/orders/${target.id.toString()}/status`;
    const body = { status: OrderStatus.READY_FOR_PICKUP };
    const statusOf = async (id: Types.ObjectId): Promise<unknown> => {
      const doc = await orderModel.collection.findOne({ _id: id });
      return doc?.['status'];
    };

    it.each([
      ['the manager of Sousse', SOUSSE_MANAGER, 'shop'],
      ['the owner', OWNER, 'shop'],
      ['an admin', as(points.admin, UserRole.ADMIN), 'full'],
    ] as const)('%s marks it ready', async (_who, user, view) => {
      const res = await call('PATCH', path, user, body);

      expect(res.status).toBe(200);
      expect(await statusOf(target.id)).toBe(OrderStatus.READY_FOR_PICKUP);
      const data = res.body['data'] as Record<string, unknown>;
      expect(data['status']).toBe(OrderStatus.READY_FOR_PICKUP);
      expect(res.text).not.toContain('deliveryCode');
      if (view === 'shop') {
        // The merchant view: no customer total.
        expect(data['pricing']).not.toHaveProperty('total');
      }
    });

    it.each([
      [
        'the manager of Monastir (same owner)',
        as(points.monastirManager, UserRole.LOCATION_MANAGER, monastir),
        'ACCESS_DENIED',
      ],
      ['a manager with no assignment', UNASSIGNED_MANAGER, 'ACCESS_DENIED'],
      ['another owner', as(otherOwner, UserRole.MERCHANT), 'ACCESS_DENIED'],
      ['the customer', as(customer, UserRole.CONSUMER), undefined],
    ])('%s is refused and nothing is written', async (_who, user, code) => {
      const res = await call('PATCH', path, user, body);

      expect(res.status).toBe(403);
      if (code !== undefined) {
        expect(res.body['code']).toBe(code);
      }
      expect(await statusOf(target.id)).toBe(OrderStatus.CONFIRMED);
    });

    it('a manager cannot set the status of an order they placed as a customer', async () => {
      const own = ORDERS.managersOwn;

      const res = await call(
        'PATCH',
        `/orders/${own.id.toString()}/status`,
        UNASSIGNED_MANAGER,
        body,
      );

      expect([res.status, res.body['code']]).toEqual([403, 'ACCESS_DENIED']);
      expect(await statusOf(own.id)).toBe(OrderStatus.CONFIRMED);
    });
  });

  // ─── An order the reader placed as a customer ─────────────────────────────

  /**
   * The view follows the reader's relationship to the order, not their role
   * (`OrdersService.handlesOrder`): a merchant or a manager reading an order
   * they placed as a customer gets the customer's view - the total they paid,
   * no commission, no earnings, no pickup code. The detail chose the merchant
   * view from the role, and the receipt and QR code gave any merchant the
   * pickup code.
   */
  describe('an order the reader placed as a customer', () => {
    /** Picked up at Sousse (the owner's), placed by another merchant as a customer. */
    const bought = {
      id: new Types.ObjectId(),
      code: '6666',
    };
    const boughtPath = `/orders/${bought.id.toString()}`;

    beforeEach(async () => {
      const pickedUpAt = new Date();
      await orderModel.collection.insertOne({
        _id: bought.id,
        orderNumber: `ORD-${bought.id.toString().slice(-8)}`,
        customerId: otherOwner,
        merchantId: owner,
        establishmentId: sousse,
        status: OrderStatus.PICKED_UP,
        deliveryMode: 'pickup',
        paymentStatus: 'paid',
        pickedUpAt,
        commission: {
          model: 'V2',
          kind: 'NORMAL',
          accrued: 1.9,
          settled: 0,
          merchantAmount: 8.1,
          dueBefore: 0,
          dueAfter: 1.9,
          appliedAt: pickedUpAt,
        },
        paymentDetails: { method: 'cash_on_pickup', amount: 10, currency: 'TND' },
        pricing: {
          subtotal: 10,
          discountAmount: 0,
          taxAmount: 0,
          deliveryFee: 0,
          total: 10,
          currency: 'TND',
        },
        items: [
          {
            offerId: new Types.ObjectId(),
            offerTitle: 'Panier surprise',
            quantity: 1,
            unitPrice: 10,
            originalPrice: 20,
            discountAmount: 10,
            totalPrice: 10,
          },
        ],
        pickupDetails: {
          pickupCode: bought.code,
          qrCode: `QR-${bought.id.toString()}`,
          scheduledDate: new Date(),
          timeSlot: { startTime: '18:00', endTime: '19:00' },
        },
        createdAt: new Date(),
      } as never);
    });

    const expectCustomerDetail = (res: Reply, total: number) => {
      expect(res.status).toBe(200);
      const data = res.body['data'] as Record<string, unknown>;
      expect(data).not.toHaveProperty('commission');
      expect(data).not.toHaveProperty('earnings');
      expect((data['pricing'] as Record<string, unknown>)['total']).toBe(total);
      expect(data['pickupDetails'] as Record<string, unknown>).not.toHaveProperty('pickupCode');
    };

    it('the merchant who bought it reads its detail as its customer', async () => {
      const res = await call('GET', boughtPath, as(otherOwner, UserRole.MERCHANT));

      expectCustomerDetail(res, 10);
      expect(res.text).not.toContain(`"${bought.code}"`);
    });

    it.each([
      ['its receipt', `${boughtPath}/receipt`],
      ['its QR code', `${boughtPath}/qr-code`],
    ])('the merchant who bought it gets no pickup code on %s', async (_label, path) => {
      const res = await call('GET', path, as(otherOwner, UserRole.MERCHANT));

      expect(res.status).toBe(200);
      expect(res.body['data']).not.toHaveProperty('pickupCode');
      expect(res.text).not.toContain(`"${bought.code}"`);
    });

    it('the merchant who bought it sees the total they paid on the receipt', async () => {
      const res = await call('GET', `${boughtPath}/receipt`, as(otherOwner, UserRole.MERCHANT));

      expect(res.status).toBe(200);
      const data = res.body['data'] as Record<string, unknown>;
      expect((data['pricing'] as Record<string, unknown>)['total']).toBe(10);
    });

    it('the owner who sold it still reads the shop view of the same order', async () => {
      const res = await call('GET', boughtPath, OWNER);

      expect(res.status).toBe(200);
      const data = res.body['data'] as Record<string, unknown>;
      expect(data['commission']).toMatchObject({ merchantAmount: 8.1 });
      expect(data['earnings']).toEqual({ amount: 8.1, verifying: false });
      expect((data['pickupDetails'] as Record<string, unknown>)['pickupCode']).toBe(bought.code);
      expect(data['pricing']).not.toHaveProperty('total');
    });

    it('a manager with no assignment reads an order they placed as its customer', async () => {
      const res = await call(
        'GET',
        `/orders/${ORDERS.managersOwn.id.toString()}`,
        UNASSIGNED_MANAGER,
      );

      expectCustomerDetail(res, 10);
      expect(res.text).not.toContain(`"${ORDERS.managersOwn.code}"`);
    });

    it('the manager of Sousse reads an order they placed at Monastir as its customer', async () => {
      await orderModel.collection.updateOne(
        { _id: ORDERS.monastir.id },
        { $set: { customerId: points.sousseManager } },
      );

      const res = await call('GET', `/orders/${ORDERS.monastir.id.toString()}`, SOUSSE_MANAGER);

      expectCustomerDetail(res, 10);
    });
  });

  // ─── Bodies of the approval routes ────────────────────────────────────────

  /** A body that is missing or malformed answers 400 and writes nothing; it reached the service and answered 500. */
  describe('approval bodies', () => {
    const stored = async () => {
      const docs = await orderModel.collection.find({}).sort({ _id: 1 }).toArray();
      return docs.map(({ updatedAt: _u, ...rest }) => rest);
    };
    const tooMany = Array.from({ length: 101 }, () => new Types.ObjectId().toString());

    it.each([
      ['no body', undefined],
      ['no orderIds', {}],
      ['an empty list', { orderIds: [] }],
      ['a string instead of a list', { orderIds: ORDERS.sousse.id.toString() }],
      ['an id that is not an ObjectId', { orderIds: ['not-an-id'] }],
      ['a 12-character string', { orderIds: ['abcdefghijkl'] }],
      ['a number in the list', { orderIds: [42] }],
      ['101 ids', { orderIds: tooMany }],
    ])('PATCH /orders/approve-expiration with %s: 400', async (_label, body) => {
      const before = await stored();

      const res = await call('PATCH', '/orders/approve-expiration', SOUSSE_MANAGER, body);

      expect([res.status, res.body['code']]).toEqual([400, 'VALIDATION_FAILED']);
      expect(await stored()).toEqual(before);
    });

    it('PATCH /orders/approve-expiration with 100 ids is accepted', async () => {
      const ids = [ORDERS.sousse.id.toString(), ...tooMany.slice(2)];
      expect(ids).toHaveLength(100);

      const res = await call('PATCH', '/orders/approve-expiration', SOUSSE_MANAGER, {
        orderIds: ids,
      });

      expect(res.status).toBe(200);
      expect(res.body['data']).toMatchObject({ modifiedCount: 1 });
    });

    it.each([
      ['no body', undefined],
      ['no approved', {}],
      ['a string', { approved: 'true' }],
      ['a number', { approved: 1 }],
      ['null', { approved: null }],
    ])('PATCH /orders/:id/approve-pickup-extension with %s: 400', async (_label, body) => {
      const before = await stored();

      const res = await call(
        'PATCH',
        `/orders/${ORDERS.sousse.id.toString()}/approve-pickup-extension`,
        SOUSSE_MANAGER,
        body,
      );

      expect([res.status, res.body['code']]).toEqual([400, 'VALIDATION_FAILED']);
      expect(await stored()).toEqual(before);
    });

    it('PATCH /orders/:id/approve-pickup-extension with approved: false declines it', async () => {
      const res = await call(
        'PATCH',
        `/orders/${ORDERS.sousse.id.toString()}/approve-pickup-extension`,
        SOUSSE_MANAGER,
        { approved: false },
      );

      expect(res.status).toBe(200);
      const doc = await orderModel.collection.findOne({ _id: ORDERS.sousse.id });
      expect((doc?.['pickupExtensionRequest'] as { approved: unknown }).approved).toBe(false);
    });
  });

  // ─── Roles with no order list ─────────────────────────────────────────────

  describe('GET /orders as a role with no order list', () => {
    it.each([UserRole.DRIVER, UserRole.MODERATOR])(
      'a %s is refused with 403 ACCESS_DENIED, never a 500',
      async role => {
        const res = await call('GET', '/orders?limit=50', as(new Types.ObjectId(), role));

        expect([res.status, res.body['code']]).toEqual([403, 'ACCESS_DENIED']);
        expect(res.text).not.toContain(ORDERS.sousse.id.toString());
      },
    );
  });

  // ─── An assignment that no longer holds ───────────────────────────────────

  /**
   * The caller is resolved from their user row on every request
   * (`accountAuthGuard`, the JwtStrategy path). A manager whose point was
   * closed, or moved to another company, has no point any more: the user row
   * still named it and they kept running its orders. A paused point is still
   * theirs.
   */
  describe('a manager whose assignment no longer holds', () => {
    const closedOrder = new Types.ObjectId();
    const pausedOrder = new Types.ObjectId();

    beforeEach(async () => {
      const base = await orderModel.collection.findOne({ _id: ORDERS.sousse.id });
      const { _id: _ignored, ...rest } = base as Record<string, unknown>;
      const pickup = (code: string) => ({
        ...(rest['pickupDetails'] as Record<string, unknown>),
        pickupCode: code,
        qrCode: `QR-${code}`,
      });
      await orderModel.collection.insertMany([
        {
          ...rest,
          _id: closedOrder,
          establishmentId: lapsed.closedPoint,
          orderNumber: 'ORD-CLOSED',
          pickupDetails: pickup('7001'),
        },
        {
          ...rest,
          _id: pausedOrder,
          establishmentId: lapsed.pausedPoint,
          orderNumber: 'ORD-PAUSED',
          pickupDetails: pickup('7002'),
        },
      ] as never[]);
    });

    it.each([
      ['a closed point', lapsed.closedPointManager, closedOrder],
      ['a point moved to another company', lapsed.movedPointManager, ORDERS.nabeul.id],
    ])('the manager of %s cannot open its orders (403)', async (_label, manager, order) => {
      const res = await call('GET', `/orders/${order.toString()}`, asAccount(manager));

      expect([res.status, res.body['code']]).toEqual([403, 'ACCESS_DENIED']);
    });

    it.each([
      ['a closed point', lapsed.closedPointManager],
      ['a point moved to another company', lapsed.movedPointManager],
    ])('the manager of %s lists no orders', async (_label, manager) => {
      const res = await call('GET', '/orders?limit=50', asAccount(manager));

      expect(res.status).toBe(200);
      expect(rows(res)).toEqual([]);
    });

    it('the manager of a paused point still opens and lists its orders', async () => {
      const manager = asAccount(lapsed.pausedPointManager);

      const one = await call('GET', `/orders/${pausedOrder.toString()}`, manager);
      const list = await call('GET', '/orders?limit=50', manager);

      expect(one.status).toBe(200);
      expect(idsOf(list)).toEqual([pausedOrder.toString()]);
    });
  });

  // ─── Cached figures follow a cancellation ─────────────────────────────────

  /**
   * Every branch of a cancellation clears the cached figures of the order's
   * merchant and of its point (`invalidateOrderStatsCaches`), read back from
   * the cache store itself.
   */
  describe('a cancelled Sousse order clears the cached figures of its merchant and its point', () => {
    const target = ORDERS.sousse;
    const DAY = 24 * HOUR;

    it.each([
      [
        'unpaid (PENDING_PAYMENT), by its customer',
        'customer',
        { status: OrderStatus.PENDING_PAYMENT },
      ],
      [
        'paid online, by the owner',
        'owner',
        { paymentProvider: 'konnect', paymentStatus: 'paid', paidAt: new Date() },
      ],
      [
        'reserved, by its customer a day ahead',
        'customer',
        {
          status: OrderStatus.RESERVED,
          'pickupDetails.scheduledDate': new Date(Date.now() + 2 * DAY),
        },
      ],
      ['confirmed, by the owner', 'owner', {}],
    ] as const)('%s', async (_label, who, state) => {
      await orderModel.collection.updateOne({ _id: target.id }, { $set: state });
      cache.seedStats(owner, sousse, customer);

      const res = await call(
        'PATCH',
        `/orders/${target.id.toString()}/cancel`,
        who === 'owner' ? OWNER : as(customer, UserRole.CONSUMER),
        { reason: 'Plus besoin' },
      );

      expect(res.status).toBe(200);
      await cache.settled([owner, sousse, customer]);
      expect([cache.hasStats(owner), cache.hasStats(sousse), cache.hasStats(customer)]).toEqual([
        false,
        false,
        false,
      ]);
    });

    it("leaves another point's figures cached", async () => {
      cache.seedStats(monastir);

      await call('PATCH', `/orders/${target.id.toString()}/cancel`, OWNER, { reason: 'Rupture' });

      expect(cache.hasStats(monastir)).toBe(true);
    });
  });
});
