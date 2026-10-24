/**
 * The admin dashboard's hours, days and comparison windows, against a real
 * MongoDB (round 2 of admin-analytics-tunis-day.integration.spec.ts).
 *
 * - The "unusual hour" anomaly grouped offers by `$hour` with no timezone,
 *   so "between 0:00 and 5:00" was 01:00-06:00 in Tunis: an offer created
 *   at 00:30 in Tunis was not flagged, one at 05:30 was.
 * - The session estimate grouped activity by UTC day, so a Tunis evening and
 *   the first hour after Tunis midnight became one long "session".
 * - The cache key named only the period type, so the "today" computed at
 *   23:58 in Tunis was served as "today" until its TTL ran out after
 *   midnight (and "this month" for up to 30 minutes into the next month).
 * - The WEEK and CUSTOM previous periods ended exactly where the current one
 *   starts, and both windows are inclusive (`$gte`/`$lte`), so an order at
 *   that instant counted in both and skewed the growth rate.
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
import { OrderSchema, OrderStatus } from '../../orders/schemas/order.schema';
import { ReviewSchema } from '../../reviews/schemas/review.schema';
import { UserSchema } from '../../users/schemas/user.schema';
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

/** Pass-through: every frozen instant is computed, never served from a previous test. */
const passThrough = {
  getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
    const fresh = await factory();
    return fresh;
  },
  get: async () => {
    const none = await Promise.resolve(null);
    return none;
  },
  set: async () => {
    await Promise.resolve();
  },
};

/** A cache that keeps what it was given under its key, as Redis would within the TTL. */
function keyedCache(): typeof passThrough & { keys: string[] } {
  const store = new Map<string, unknown>();
  return {
    keys: [] as string[],
    async getOrSet(key: string, factory: () => Promise<unknown>) {
      this.keys.push(key);
      if (store.has(key)) {
        const hit = await Promise.resolve(store.get(key));
        return hit;
      }
      const fresh = await factory();
      store.set(key, fresh);
      return fresh;
    },
    get: passThrough.get,
    set: passThrough.set,
  };
}

