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
 * Since 2026-11-02 only DAY is a calendar period. Week, month, quarter and year
 * are the last 7, 30, 90 and 365 days: "This month" on the 2nd held two days,
 * so the analytics page read 0 orders while the week had four. The previous
 * period is the same length, just before.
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
import type { AnalyticsPeriod } from '../interfaces/admin-analytics.interface';
import { AdminAnalyticsService } from '../services/admin-analytics.service';

const MONGO_URI = requireMongoTestUri();

/** What every seeded order earns (`pricing.total`). */
const TOTAL = 24;

const DAY = 24 * 60 * 60 * 1000;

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

    /*
     * Frozen at 1 January 2027 00:30 in Tunis, the first half hour of a month,
     * a quarter and a year: a calendar period held one order-free half hour.
     */
    it.each([
      [AnalyticsPeriodType.WEEK, 7],
      [AnalyticsPeriodType.MONTH, 30],
      [AnalyticsPeriodType.QUARTER, 90],
      [AnalyticsPeriodType.YEAR, 365],
    ])('%s is the last %i days, so it does not empty on the 1st', async (type, days) => {
      const now = Date.parse('2026-12-31T23:30:00.000Z');
      await activityAt(
        new Date(now - (days + 1) * DAY).toISOString(), // a day before the window
        new Date(now - (days - 1) * DAY).toISOString(), // a day inside it
      );

      freezeDate('2026-12-31T23:30:00.000Z');
      const { period, orders, revenue } = await analyticsFor(type);

      expect(period.startDate.getTime()).toBe(now - days * DAY);
      expect(orders.totalOrders).toBe(1);
      expect(revenue.totalRevenue).toBe(TOTAL);
    });
  });

  it.each([
    ['no period', undefined, 7],
    ['a custom range with no start', AnalyticsPeriodType.CUSTOM, 30],
  ])('%s starts %i days back', async (_case, type, days) => {
    freezeDate('2026-03-10T12:00:00.000Z');
    const { period } = await service.getPlatformAnalytics(type ? { period: type } : {});

    expect(period.startDate.getTime()).toBe(Date.parse('2026-03-10T12:00:00.000Z') - days * DAY);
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
    const NOW = '2026-03-10T12:00:00.000Z';
    /** `days` before NOW, as an ISO instant. */
    const ago = (days: number) => new Date(Date.parse(NOW) - days * DAY).toISOString();

    it('MONTH: the 30 days before the last 30, so two orders against one is +100%', async () => {
      await activityAt(
        ago(5), // current
        ago(20), // current: February, which "this month" left out
        ago(45), // previous
        ago(61), // in neither
      );

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.revenueGrowthRate).toBe(100);
    });

    it('MONTH: an order at the instant the window starts is in the current one only', async () => {
      await activityAt(
        ago(30), // the first instant of the current window
        new Date(Date.parse(ago(30)) - 1).toISOString(), // the last of the previous
      );

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.totalRevenue).toBe(TOTAL);
      expect(revenue.revenueGrowthRate).toBe(0);
    });

    it('DAY: today so far against the same hours yesterday', async () => {
      // 10 March 13:00 in Tunis. Under a day long, so the rate was always 0.
      // Not the 13 hours just before today either (9 March 10:00 to 23:00 UTC).
      await activityAt(
        '2026-03-10T07:00:00.000Z', // today
        '2026-03-10T08:00:00.000Z', // today
        '2026-03-10T09:00:00.000Z', // today
        '2026-03-09T07:00:00.000Z', // yesterday, before 13:00
        '2026-03-09T08:00:00.000Z', // yesterday, before 13:00
        '2026-03-09T13:00:00.000Z', // yesterday, after the same hour: in neither
      );

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.DAY);

      expect(revenue.revenueGrowthRate).toBe(50);
    });

    /*
     * Growth from nothing has no rate. It was Number.MAX_SAFE_INTEGER
     * (9007199254740991) for "infinite", and 0 for nothing against nothing,
     * which reads as "flat".
     */
    it('is null when the previous period earned nothing', async () => {
      await activityAt(ago(1));

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.totalRevenue).toBe(TOTAL);
      expect(revenue.revenueGrowthRate).toBeNull();
    });

    it('is null when neither period earned anything', async () => {
      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.revenueGrowthRate).toBeNull();
    });

    it('is null for all time, which has no period before it', async () => {
      await activityAt(ago(1), ago(400));

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.ALL_TIME);

      expect(revenue.revenueGrowthRate).toBeNull();
    });

    it('stops at 10,000%, past which the figure says no more', async () => {
      await activityAt(ago(45)); // previous: TOTAL
      const _id = new Types.ObjectId();
      await orderModel.collection.insertOne({
        _id,
        orderNumber: `ORD-${_id.toHexString()}`,
        customerId: new Types.ObjectId(),
        merchantId: new Types.ObjectId(),
        establishmentId: new Types.ObjectId(),
        status: OrderStatus.PICKED_UP,
        // 200 times the previous period: +19,900%.
        pricing: { subtotal: 200 * TOTAL, deliveryFee: 0, total: 200 * TOTAL, currency: 'TND' },
        pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
        createdAt: new Date(ago(1)),
      });

      freezeDate(NOW);
      const { revenue } = await analyticsFor(AnalyticsPeriodType.MONTH);

      expect(revenue.revenueGrowthRate).toBe(10000);
    });

    it('is null, not 0, when the revenue query fails', async () => {
      freezeDate(NOW);
      const failing = jest
        .spyOn(orderModel, 'aggregate')
        .mockImplementation(() => Promise.reject(new Error('connection lost')) as never);
      const growth = (
        service as unknown as {
          calculateRevenueGrowthRate(period: AnalyticsPeriod): Promise<number | null>;
        }
      ).calculateRevenueGrowthRate({
        startDate: new Date(ago(30)),
        endDate: new Date(NOW),
        periodType: AnalyticsPeriodType.MONTH,
      });

      const result = await growth.finally(() => failing.mockRestore());

      expect(result).toBeNull();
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
