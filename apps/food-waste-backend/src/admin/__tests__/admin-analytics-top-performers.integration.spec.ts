/**
 * The top merchants on the admin analytics, against a real MongoDB.
 *
 * On 2026-11-02 production's only merchant had sold 54 TND while the
 * platform's revenue for all time was 39 TND. The ranking summed
 * `pricing.total` over every order the merchant ever had, expired and
 * cancelled ones included, whatever period was selected. It now counts the
 * selected period, and only the statuses that earned money (the revenue
 * figures' own `FULFILLED_ORDER_STATUSES`), so no merchant sells more than the
 * platform.
 *
 * Jest pins the process to UTC (global-setup-tz.js), the zone production runs
 * in. Only `Date` is frozen: the MongoDB driver's own timers stay real.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema } from '../../offers/schemas/offer.schema';
import { OrderSchema, OrderStatus, type OrderDocument } from '../../orders/schemas/order.schema';
import { ReviewSchema } from '../../reviews/schemas/review.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { AnalyticsPeriodType } from '../dto/admin-analytics.dto';
import { AdminAnalyticsService } from '../services/admin-analytics.service';

const MONGO_URI = requireMongoTestUri();

/** What every seeded order costs (`pricing.total`). */
const TOTAL = 13;
const DAY = 24 * 60 * 60 * 1000;
const NOW = '2026-11-02T12:00:00.000Z';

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

describe('AdminAnalyticsService - top performing establishments (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let service: AdminAnalyticsService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_analytics_top_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;

    service = Object.create(AdminAnalyticsService.prototype) as AdminAnalyticsService;
    Object.assign(service, {
      userModel: connection.model('User', UserSchema),
      orderModel,
      establishmentModel,
      offerModel: connection.model('Offer', OfferSchema),
      reviewModel: connection.model('Review', ReviewSchema),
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
    await establishmentModel.collection.deleteMany({});
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  async function establishment(name: string): Promise<Types.ObjectId> {
    const _id = new Types.ObjectId();
    await establishmentModel.collection.insertOne({
      _id,
      name,
      type: 'bakery',
      status: 'active',
      isActive: true,
      averageRating: 4,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    return _id;
  }

  /** An order of `establishmentId`, `daysAgo` days before NOW. */
  async function order(
    establishmentId: Types.ObjectId,
    status: OrderStatus,
    daysAgo: number,
  ): Promise<void> {
    const _id = new Types.ObjectId();
    await orderModel.collection.insertOne({
      _id,
      orderNumber: `ORD-${_id.toHexString()}`,
      customerId: new Types.ObjectId(),
      merchantId: new Types.ObjectId(),
      establishmentId,
      status,
      pricing: { subtotal: TOTAL, deliveryFee: 0, total: TOTAL, currency: 'TND' },
      pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
      createdAt: new Date(Date.parse(NOW) - daysAgo * DAY),
    });
  }

  const analyticsFor = async (period: AnalyticsPeriodType) => {
    const result = await service.getPlatformAnalytics({ period, includeDetails: true });
    return result;
  };

  it("counts only the period's orders that earned money", async () => {
    const bakery = await establishment('Bakery');
    await order(bakery, OrderStatus.PICKED_UP, 1); // earned
    await order(bakery, OrderStatus.DELIVERED, 2); // earned
    await order(bakery, OrderStatus.EXPIRED, 2); // never paid for
    await order(bakery, OrderStatus.CANCELLED, 3); // never paid for
    await order(bakery, OrderStatus.PICKED_UP, 20); // before the week

    freezeDate(NOW);
    const { establishments, revenue } = await analyticsFor(AnalyticsPeriodType.WEEK);
    const [top] = establishments.topPerformingEstablishments;

    expect(top).toMatchObject({ id: bakery.toHexString(), name: 'Bakery', type: 'bakery' });
    expect(top?.averageRating).toBe(4);
    expect(top?.totalRevenue).toBe(2 * TOTAL);
    expect(top?.totalRevenue).toBe(revenue.totalRevenue);
    // Every order placed in the period, and the share of them that was collected.
    expect(top?.totalOrders).toBe(4);
    expect(top?.completionRate).toBe(50);
  });

  it('never ranks a merchant above the platform for all time', async () => {
    const bakery = await establishment('Bakery');
    const grocer = await establishment('Grocer');
    await order(bakery, OrderStatus.PICKED_UP, 1);
    await order(bakery, OrderStatus.EXPIRED, 1);
    await order(grocer, OrderStatus.PICKED_UP, 400);
    await order(grocer, OrderStatus.PICKED_UP, 401);

    freezeDate(NOW);
    const { establishments, revenue } = await analyticsFor(AnalyticsPeriodType.ALL_TIME);
    const ranked = establishments.topPerformingEstablishments;

    expect(ranked.map(e => [e.name, e.totalRevenue])).toEqual([
      ['Grocer', 2 * TOTAL],
      ['Bakery', TOTAL],
    ]);
    expect(ranked.reduce((sum, e) => sum + e.totalRevenue, 0)).toBe(revenue.totalRevenue);
  });

  it('ranks equal revenue by the number of orders', async () => {
    const quiet = await establishment('Quiet');
    const busy = await establishment('Busy');
    await order(quiet, OrderStatus.PICKED_UP, 1);
    await order(busy, OrderStatus.PICKED_UP, 1);
    await order(busy, OrderStatus.EXPIRED, 1);

    freezeDate(NOW);
    const { establishments } = await analyticsFor(AnalyticsPeriodType.WEEK);

    expect(establishments.topPerformingEstablishments.map(e => e.name)).toEqual(['Busy', 'Quiet']);
  });

  it('ranks ten real establishments when the best earner no longer exists', async () => {
    // The order outlived its establishment, and it earned the most.
    const gone = new Types.ObjectId();
    for (let i = 0; i < 5; i++) {
      await order(gone, OrderStatus.PICKED_UP, 1);
    }
    for (let i = 0; i < 10; i++) {
      await order(await establishment(`Shop ${i}`), OrderStatus.PICKED_UP, 1);
    }

    freezeDate(NOW);
    const { establishments } = await analyticsFor(AnalyticsPeriodType.WEEK);

    expect(establishments.topPerformingEstablishments).toHaveLength(10);
  });

  it('leaves out a merchant with no order in the period', async () => {
    const bakery = await establishment('Bakery');
    await establishment('Quiet shop');
    await order(bakery, OrderStatus.PICKED_UP, 1);

    freezeDate(NOW);
    const { establishments } = await analyticsFor(AnalyticsPeriodType.WEEK);

    expect(establishments.topPerformingEstablishments.map(e => e.name)).toEqual(['Bakery']);
  });
});