describe('AdminAnalyticsService - Tunis hours, days and comparison windows (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<never>;
  let offerModel: Model<never>;
  let userModel: Model<never>;
  let service: AdminAnalyticsService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_analytics_tunis_buckets_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<never>;
    offerModel = connection.model('Offer', OfferSchema) as unknown as Model<never>;
    userModel = connection.model('User', UserSchema) as unknown as Model<never>;

    service = new AdminAnalyticsService(
      userModel as never,
      connection.model('Establishment', EstablishmentSchema) as never,
      orderModel as never,
      offerModel as never,
      connection.model('Review', ReviewSchema) as never,
      passThrough as never,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await orderModel.collection.deleteMany({});
    await offerModel.collection.deleteMany({});
    await userModel.collection.deleteMany({});
    Object.assign(service, { redisCache: passThrough });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function orderAt(
    createdAt: string,
    extra: Record<string, unknown> = {},
  ): Promise<Types.ObjectId> {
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
      ...extra,
    } as never);
    return _id;
  }

  async function offersAt(merchantId: Types.ObjectId, ...instants: string[]): Promise<void> {
    for (const createdAt of instants) {
      await offerModel.collection.insertOne({
        merchantId,
        title: 'Panier',
        status: 'active',
        createdAt: new Date(createdAt),
      } as never);
    }
  }

  describe('unusual-hour anomaly', () => {
    it('flags offers created between midnight and 05:00 in Tunis, not in UTC', async () => {
      const night = new Types.ObjectId();
      const dawn = new Types.ObjectId();
      // 2 March 00:10-00:30 in Tunis (23:xx UTC on 1 March): the Tunis night.
      await offersAt(
        night,
        '2026-03-01T23:10:00.000Z',
        '2026-03-01T23:20:00.000Z',
        '2026-03-01T23:30:00.000Z',
      );
      // 2 March 05:10-05:30 in Tunis (04:xx UTC): morning in Tunis.
      await offersAt(
        dawn,
        '2026-03-02T04:10:00.000Z',
        '2026-03-02T04:20:00.000Z',
        '2026-03-02T04:30:00.000Z',
      );

      freezeDate('2026-03-02T08:00:00.000Z');
      const alerts = await service.getAnomalies();

      const unusual = alerts.filter(a => a.type === 'unusual_activity');
      expect(unusual.map(a => a.id)).toEqual([`unusual-${night.toHexString()}-0`]);
      expect(unusual[0]?.description).toContain('between 0:00-1:00');
    });
  });

  describe('average session duration', () => {
    it('never joins a Tunis evening to the hour after Tunis midnight', async () => {
      const customerId = new Types.ObjectId();
      // 2 March 18:00 and 3 March 00:30 in Tunis: one UTC day, two Tunis days.
      await orderAt('2026-03-02T17:00:00.000Z', { customerId, status: OrderStatus.PENDING });
      await orderAt('2026-03-02T23:30:00.000Z', { customerId, status: OrderStatus.PENDING });
      // 4 March 11:00 and 11:30 in Tunis: one session of 30 minutes either way.
      await orderAt('2026-03-04T10:00:00.000Z', { customerId, status: OrderStatus.PENDING });
      await orderAt('2026-03-04T10:30:00.000Z', { customerId, status: OrderStatus.PENDING });

      freezeDate('2026-03-06T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.CUSTOM,
        startDate: '2026-03-01T00:00:00.000Z',
        endDate: '2026-03-05T00:00:00.000Z',
      });

      expect(users.averageSessionDuration).toBe(30);
    });
  });

  describe('average session duration, per customer', () => {
    const range = {
      period: AnalyticsPeriodType.CUSTOM,
      startDate: '2026-03-01T00:00:00.000Z',
      endDate: '2026-03-05T00:00:00.000Z',
    } as const;

    it('two customers ordering once each are not one session', async () => {
      // Orders carry `customerId`; grouping on a field they lack put every
      // order of the day in one group.
      await orderAt('2026-03-02T09:00:00.000Z');
      await orderAt('2026-03-02T10:00:00.000Z');

      freezeDate('2026-03-06T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.averageSessionDuration).toBeNull();
    });

    it('averages each customer day on its own', async () => {
      const a = new Types.ObjectId();
      const b = new Types.ObjectId();
      // Interleaved: a 09:00-09:20, b 09:10-09:50. One merged span would be 50.
      await orderAt('2026-03-02T08:00:00.000Z', { customerId: a });
      await orderAt('2026-03-02T08:10:00.000Z', { customerId: b });
      await orderAt('2026-03-02T08:20:00.000Z', { customerId: a });
      await orderAt('2026-03-02T08:50:00.000Z', { customerId: b });

      freezeDate('2026-03-06T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.averageSessionDuration).toBe(30);
    });

    it('counts every order placed, whatever became of it', async () => {
      const customerId = new Types.ObjectId();
      await orderAt('2026-03-02T08:00:00.000Z', { customerId, status: OrderStatus.CANCELLED });
      await orderAt('2026-03-02T08:20:00.000Z', { customerId, status: OrderStatus.CONFIRMED });

      freezeDate('2026-03-06T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.averageSessionDuration).toBe(20);
    });

    it('is null when nothing was measured, never a figure made up from logins', async () => {
      await userModel.collection.insertOne({
        email: 'seen@example.com',
        role: 'consumer',
        status: 'active',
        lastLoginAt: new Date('2026-03-03T10:00:00.000Z'),
      } as never);

      freezeDate('2026-03-06T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.averageSessionDuration).toBeNull();
    });
  });

  describe('retention', () => {
    // Current: 10-12 March. Previous: [8 March, 10 March).
    const range = {
      period: AnalyticsPeriodType.CUSTOM,
      startDate: '2026-03-10T00:00:00.000Z',
      endDate: '2026-03-12T00:00:00.000Z',
    } as const;

    it("is the share of the previous window's customers who bought again", async () => {
      const back = new Types.ObjectId();
      const gone = new Types.ObjectId();
      await orderAt('2026-03-08T12:00:00.000Z', { customerId: back });
      await orderAt('2026-03-11T12:00:00.000Z', { customerId: back });
      await orderAt('2026-03-09T12:00:00.000Z', { customerId: gone });
      // A new customer this window changes nothing: they were not there to keep.
      await orderAt('2026-03-11T13:00:00.000Z');

      freezeDate('2026-03-15T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.retentionRate).toBe(50);
    });

    it('an order at the instant the window starts is in the current window only', async () => {
      const back = new Types.ObjectId();
      await orderAt('2026-03-08T00:00:00.000Z', { customerId: back }); // the previous start
      await orderAt('2026-03-11T00:00:00.000Z', { customerId: back });
      await orderAt('2026-03-09T00:00:00.000Z'); // previous, never back
      // The start itself. Counted in both windows it would be "retained": 2 of 3.
      await orderAt('2026-03-10T00:00:00.000Z');

      freezeDate('2026-03-15T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.retentionRate).toBe(50);
    });

    it('counts only orders where the food reached the customer', async () => {
      // Cancelled before: not a previous customer, though they bought now.
      const cancelled = new Types.ObjectId();
      await orderAt('2026-03-09T12:00:00.000Z', {
        customerId: cancelled,
        status: OrderStatus.CANCELLED,
      });
      await orderAt('2026-03-11T12:00:00.000Z', { customerId: cancelled });
      // Expired now: did not buy again.
      const expired = new Types.ObjectId();
      await orderAt('2026-03-09T12:00:00.000Z', { customerId: expired });
      await orderAt('2026-03-11T12:00:00.000Z', {
        customerId: expired,
        status: OrderStatus.EXPIRED,
      });
      const back = new Types.ObjectId();
      await orderAt('2026-03-09T12:00:00.000Z', { customerId: back });
      await orderAt('2026-03-11T12:00:00.000Z', {
        customerId: back,
        status: OrderStatus.DELIVERED,
      });

      freezeDate('2026-03-15T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      // Previous customers: expired and back. Bought again: back.
      expect(users.retentionRate).toBe(50);
    });

    it('is 0 when the previous window had no customers', async () => {
      await orderAt('2026-03-11T12:00:00.000Z');

      freezeDate('2026-03-15T12:00:00.000Z');
      const { users } = await service.getPlatformAnalytics(range);

      expect(users.retentionRate).toBe(0);
    });
  });

  describe('the cached answer', () => {
    it('"today" is recomputed at Tunis midnight, not served from yesterday', async () => {
      const cache = keyedCache();
      Object.assign(service, { redisCache: cache });
      await orderAt('2026-03-01T22:30:00.000Z'); // 1 March 23:30 in Tunis

      freezeDate('2026-03-01T22:58:00.000Z'); // 1 March 23:58 in Tunis
      const before = await service.getPlatformAnalytics({ period: AnalyticsPeriodType.DAY });
      expect(before.orders.totalOrders).toBe(1);

      jest.setSystemTime(new Date('2026-03-01T23:01:00.000Z')); // 2 March 00:01 in Tunis
      const after = await service.getPlatformAnalytics({ period: AnalyticsPeriodType.DAY });

      expect(after.period.startDate.toISOString()).toBe('2026-03-01T23:00:00.000Z');
      expect(after.orders.totalOrders).toBe(0);
    });

    it('is still shared within one Tunis day', async () => {
      const cache = keyedCache();
      Object.assign(service, { redisCache: cache });

      freezeDate('2026-03-01T23:01:00.000Z'); // 2 March 00:01 in Tunis
      await service.getPlatformAnalytics({ period: AnalyticsPeriodType.DAY });
      jest.setSystemTime(new Date('2026-03-02T22:58:00.000Z')); // 2 March 23:58 in Tunis
      await service.getPlatformAnalytics({ period: AnalyticsPeriodType.DAY });

      expect(new Set(cache.keys).size).toBe(1);
    });
  });

  describe('the previous period behind the growth rate', () => {
    it('WEEK: an order at the instant the week starts is in the current week only', async () => {
      // The week is [now - 7 days, now]; its previous one ends where it starts.
      await orderAt('2026-03-08T12:00:00.000Z'); // exactly now - 7 days: current
      await orderAt('2026-03-05T12:00:00.000Z'); // previous week

      freezeDate('2026-03-15T12:00:00.000Z');
      const { revenue } = await service.getPlatformAnalytics({ period: AnalyticsPeriodType.WEEK });

      expect(revenue.totalRevenue).toBe(TOTAL);
      expect(revenue.revenueGrowthRate).toBe(0);
    });

    it('CUSTOM: an order at the instant the range starts is in the current range only', async () => {
      await orderAt('2026-03-10T00:00:00.000Z'); // exactly the start: current
      await orderAt('2026-03-09T00:00:00.000Z'); // previous range

      freezeDate('2026-03-15T12:00:00.000Z');
      const { revenue } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.CUSTOM,
        startDate: '2026-03-10T00:00:00.000Z',
        endDate: '2026-03-12T00:00:00.000Z',
      });

      expect(revenue.totalRevenue).toBe(TOTAL);
      expect(revenue.revenueGrowthRate).toBe(0);
    });

    it('CUSTOM: the previous range is as long as the current one', async () => {
      // Current: 10-12 March (2 days). Previous: 8-10 March. 7 March is outside.
      await orderAt('2026-03-11T00:00:00.000Z');
      await orderAt('2026-03-08T00:00:00.000Z'); // the first instant of the previous range
      await orderAt('2026-03-07T23:59:59.999Z'); // before it

      freezeDate('2026-03-15T12:00:00.000Z');
      const { revenue } = await service.getPlatformAnalytics({
        period: AnalyticsPeriodType.CUSTOM,
        startDate: '2026-03-10T00:00:00.000Z',
        endDate: '2026-03-12T00:00:00.000Z',
      });

      expect(revenue.revenueGrowthRate).toBe(0);
    });
  });
});
