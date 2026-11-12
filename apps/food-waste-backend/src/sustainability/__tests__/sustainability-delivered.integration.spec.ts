/**
 * A delivered order saves bags in a merchant's impact figures (all-time bags
 * and ESG tier, monthly goal, CO2, social impact) exactly as a picked-up one
 * does, against a real MongoDB. Every one of them listed only PICKED_UP and
 * COMPLETED (`.claude/work/order-handover-code.md`, finding 7).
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
import { MerchantGoalSchema, type MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import { SustainabilityService } from '../services/sustainability.service';

const MONGO_URI = requireMongoTestUri();
const BAGS = 3;

const expectedBags = (kind: FulfilmentKind): number => (isFulfilledKind(kind) ? BAGS : 0);

describe('Sustainability figures count a delivered order like a picked-up one (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: SustainabilityService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `sustainability_delivered_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();
    const goalModel = connection.model(
      'MerchantGoal',
      MerchantGoalSchema,
    ) as unknown as Model<MerchantGoalDocument>;

    service = Object.create(SustainabilityService.prototype) as SustainabilityService;
    Object.assign(service, { orderModel, goalModel });
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** A merchant of its own per case; ordered now, so inside this Tunis month too. */
  const seed = async (kind: FulfilmentKind) => {
    const ids = { merchantId: new Types.ObjectId(), establishmentId: new Types.ObjectId() };
    await orderModel.collection.insertOne(
      fulfilmentOrder({
        kind,
        ...ids,
        customerId: new Types.ObjectId(),
        quantity: BAGS,
        createdAt: new Date(),
      }),
    );
    return { merchant: ids.merchantId.toString(), establishment: ids.establishmentId.toString() };
  };

  it.each(FULFILMENT_KINDS)('getAllTimeBagsSaved and getEsgTier: a %s order', async kind => {
    const { merchant, establishment } = await seed(kind);
    expect(await service.getAllTimeBagsSaved({ kind: 'merchant', merchantId: merchant })).toBe(
      expectedBags(kind),
    );
    expect(
      await service.getAllTimeBagsSaved({
        kind: 'merchant',
        merchantId: merchant,
        establishmentId: establishment,
      }),
    ).toBe(expectedBags(kind));
    expect((await service.getEsgTier({ kind: 'merchant', merchantId: merchant })).bagsSaved).toBe(
      expectedBags(kind),
    );
  });

  it.each(FULFILMENT_KINDS)('getMonthlyGoal: a %s order', async kind => {
    const { merchant } = await seed(kind);
    expect(
      (await service.getMonthlyGoal(merchant, { kind: 'merchant', merchantId: merchant }))
        .currentMonthBags,
    ).toBe(expectedBags(kind));
  });

  it.each(FULFILMENT_KINDS)('getCarbonMetrics: a %s order', async kind => {
    const { merchant } = await seed(kind);
    expect(
      (await service.getCarbonMetrics({ kind: 'merchant', merchantId: merchant })).bagsSaved,
    ).toBe(expectedBags(kind));
  });

  it.each(FULFILMENT_KINDS)('getSocialImpact: a %s order', async kind => {
    const { merchant } = await seed(kind);
    expect(
      (await service.getSocialImpact({ kind: 'merchant', merchantId: merchant })).bagsSaved,
    ).toBe(expectedBags(kind));
  });
});
