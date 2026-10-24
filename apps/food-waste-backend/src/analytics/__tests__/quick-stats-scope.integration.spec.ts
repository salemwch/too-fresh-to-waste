/**
 * `GET /analytics/quick-stats` and `POST /analytics/user-analytics` answer
 * only about what the caller may see, over real HTTP against a real MongoDB,
 * through the real `ProSubscriptionGuard` and `RolesGuard`.
 *
 * The analytics controller's class guards are `JwtAuthGuard,
 * ProSubscriptionGuard`. `ProSubscriptionGuard` lets every admin, moderator
 * and consumer through and only checks the plan of merchants and location
 * managers, so a route with no roles check is open to all of them.
 *
 * - quick-stats built its request with no `establishmentIds`, so `orders`
 *   and `sustainability` counted every merchant's orders (and `revenue`,
 *   from the establishment-scoped earnings calculation, was always 0). It now
 *   follows `POST business-metrics`: merchants and location managers only,
 *   scoped by `resolveEffectiveEstablishmentIds`.
 * - user-analytics returned platform-wide user counts, the role breakdown and,
 *   per city, the coordinates of one user's address. It now follows
 *   `GET real-time`: administrators only. No app calls it.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { JwtAuthGuard } from '../../auth/guards/jwt-auth.guard';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { PaymentSchema } from '../../payments/schemas/payment.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { AnalyticsController } from '../controllers/analytics.controller';
import { AnalyticsService } from '../services/analytics.service';

const MONGO_URI = requireMongoTestUri();

type Json = Record<string, unknown>;

interface Caller {
  userId: string;
  role: UserRole;
  assignedEstablishmentId?: string;
}

/** 15 March 2026, 12:00 in Tunis: "this month" is 1-15 March. */
const NOW = '2026-03-15T11:00:00.000Z';
/** 10 March 2026, inside this month. */
const SOLD_AT = new Date('2026-03-10T10:00:00.000Z');
const SUBTOTAL = 10;
/** 81% of the food subtotal: no commission decision, no cutoff configured (LEGACY). */
const EARNED = 8.1;

