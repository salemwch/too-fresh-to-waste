/**
 * The merchant sustainability figures (carbon report, social impact, monthly
 * goal, tier, and the all-time impact a public profile will show) count each
 * order line from the impact fixed when the order was placed (`items.impact`),
 * against a real MongoDB.
 *
 * They used to multiply the bag count by one average bag (`BAG_IMPACT`,
 * 1.5 kg), so a 1.2 kg bag of bread and a 1.2 kg tray of meat both read
 * 1.5 kg of food and the same CO2. Owner decision 2026-11-23
 * (`.claude/work/merchant-impact-social-proof.md`): the same line expression
 * the platform analytics reads (`order-line-impact.pipeline.ts`). Bags stay
 * the sum of `items.quantity` over the same orders.
 *
 * The expected figures are written out, not recomputed through the code under
 * test, so a drift in the rounding fails here.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/sustainability/__tests__/sustainability-stored-impact
 */
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  FULFILMENT_KINDS,
  fulfilmentOrder,
  isFulfilledKind,
  type FulfilmentKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { LINE_WITHOUT_IMPACT } from '../../analytics/utils/order-line-impact.pipeline';
import type { ItemImpact } from '../../analytics/utils/item-impact.util';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import type { SalesScope } from '../../merchant-sales/merchant-sales.scope';
import { MerchantGoalSchema, type MerchantGoalDocument } from '../schemas/merchant-goal.schema';
import { SustainabilityService } from '../services/sustainability.service';

/** A line's stored impact: 1.2 kg a bag, stated, carbon 10 and water 1000 per kg. */
const BREAD: ItemImpact = {
  methodVersion: 1,
  kgPerUnit: 1.2,
  weightSource: 'weight_field',
  offerType: 'surprise_bag',
  category: 'Bakery',
  multiplier: 1,
  carbonPerKg: 10,
  waterPerKg: 1000,
  basis: 'order_time',
};

/** An estimated line: 0.4 kg a unit, scaled by 2.5, carbon 27 and water 15415 per kg. */
const MEAT_ESTIMATE: ItemImpact = {
  ...BREAD,
  kgPerUnit: 0.4,
  weightSource: 'category_estimate',
  category: 'Meat',
  multiplier: 2.5,
  carbonPerKg: 27,
  waterPerKg: 15415,
};

interface Line {
  quantity: number;
  /** Omitted: a line written before the impact was captured. */
  impact?: ItemImpact;
}

