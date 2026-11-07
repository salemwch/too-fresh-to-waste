/**
 * The one-time bags backfill (`LoyaltyService.getLoyaltyStats`, for an
 * account that has orders but no stored bag count) counts a delivered order's
 * bags exactly as a picked-up one's, against a real MongoDB. It listed only
 * PICKED_UP and COMPLETED, so a customer whose orders were all delivered was
 * stored with 0 bags (`.claude/work/order-handover-code.md`, finding 7).
 *
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */
import mongoose, { Connection, Model, Types } from 'mongoose';

import {
  FULFILMENT_KINDS,
  fulfilmentOrder,
  isFulfilledKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';

const MONGO_URI = requireMongoTestUri();
const BAGS = 3;
/** The account's order count, which the stats fall back to when no bag is found. */
const ORDERS_COUNT = 1;

describe('Loyalty bags backfill counts a delivered order like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let loyaltyModel: Model<LoyaltyAccountDocument>;
  let service: LoyaltyService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `loyalty_bags_backfill_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();
    loyaltyModel = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;

    service = Object.create(LoyaltyService.prototype) as LoyaltyService;
    Object.assign(service, { orderModel, loyaltyModel, logger: { log: jest.fn() } });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it.each(FULFILMENT_KINDS)('a %s order', async kind => {
    const customerId = new Types.ObjectId();
    await loyaltyModel.collection.insertOne({
      userId: customerId,
      totalPoints: 10,
      availablePoints: 10,
      lifetimePointsEarned: 10,
      totalOrdersCount: ORDERS_COUNT,
      totalBagsSaved: 0,
      totalAmountSpent: 0,
      badges: [],
      referralCount: 0,
      joinedAt: new Date('2026-09-01T00:00:00Z'),
    });
    await orderModel.collection.insertOne(
      fulfilmentOrder({
        kind,
        merchantId: new Types.ObjectId(),
        establishmentId: new Types.ObjectId(),
        customerId,
        quantity: BAGS,
        createdAt: new Date('2026-10-01T09:00:00Z'),
      }),
    );

    const stats = await service.getLoyaltyStats(customerId.toString());
    const stored = await loyaltyModel.collection.findOne({ userId: customerId });

    expect(stats.totalBagsSaved).toBe(isFulfilledKind(kind) ? BAGS : ORDERS_COUNT);
    expect(stored?.['totalBagsSaved']).toBe(isFulfilledKind(kind) ? BAGS : 0);
  });
});