describe('Analytics routes answer only about the caller (real MongoDB, HTTP)', () => {
  let connection: Connection;
  let orderModel: Model<never>;
  let establishmentModel: Model<never>;
  let userModel: Model<never>;
  let app: INestApplication;
  let base: string;
  /** The signed-in user of the next request. */
  let caller: Caller;

  const signedIn: CanActivate = {
    canActivate: (ctx: ExecutionContext) => {
      const req = ctx.switchToHttp().getRequest<{ user?: unknown }>();
      req.user = { email: 'caller@test.tn', ...caller };
      return true;
    },
  };

  // Two merchants, each with their own Pro establishment and their own sales.
  const merchantA = new Types.ObjectId();
  const merchantB = new Types.ObjectId();
  const establishmentA = new Types.ObjectId();
  const establishmentB = new Types.ObjectId();
  const basicMerchant = new Types.ObjectId();
  const basicEstablishment = new Types.ObjectId();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `analytics_quick_stats_scope_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<never>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<never>;
    userModel = connection.model('User', UserSchema) as unknown as Model<never>;
    const offerModel = connection.model('Offer', OfferSchema);
    const paymentModel = connection.model('Payment', PaymentSchema);

    // The real earnings calculation, as analytics-tunis-day.integration.spec.ts builds it.
    const merchantSalesService = Object.create(
      MerchantSalesService.prototype,
    ) as MerchantSalesService;
    Object.assign(merchantSalesService, {
      orderModel,
      configService: { get: () => undefined },
      sentry: { captureMessage: jest.fn() },
      logger: { error: jest.fn() },
      cache: { acquireOnce: jest.fn().mockResolvedValue(true) },
    });

    const service = Object.create(AnalyticsService.prototype) as AnalyticsService;
    Object.assign(service, {
      userModel,
      establishmentModel,
      offerModel,
      orderModel,
      paymentModel,
      merchantSalesService,
      cacheEnabled: false,
      redisCache: {
        getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
          const fresh = await factory();
          return fresh;
        },
      },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
      eventEmitter: { emit: jest.fn() },
    });

    const moduleRef = await Test.createTestingModule({
      controllers: [AnalyticsController],
      providers: [
        { provide: AnalyticsService, useValue: service },
        // The real ProSubscriptionGuard reads the plan from this model.
        { provide: getModelToken(Establishment.name), useValue: establishmentModel },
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

    await establishmentModel.collection.insertMany([
      { _id: establishmentA, ownerId: merchantA, name: 'Boulangerie A', subscriptionTier: 'pro' },
      { _id: establishmentB, ownerId: merchantB, name: 'Patisserie B', subscriptionTier: 'pro' },
      {
        _id: basicEstablishment,
        ownerId: basicMerchant,
        name: 'Epicerie C',
        subscriptionTier: 'basic',
      },
    ] as never[]);

    // A: 2 sales. B: 3 sales.
    await sold(merchantA, establishmentA, 2);
    await sold(merchantB, establishmentB, 3);

    await userModel.collection.insertMany([
      {
        email: 'a@test.tn',
        role: 'consumer',
        address: {
          city: 'Tunis',
          country: 'Tunisia',
          coordinates: { type: 'Point', coordinates: [10.1815, 36.8065] },
        },
        createdAt: SOLD_AT,
      },
      { email: 'b@test.tn', role: 'merchant', createdAt: SOLD_AT },
    ] as never[]);
  }, 60_000);

  afterAll(async () => {
    await app.close();
    await connection.dropDatabase();
    await connection.close();
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function sold(
    merchantId: Types.ObjectId,
    establishmentId: Types.ObjectId,
    count: number,
  ): Promise<void> {
    for (let i = 0; i < count; i++) {
      const _id = new Types.ObjectId();
      await orderModel.collection.insertOne({
        _id,
        orderNumber: `ORD-${_id.toHexString()}`,
        customerId: new Types.ObjectId(),
        merchantId,
        establishmentId,
        status: OrderStatus.PICKED_UP,
        deliveryMode: 'pickup',
        paymentStatus: 'paid',
        isDeleted: false,
        items: [{ offerId: new Types.ObjectId(), quantity: 1, originalPrice: SUBTOTAL }],
        pricing: { subtotal: SUBTOTAL, discountAmount: 0, deliveryFee: 0, total: SUBTOTAL },
        pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
        pickedUpAt: SOLD_AT,
        createdAt: SOLD_AT,
      } as never);
    }
  }

  function freezeDate(now: string): void {
    jest.useFakeTimers({
      now: new Date(now),
      doNotFake: [
        'setTimeout',
        'clearTimeout',
        'setInterval',
        'clearInterval',
        'setImmediate',
        'clearImmediate',
        'nextTick',
        'hrtime',
        'performance',
        'queueMicrotask',
      ],
    });
  }

  async function quickStats(as: Caller): Promise<{ status: number; json: Json; data: Json }> {
    caller = as;
    freezeDate(NOW);
    const res = await fetch(`${base}/analytics/quick-stats?period=month`);
    const json = (await res.json()) as Json;
    return { status: res.status, json, data: (json['data'] ?? {}) as Json };
  }

  async function userAnalytics(as: Caller): Promise<{ status: number; json: Json }> {
    caller = as;
    const res = await fetch(`${base}/analytics/user-analytics`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        filters: {
          dateRange: { startDate: '2026-03-01T00:00:00.000Z', endDate: '2026-03-31T00:00:00.000Z' },
          granularity: { period: 'day' },
        },
      }),
    });
    const json = (await res.json()) as Json;
    return { status: res.status, json };
  }

  const merchant = (id: Types.ObjectId): Caller => ({
    userId: id.toHexString(),
    role: UserRole.MERCHANT,
  });

  describe('GET /analytics/quick-stats', () => {
    it("a merchant sees their own establishment's orders and earnings, never the other merchant's", async () => {
      const a = await quickStats(merchant(merchantA));
      const b = await quickStats(merchant(merchantB));

      expect(a.status).toBe(200);
      expect(a.data).toMatchObject({ orders: 2, period: 'month' });
      expect(a.data['revenue']).toBeCloseTo(2 * EARNED, 6);
      expect(b.status).toBe(200);
      expect(b.data).toMatchObject({ orders: 3, period: 'month' });
      expect(b.data['revenue']).toBeCloseTo(3 * EARNED, 6);
    });

    it("a merchant's food saved counts only their own sales", async () => {
      const a = await quickStats(merchant(merchantA));
      const b = await quickStats(merchant(merchantB));

      const savedA = (a.data['sustainability'] as Json)['foodSaved'] as number;
      const savedB = (b.data['sustainability'] as Json)['foodSaved'] as number;
      // Every sale is one bag of the same default weight: B saved 3/2 of A.
      expect(savedA).toBeGreaterThan(0);
      expect(savedB).toBeCloseTo((savedA * 3) / 2, 5);
    });

    it('keeps the response shape the web client reads', async () => {
      const a = await quickStats(merchant(merchantA));

      expect(Object.keys(a.data).sort()).toEqual(
        ['averageFoodValue', 'generatedAt', 'orders', 'period', 'revenue', 'sustainability'].sort(),
      );
      expect(a.data['averageFoodValue']).toBe(SUBTOTAL);
    });

    it('a location manager sees only the establishment they are assigned to', async () => {
      const { status, data } = await quickStats({
        userId: new Types.ObjectId().toHexString(),
        role: UserRole.LOCATION_MANAGER,
        assignedEstablishmentId: establishmentB.toHexString(),
      });

      expect(status).toBe(200);
      expect(data['orders']).toBe(3);
      expect(data['revenue']).toBeCloseTo(3 * EARNED, 6);
    });

    it('a merchant who owns no establishment is refused by the plan check', async () => {
      // So the controller's "no establishment, answer zeros" branch cannot be
      // reached over HTTP today: it is there so the scope never depends on
      // the guard. `resolveEffectiveEstablishmentIds` returning [] is covered
      // by services/__tests__/business-metrics-scoping.spec.ts.
      const { status, json } = await quickStats(merchant(new Types.ObjectId()));

      expect(status).toBe(403);
      expect(json['code']).toBe('PRO_PLAN_REQUIRED');
    });

    it('a merchant on the basic plan is refused by the plan check', async () => {
      const { status, json } = await quickStats(merchant(basicMerchant));

      expect(status).toBe(403);
      expect(json['code']).toBe('PRO_PLAN_REQUIRED');
    });

    it.each([
      ['a consumer', UserRole.CONSUMER],
      ['an admin', UserRole.ADMIN],
      ['a moderator', UserRole.MODERATOR],
    ])('%s is refused, never shown platform-wide figures', async (_who, role) => {
      const { status, json, data } = await quickStats({
        userId: new Types.ObjectId().toHexString(),
        role,
      });

      expect(status).toBe(403);
      expect(json['code']).toBe('FORBIDDEN');
      expect(data['orders']).toBeUndefined();
    });

    it('a driver is refused', async () => {
      const { status } = await quickStats({
        userId: new Types.ObjectId().toHexString(),
        role: UserRole.DRIVER,
      });

      expect(status).toBe(403);
    });
  });

  describe('POST /analytics/user-analytics', () => {
    it.each([
      ['a consumer', UserRole.CONSUMER, undefined],
      ['a Pro merchant', UserRole.MERCHANT, merchantA],
      ['a location manager', UserRole.LOCATION_MANAGER, undefined],
      ['a moderator', UserRole.MODERATOR, undefined],
    ])('%s is refused platform-wide user analytics', async (_who, role, id) => {
      const { status, json } = await userAnalytics({
        userId: (id ?? new Types.ObjectId()).toHexString(),
        role,
        ...(role === UserRole.LOCATION_MANAGER
          ? { assignedEstablishmentId: establishmentA.toHexString() }
          : {}),
      });

      expect(status).toBe(403);
      expect(json['data']).toBeUndefined();
    });

    it('an admin still gets them', async () => {
      const { status, json } = await userAnalytics({
        userId: new Types.ObjectId().toHexString(),
        role: UserRole.ADMIN,
      });

      expect(status).toBe(200);
      expect((json['data'] as Json)['totalUsers']).toMatchObject({ value: 2 });
    });
  });
});