describe('merchant sustainability figures read the impact stored on each order line (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: SustainabilityService;

  const merchantId = new Types.ObjectId();
  const shopA = new Types.ObjectId();
  const shopB = new Types.ObjectId();
  const MERCHANT: SalesScope = { kind: 'merchant', merchantId: merchantId.toString() };
  const MANAGER_OF_A: SalesScope = { kind: 'establishments', establishmentIds: [shopA.toString()] };

  /** One order of `lines` in `shop`, `kind` and `extra` as given. */
  const seed = async (
    lines: readonly Line[],
    opts: {
      shop?: Types.ObjectId;
      kind?: FulfilmentKind;
      createdAt?: Date;
      extra?: Record<string, unknown>;
    } = {},
  ): Promise<void> => {
    const base = fulfilmentOrder({
      kind: opts.kind ?? 'picked_up',
      merchantId,
      establishmentId: opts.shop ?? shopA,
      customerId: new Types.ObjectId(),
      quantity: 1,
      createdAt: opts.createdAt ?? new Date(),
    });
    const [template] = base['items'] as Record<string, unknown>[];
    const items = lines.map(line => ({
      ...template,
      offerId: new Types.ObjectId(),
      quantity: line.quantity,
      ...(line.impact ? { impact: line.impact } : {}),
    }));
    await orderModel.collection.insertOne({ ...base, items, ...opts.extra } as never);
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `sustainability_stored_impact_merchant_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const goalModel = connection.model(
      'MerchantGoal',
      MerchantGoalSchema,
    ) as unknown as Model<MerchantGoalDocument>;
    await orderModel.init();
    service = new SustainabilityService(orderModel, goalModel);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await orderModel.deleteMany({});
  });

  it('a line with no stored impact counts as an offer with no weight, type or category', () => {
    expect(LINE_WITHOUT_IMPACT).toMatchObject({
      kgPerUnit: 0.4,
      multiplier: 1,
      carbonPerKg: 3.5,
      waterPerKg: 1500,
    });
  });

  it('2 bags of 1.2 kg: 2.4 kg and their own carbon and water, not 2 average bags', async () => {
    await seed([{ quantity: 2, impact: BREAD }]);

    // Two average bags would read 3 kg, 10.5 kg CO2, 4500 L.
    expect(await service.getImpact(MERCHANT)).toEqual({
      bagsSaved: 2,
      foodKg: 2.4,
      meals: 4,
      co2Kg: 24,
      waterLitres: 2400,
      carKm: 200,
      treeYears: 1.14,
      personDaysOfMeals: 1.3,
    });
  });

  it('the carbon report and the social impact show the same line figures', async () => {
    await seed([{ quantity: 2, impact: BREAD }]);

    expect(await service.getCarbonMetrics(MERCHANT)).toEqual({
      bagsSaved: 2,
      foodWeightKg: 2.4,
      carbonKgAvoided: 24,
      waterLitersAvoided: 2400,
      packagingKgSaved: 0.4,
      energyKwhSaved: 10.1,
      carKmEquivalent: 200,
      treesEquivalent: 1,
      periodLabel: 'All time',
    });
    expect(await service.getSocialImpact(MERCHANT)).toEqual({
      bagsSaved: 2,
      mealsDistributed: 4,
      peopleServedEstimate: 1,
      foodWeightKg: 2.4,
      estimatedValueTnd: 12,
      periodLabel: 'All time',
    });
  });

  it('an estimated line takes its stored multiplier, and lines of one order add up', async () => {
    // 0.4 x 2 x 2.5 = 2 kg of meat (54 kg CO2) + 1.2 kg of bread (12 kg CO2).
    await seed([
      { quantity: 2, impact: MEAT_ESTIMATE },
      { quantity: 1, impact: BREAD },
    ]);

    expect(await service.getImpact(MERCHANT)).toMatchObject({
      bagsSaved: 3,
      foodKg: 3.2,
      co2Kg: 66,
      waterLitres: 32030,
    });
  });

  it('a line with no stored impact counts at the default line, not the average bag', async () => {
    // 3 x 0.4 kg = 1.2 kg, 4.2 kg CO2, 1800 L. Three average bags read 4.5 kg.
    await seed([{ quantity: 3 }]);

    expect(await service.getImpact(MERCHANT)).toMatchObject({
      bagsSaved: 3,
      foodKg: 1.2,
      co2Kg: 4.2,
      waterLitres: 1800,
    });
  });

  it('an order that did not reach the customer, or was deleted, counts nothing', async () => {
    await seed([{ quantity: 1, impact: BREAD }]);
    for (const kind of FULFILMENT_KINDS.filter(k => !isFulfilledKind(k))) {
      await seed([{ quantity: 50, impact: MEAT_ESTIMATE }], { kind });
    }
    await seed([{ quantity: 50, impact: MEAT_ESTIMATE }], { extra: { isDeleted: true } });

    expect(await service.getImpact(MERCHANT)).toMatchObject({
      bagsSaved: 1,
      foodKg: 1.2,
      co2Kg: 12,
      waterLitres: 1200,
    });
    expect((await service.getEsgTier(MERCHANT)).bagsSaved).toBe(1);
  });

  it('a delivered order counts like a picked-up one', async () => {
    await seed([{ quantity: 2, impact: BREAD }], { kind: 'delivered' });

    expect(await service.getImpact(MERCHANT)).toMatchObject({ bagsSaved: 2, foodKg: 2.4 });
  });

  it("a location manager's scope counts only the assigned shop", async () => {
    await seed([{ quantity: 2, impact: BREAD }], { shop: shopA });
    await seed([{ quantity: 4, impact: MEAT_ESTIMATE }], { shop: shopB });

    expect(await service.getImpact(MANAGER_OF_A)).toMatchObject({
      bagsSaved: 2,
      foodKg: 2.4,
      co2Kg: 24,
    });
    expect((await service.getCarbonMetrics(MANAGER_OF_A)).foodWeightKg).toBe(2.4);
    // The owner reads both shops: 2.4 + 0.4 x 4 x 2.5 = 6.4 kg.
    expect((await service.getCarbonMetrics(MERCHANT)).foodWeightKg).toBe(6.4);
  });

  it('a scope that names no shop counts nothing', async () => {
    await seed([{ quantity: 2, impact: BREAD }]);

    expect(await service.getImpact({ kind: 'establishments', establishmentIds: [] })).toEqual({
      bagsSaved: 0,
      foodKg: 0,
      meals: 0,
      co2Kg: 0,
      waterLitres: 0,
      carKm: 0,
      treeYears: 0,
      personDaysOfMeals: 0,
    });
  });

  it('a period counts only the orders placed since its start', async () => {
    await seed([{ quantity: 2, impact: BREAD }]);
    await seed([{ quantity: 10, impact: MEAT_ESTIMATE }], {
      createdAt: new Date('2020-01-01T10:00:00Z'),
    });
    const since = new Date(Date.now() - 24 * 60 * 60 * 1000);

    expect(await service.getCarbonMetrics(MERCHANT, since)).toMatchObject({
      bagsSaved: 2,
      foodWeightKg: 2.4,
    });
    expect(await service.getSocialImpact(MERCHANT, since)).toMatchObject({
      bagsSaved: 2,
      foodWeightKg: 2.4,
    });
    // getImpact is all time: both orders. 2.4 + 0.4 x 10 x 2.5 = 12.4 kg.
    expect(await service.getImpact(MERCHANT)).toMatchObject({ bagsSaved: 12, foodKg: 12.4 });
  });

  it("the monthly goal's trees come from this month's line carbon", async () => {
    // 0.4 x 2 x 2.5 = 2 kg of meat, 54 kg CO2: 2.57 tree-years, 3 trees.
    // Two average bags would read 10.5 kg CO2, one tree.
    await seed([{ quantity: 2, impact: MEAT_ESTIMATE }]);

    const goal = await service.getMonthlyGoal(merchantId.toString(), MERCHANT);

    expect(goal).toMatchObject({ currentMonthBags: 2, treesEquivalent: 3 });
  });
});
