/**
 * A delivered order counts in a merchant's analytics exactly as a picked-up
 * one does, against a real MongoDB: the sustainability block (food saved, CO2,
 * orders) listed only `picked_up` and `completed`, so deliveries saved nothing
 * there (`.claude/work/order-handover-code.md`, finding 7). The conversion
 * rate already counted DELIVERED; it is held here too, since both now read
 * the one shared list.
 *
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  FULFILMENT_KINDS,
  fulfilmentOrder,
  isFulfilledKind,
  type FulfilmentKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { AnalyticsService } from '../services/analytics.service';

const MONGO_URI = requireMongoTestUri();

interface Filters {
  dateRange: { startDate: Date; endDate: Date };
  establishmentIds: string[];
  granularity: { period: string };
}

interface PrivateMetrics {
  calculateSustainabilityMetrics: (f: Filters) => Promise<{
    foodSaved: number;
    totalOrders: number;
  }>;
  calculateCurrentBusinessMetrics: (f: Filters) => Promise<{
    totalOrders: number;
    conversionRate: number;
  }>;
}

describe('Merchant analytics count a delivered order like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: PrivateMetrics;
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `analytics_delivered_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();

    const analytics = Object.create(AnalyticsService.prototype) as AnalyticsService;
    Object.assign(analytics, {
      orderModel,
      cacheEnabled: false,
      // Earnings are the shared merchant-sales calculation, proved in its own specs.
      merchantSalesService: {
        summaryForRange: jest
          .fn()
          .mockResolvedValue({ total: { earned: 0, orders: 0, foodValue: 0 } }),
      },
      logger,
      eventEmitter: { emit: jest.fn() },
    });
    service = analytics as unknown as PrivateMetrics;
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const seed = async (kind: FulfilmentKind): Promise<Filters> => {
    const establishmentId = new Types.ObjectId();
    await orderModel.collection.insertOne(
      fulfilmentOrder({
        kind,
        merchantId: new Types.ObjectId(),
        establishmentId,
        customerId: new Types.ObjectId(),
        quantity: 3,
        createdAt: new Date('2026-10-10T09:00:00Z'),
      }),
    );
    return {
      dateRange: {
        startDate: new Date('2026-10-01T00:00:00Z'),
        endDate: new Date('2026-10-31T00:00:00Z'),
      },
      establishmentIds: [establishmentId.toString()],
      granularity: { period: 'day' },
    };
  };

  it.each(FULFILMENT_KINDS)('sustainability metrics: a %s order', async kind => {
    const filters = await seed(kind);
    logger.error.mockClear();
    const result = await service.calculateSustainabilityMetrics.call(service, filters);
    // A zero must be the count, not the error fallback.
    expect(logger.error.mock.calls).toEqual([]);
    expect(result.totalOrders).toBe(isFulfilledKind(kind) ? 1 : 0);
    expect(result.foodSaved > 0).toBe(isFulfilledKind(kind));
  });

  it.each(FULFILMENT_KINDS)('conversion rate: a %s order', async kind => {
    const filters = await seed(kind);
    const result = await service.calculateCurrentBusinessMetrics.call(service, filters);
    expect(result.totalOrders).toBe(1);
    expect(result.conversionRate).toBe(isFulfilledKind(kind) ? 100 : 0);
  });
});
