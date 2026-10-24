/**
 * The admin dashboard's periods are Tunis periods, against a real MongoDB.
 *
 * `calculateAnalyticsPeriod` and the fixed "today / this month / this year"
 * windows were built with `new Date(y, m, d)`, which reads the server's zone.
 * The server runs in UTC, so between 00:00 and 01:00 in Tunis "Today" was
 * still yesterday, and on the 1st "This month" (or quarter, or year) was still
 * the previous one. The previous period for the growth rate moved the start
 * back with `setMonth` in the server's zone, which also overflowed: on 31 March
 * "a month earlier" was 3 March, so the two periods overlapped.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EstablishmentSchema } from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { ReviewSchema } from '../../reviews/schemas/review.schema';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { AnalyticsPeriodType } from '../dto/admin-analytics.dto';
import { AdminAnalyticsService } from '../services/admin-analytics.service';

const MONGO_URI = requireMongoTestUri();

/** What every seeded order earns (`pricing.total`). */
const TOTAL = 24;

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

describe('AdminAnalyticsService - Tunis periods (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let userModel: Model<UserDocument>;
  let service: AdminAnalyticsService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_analytics_tunis_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;

    service = Object.create(AdminAnalyticsService.prototype) as AdminAnalyticsService;
    Object.assign(service, {
      userModel,
      orderModel,
      establishmentModel: connection.model('Establishment', EstablishmentSchema),
      offerModel: connection.model('Offer', OfferSchema),
      reviewModel: connection.model('Review', ReviewSchema),
      // Pass-through: each frozen instant must be computed, not served from a
      // previous test's answer.
      redisCache: {
        getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
          const fresh = await factory();
          return fresh;
        },
      },
      logger: { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() },
    });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await orderModel.collection.deleteMany({});
    await userModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  /** A picked-up order earning TOTAL, and a user, both created at `createdAt`. */
  async function activityAt(...instants: string[]): Promise<void> {
    for (const createdAt of instants) {
      const _id = new Types.ObjectId();
      await orderModel.collection.insertOne({
        _id,
        orderNumber: `ORD-${_id.toHexString()}`,
        customerId: new Types.ObjectId(),
        merchantId: new Types.ObjectId(),
        establishmentId: new Types.ObjectId(),
        status: OrderStatus.PICKED_UP,
        pricing: { subtotal: 20, deliveryFee: 4, total: TOTAL, currency: 'TND' },
        pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
        createdAt: new Date(createdAt),
      });
      await userModel.collection.insertOne({
        email: `u-${_id.toHexString()}@example.test`,
        role: 'consumer',
        status: 'active',
        createdAt: new Date(createdAt),
      });
    }
  }

  const analyticsFor = async (period: AnalyticsPeriodType, includeDetails = false) => {
    const result = await service.getPlatformAnalytics({ period, includeDetails });
    return result;
  };

  describe('the selected period', () => {
    it('DAY starts at midnight in Tunis, though it is still yesterday in UTC', async () => {
      await activityAt(
        '2026-03-01T22:59:59.999Z', // the last ms of 1 March in Tunis
        '2026-03-01T23:10:00.000Z', // 2 March 00:10 in Tunis
      );

      freezeDate('2026-03-01T23:30:00.000Z'); // 2 March 00:30 in Tunis
      const { period, orders, users, revenue } = await analyticsFor(AnalyticsPeriodType.DAY);

      expect(period.startDate.toISOString()).toBe('2026-03-01T23:00:00.000Z');
      expect(orders.totalOrders).toBe(1);
      expect(users.totalUsers).toBe(1);
      expect(revenue.totalRevenue).toBe(TOTAL);
    });

    it('MONTH starts on the 1st at midnight in Tunis', async () => {
      await activityAt('2026-02-15T12:00:00.000Z', '2026-02-28T23:10:00.000Z');

      freezeDate('2026-02-28T23:30:00.000Z'); // 1 March 00:30 in Tunis, still February in UTC
      const { period, orders } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(period.startDate.toISOString()).toBe('2026-02-28T23:00:00.000Z');
      expect(orders.totalOrders).toBe(1);
    });

    it('MONTH keeps the first hour of the Tunis month until its last day', async () => {
      await activityAt(
        '2026-01-31T22:50:00.000Z', // 31 January 23:50 in Tunis
        '2026-01-31T23:10:00.000Z', // 1 February 00:10 in Tunis
      );

      freezeDate('2026-02-28T22:30:00.000Z'); // 28 February 23:30 in Tunis
      const { orders } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(orders.totalOrders).toBe(1);
    });

    it('QUARTER starts on 1 April at midnight in Tunis', async () => {
      await activityAt('2026-03-15T12:00:00.000Z', '2026-03-31T23:10:00.000Z');

      freezeDate('2026-03-31T23:30:00.000Z'); // 1 April 00:30 in Tunis, still Q1 in UTC
      const { period, orders } = await analyticsFor(AnalyticsPeriodType.QUARTER);

      expect(period.startDate.toISOString()).toBe('2026-03-31T23:00:00.000Z');
      expect(orders.totalOrders).toBe(1);
    });

    it('YEAR starts on 1 January at midnight in Tunis', async () => {
      await activityAt('2026-12-15T12:00:00.000Z', '2026-12-31T23:10:00.000Z');

      freezeDate('2026-12-31T23:30:00.000Z'); // 1 January 2027 00:30 in Tunis
      const { period, orders } = await analyticsFor(AnalyticsPeriodType.YEAR);

      expect(period.startDate.toISOString()).toBe('2026-12-31T23:00:00.000Z');
      expect(orders.totalOrders).toBe(1);
    });
  });

  describe('the fixed windows, whatever the selection', () => {
    it('counts today, this month and this year from midnight in Tunis', async () => {
      await activityAt(
        '2026-12-15T12:00:00.000Z', // December: last month, last year
        '2026-12-31T22:30:00.000Z', // 31 December 23:30 in Tunis: yesterday
        '2026-12-31T23:10:00.000Z', // 1 January 2027 00:10 in Tunis
      );

      freezeDate('2026-12-31T23:30:00.000Z');
      const { users, revenue } = await analyticsFor(AnalyticsPeriodType.ALL_TIME);

      expect(users.newUsersToday).toBe(1);
      expect(users.newUsersThisMonth).toBe(1);
      expect(revenue.revenueToday).toBe(TOTAL);
      expect(revenue.revenueThisMonth).toBe(TOTAL);
      expect(revenue.revenueThisYear).toBe(TOTAL);
    });

    it('starts "this week" seven days before midnight in Tunis', async () => {
      await activityAt(
        '2026-02-22T22:50:00.000Z', // 22 February 23:50 in Tunis: eight days ago
        '2026-02-22T23:10:00.000Z', // 23 February 00:10 in Tunis: inside
      );

      freezeDate('2026-03-01T23:30:00.000Z'); // 2 March 00:30 in Tunis
      const { users } = await analyticsFor(AnalyticsPeriodType.ALL_TIME);

      expect(users.newUsersThisWeek).toBe(1);
    });
  });

  describe('the previous period behind the growth rate', () => {
    it('is the previous Tunis month, so equal months grow by 0%', async () => {
      await activityAt(
        '2026-01-30T12:00:00.000Z', // January: in neither period
        '2026-01-31T23:30:00.000Z', // 1 February 00:30 in Tunis: previous period
        '2026-03-05T12:00:00.000Z', // current period
      );

      freezeDate('2026-03-10T12:00:00.000Z');
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.revenueGrowthRate).toBe(0);
    });

    it('does not overflow into the current month on the 31st', async () => {
      await activityAt(
        '2026-02-10T12:00:00.000Z', // previous period
        '2026-03-02T12:00:00.000Z', // current period only
      );

      // 31 March: "a month earlier" in the server's zone was 31 February, which
      // JavaScript rolls over to 3 March, so 2 March counted in both periods.
      freezeDate('2026-03-31T12:00:00.000Z');
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.revenueGrowthRate).toBe(0);
    });

    it('compares the Tunis year so far with the same span a year earlier', async () => {
      await activityAt(
        '2025-12-31T22:30:00.000Z', // 31 December 2025 23:30 in Tunis: in neither period
        '2026-01-01T12:00:00.000Z', // previous period
        '2026-01-01T12:30:00.000Z', // previous period
        '2026-12-31T23:10:00.000Z', // 1 January 2027 00:10 in Tunis: current period
        '2027-01-01T12:00:00.000Z', // current period
      );

      freezeDate('2027-01-02T12:00:00.000Z');
      const { revenue } = await analyticsFor(AnalyticsPeriodType.YEAR);

      expect(revenue.revenueGrowthRate).toBe(0);
    });
  });

  describe('order trends', () => {
    it('buckets orders by the Tunis day, matching the period they were selected by', async () => {
      await activityAt('2026-03-01T23:10:00.000Z', '2026-03-01T23:20:00.000Z');

      freezeDate('2026-03-01T23:30:00.000Z'); // 2 March 00:30 in Tunis
      const { orders } = await analyticsFor(AnalyticsPeriodType.DAY, true);

      expect(orders.orderTrends).toEqual([{ date: '2026-03-02', orders: 2, revenue: 2 * TOTAL }]);
    });
  });
});
