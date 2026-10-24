/**
 * "Today", "this month" and "this quarter" on the analytics endpoints are
 * Tunis periods, against a real MongoDB.
 *
 * Both the admin real-time card (`getRealTimeMetrics`) and the quick-stats
 * widget built their periods with `new Date(y, m, d)`, which reads the
 * server's zone. The server runs in UTC, so between 00:00 and 01:00 in Tunis
 * "today" was still yesterday, and on the 1st "this month" (or "this
 * quarter") was still the previous one.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { UserRole } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { AuthenticatedRequest } from '../../common/decorators/get-user.decorator';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { MerchantSalesService } from '../../merchant-sales/merchant-sales.service';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import {
  PaymentSchema,
  PaymentStatus,
  type PaymentDocument,
} from '../../payments/schemas/payment.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { AnalyticsController } from '../controllers/analytics.controller';
import { AnalyticsService } from '../services/analytics.service';

const MONGO_URI = requireMongoTestUri();

// Quick-stats answers about the caller's own establishments: every order
// below is this merchant's.
const MERCHANT_ID = new Types.ObjectId();
const ESTABLISHMENT_ID = new Types.ObjectId();
const asMerchant = {
  user: { userId: MERCHANT_ID.toHexString(), email: 'm@test.tn', role: UserRole.MERCHANT },
} as AuthenticatedRequest;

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

describe('Analytics periods are Tunis periods (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let paymentModel: Model<PaymentDocument>;
  let service: AnalyticsService;
  let controller: AnalyticsController;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `analytics_tunis_day_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    paymentModel = connection.model('Payment', PaymentSchema) as unknown as Model<PaymentDocument>;
    const userModel = connection.model('User', UserSchema);
    const offerModel = connection.model('Offer', OfferSchema);
    const establishmentModel = connection.model('Establishment', EstablishmentSchema);
    await establishmentModel.collection.insertOne({
      _id: ESTABLISHMENT_ID,
      ownerId: MERCHANT_ID,
      subscriptionTier: 'pro',
    });

    // The real earnings calculation, as business-metrics-earnings.integration.spec.ts builds it.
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

    service = Object.create(AnalyticsService.prototype) as AnalyticsService;
    Object.assign(service, {
      userModel,
      establishmentModel,
      offerModel,
      orderModel,
      paymentModel,
      merchantSalesService,
      cacheEnabled: false,
      // Pass-through: each frozen instant must be computed, not served from a
      // previous test's answer.
      redisCache: {
        getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
          const fresh = await factory();
          return fresh;
        },
      },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
      eventEmitter: { emit: jest.fn() },
    });
    controller = new AnalyticsController(service);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await orderModel.collection.deleteMany({});
    await paymentModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function ordered(createdAt: string): Promise<void> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      merchantId: MERCHANT_ID,
      establishmentId: ESTABLISHMENT_ID,
      status: OrderStatus.PICKED_UP,
      pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
      createdAt: new Date(createdAt),
    });
  }

  async function paid(createdAt: string, amount: number): Promise<void> {
    const _id = new Types.ObjectId();
    await paymentModel.collection.insertOne({
      _id,
      merchantTransactionId: `MTX-${_id.toHexString()}`,
      orderId: new Types.ObjectId(),
      status: PaymentStatus.EARNED,
      amount,
      createdAt: new Date(createdAt),
    });
  }

  describe('AnalyticsService.getRealTimeMetrics', () => {
    it('starts today at midnight in Tunis, not at midnight UTC', async () => {
      await ordered('2026-03-01T22:30:00.000Z'); // 1 March 23:30 in Tunis: yesterday
      await ordered('2026-03-01T22:59:59.999Z'); // the last ms of 1 March in Tunis
      await ordered('2026-03-01T23:00:00.000Z'); // 2 March, midnight in Tunis
      await ordered('2026-03-01T23:10:00.000Z'); // 2 March 00:10 in Tunis
      await paid('2026-03-01T22:30:00.000Z', 8);
      await paid('2026-03-01T23:10:00.000Z', 5);

      freezeDate('2026-03-01T23:30:00.000Z'); // 2 March 00:30 in Tunis, still 1 March in UTC
      const metrics = await service.getRealTimeMetrics();

      expect(metrics.ordersToday).toBe(2);
      expect(metrics.revenueToday).toBe(5);
    });

    it('still counts the first hour of the Tunis day once UTC has caught up', async () => {
      await ordered('2026-03-01T23:10:00.000Z'); // 2 March 00:10 in Tunis
      await ordered('2026-03-02T00:10:00.000Z'); // 2 March 01:10 in Tunis
      await paid('2026-03-01T23:10:00.000Z', 5);
      await paid('2026-03-02T00:10:00.000Z', 7);

      freezeDate('2026-03-02T00:30:00.000Z'); // 2 March 01:30 in Tunis
      const metrics = await service.getRealTimeMetrics();

      expect(metrics.ordersToday).toBe(2);
      expect(metrics.revenueToday).toBe(12);
    });

    it('counts an order placed exactly at midnight in Tunis as today', async () => {
      await ordered('2026-03-01T22:59:59.999Z');
      await ordered('2026-03-01T23:00:00.000Z');

      freezeDate('2026-03-01T23:00:00.000Z');
      const metrics = await service.getRealTimeMetrics();

      expect(metrics.ordersToday).toBe(1);
    });
  });

  describe('AnalyticsController.getQuickStats', () => {
    it("'today' starts at midnight in Tunis", async () => {
      await ordered('2026-03-01T22:30:00.000Z'); // 1 March 23:30 in Tunis: yesterday
      await ordered('2026-03-01T23:10:00.000Z'); // 2 March 00:10 in Tunis

      freezeDate('2026-03-01T23:30:00.000Z');
      const stats = await controller.getQuickStats(asMerchant, 'today');

      expect(stats.orders).toBe(1);
    });

    it("'today' at exactly midnight in Tunis is an empty day, not an invalid range", async () => {
      await ordered('2026-03-01T22:30:00.000Z');

      freezeDate('2026-03-01T23:00:00.000Z');
      const stats = await controller.getQuickStats(asMerchant, 'today');

      expect(stats.orders).toBe(0);
    });

    it("'month' starts on the 1st at midnight in Tunis", async () => {
      await ordered('2026-02-15T12:00:00.000Z'); // February
      await ordered('2026-02-28T23:10:00.000Z'); // 1 March 00:10 in Tunis

      freezeDate('2026-02-28T23:30:00.000Z'); // 1 March 00:30 in Tunis, still February in UTC
      const stats = await controller.getQuickStats(asMerchant, 'month');

      expect(stats.orders).toBe(1);
    });

    it("'month' keeps the first hour of the Tunis month until its last day", async () => {
      await ordered('2026-01-31T22:50:00.000Z'); // 31 January 23:50 in Tunis
      await ordered('2026-01-31T23:10:00.000Z'); // 1 February 00:10 in Tunis

      freezeDate('2026-02-28T22:30:00.000Z'); // 28 February 23:30 in Tunis
      const stats = await controller.getQuickStats(asMerchant, 'month');

      expect(stats.orders).toBe(1);
    });

    it("'quarter' starts on 1 April at midnight in Tunis", async () => {
      await ordered('2026-03-15T12:00:00.000Z'); // Q1
      await ordered('2026-03-31T23:10:00.000Z'); // 1 April 00:10 in Tunis: Q2

      freezeDate('2026-03-31T23:30:00.000Z'); // 1 April 00:30 in Tunis, still March in UTC
      const stats = await controller.getQuickStats(asMerchant, 'quarter');

      expect(stats.orders).toBe(1);
    });
  });
});
