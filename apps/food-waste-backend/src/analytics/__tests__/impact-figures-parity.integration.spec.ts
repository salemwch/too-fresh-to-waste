/**
 * The admin dashboard and the merchant carbon report count the same orders and
 * round their impact the same way, against a real MongoDB.
 *
 * Production, 2026-11-07: the same three bags read 15.75 kg of CO₂ on Analytics
 * and 15.8 on the dashboard. Admin kept two decimals, the merchant report one,
 * and each service restated the factors. Both now round through
 * `impactFromTotals`; this holds them to it, over every fulfilment outcome:
 *
 * - only food that reached a customer (picked up, delivered) counts; an order
 *   still with a driver, cancelled, or soft-deleted counts nothing;
 * - the platform bag count is the sum of its merchants' bag counts;
 * - both read the order lines' stored impact (`items.impact`, through
 *   `orderLineImpactStages`), never bags x an average bag (until 2026-11-24
 *   the admin dashboard counted 2.5 kg of CO2e for every bag). These lines
 *   were written before the impact was captured, so both count each bag as
 *   `LINE_WITHOUT_IMPACT`; a line with its own stored weight counts that
 *   weight on both; both round through `impactFromTotals`.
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
import { AnalyticsPeriodType } from '../../admin/dto/admin-analytics.dto';
import type {
  AnalyticsPeriod,
  WasteReductionMetrics,
} from '../../admin/interfaces/admin-analytics.interface';
import { AdminAnalyticsService } from '../../admin/services/admin-analytics.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { SustainabilityService } from '../../sustainability/services/sustainability.service';
import { impactFromTotals } from '../utils/bag-impact.util';
import { LINE_WITHOUT_IMPACT } from '../utils/order-line-impact.pipeline';

const MONGO_URI = requireMongoTestUri();
const ORDERED_AT = new Date('2026-10-10T09:00:00Z');
const PERIOD: AnalyticsPeriod = {
  startDate: new Date('2026-10-01T00:00:00Z'),
  endDate: new Date('2026-10-31T00:00:00Z'),
  periodType: AnalyticsPeriodType.MONTH,
};
/** Bags on every order that must not count: large, so a leak is visible. */
const NOISE_BAGS = 50;

/** The merchant figures of `bags` bags on lines with no stored impact. */
const legacyLinesImpact = (bags: number) => {
  const foodKg = bags * LINE_WITHOUT_IMPACT.kgPerUnit * LINE_WITHOUT_IMPACT.multiplier;
  return impactFromTotals({
    foodKg,
    co2Kg: foodKg * LINE_WITHOUT_IMPACT.carbonPerKg,
    waterLitres: foodKg * LINE_WITHOUT_IMPACT.waterPerKg,
  });
};

interface PrivateAdminAnalytics {
  calculateWasteReductionImpact: (p: AnalyticsPeriod) => Promise<WasteReductionMetrics>;
}

describe('Impact figures agree across admin and merchant surfaces (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let admin: PrivateAdminAnalytics;
  let merchant: SustainabilityService;

  const shopA = { merchantId: new Types.ObjectId(), establishmentId: new Types.ObjectId() };
  const shopB = { merchantId: new Types.ObjectId(), establishmentId: new Types.ObjectId() };

  const seed = async (
    shop: typeof shopA,
    orders: ReadonlyArray<{ kind: (typeof FULFILMENT_KINDS)[number]; quantity: number }>,
    extra: Record<string, unknown> = {},
  ): Promise<void> => {
    await orderModel.collection.insertMany(
      orders.map(o => ({
        ...fulfilmentOrder({
          ...shop,
          kind: o.kind,
          quantity: o.quantity,
          customerId: new Types.ObjectId(),
          createdAt: ORDERED_AT,
        }),
        ...extra,
      })),
    );
  };

  /** Shop A: the production case, 3 bags that reached a customer, plus noise. */
  const seedShopA = async (): Promise<void> => {
    await seed(shopA, [
      { kind: 'picked_up', quantity: 2 },
      { kind: 'delivered', quantity: 1 },
      ...FULFILMENT_KINDS.filter(k => !isFulfilledKind(k)).map(kind => ({
        kind,
        quantity: NOISE_BAGS,
      })),
    ]);
    // Fulfilled, then removed: counts nowhere.
    await seed(shopA, [{ kind: 'picked_up', quantity: NOISE_BAGS }], { isDeleted: true });
  };

  const merchantFigures = async (shop: typeof shopA) => {
    const [carbon, social] = await Promise.all([
      merchant.getCarbonMetrics(
        { kind: 'merchant', merchantId: shop.merchantId.toString() },
        PERIOD.startDate,
      ),
      merchant.getSocialImpact(
        { kind: 'merchant', merchantId: shop.merchantId.toString() },
        PERIOD.startDate,
      ),
    ]);
    return { carbon, social };
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `impact_parity_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    await orderModel.init();

    const analytics = Object.create(AdminAnalyticsService.prototype) as AdminAnalyticsService;
    Object.assign(analytics, { orderModel, logger: { error: jest.fn() } });
    admin = analytics as unknown as PrivateAdminAnalytics;

    // The goal model backs the monthly goal only, not the figures read here.
    merchant = new SustainabilityService(orderModel, {} as never);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    await orderModel.deleteMany({});
  });

  it('one shop: the same bags and the same figures, both from the stored lines', async () => {
    await seedShopA();
    const expected = legacyLinesImpact(3);
    const lines = expected;

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const { carbon, social } = await merchantFigures(shopA);

    expect(platform).toMatchObject({
      totalBagsSaved: 3,
      totalKgSaved: expected.foodKg,
      totalMealsSaved: expected.meals,
      co2ReductionKg: expected.co2Kg,
      waterLitersSaved: expected.waterLitres,
      carKmEquivalent: expected.carKm,
      treeYearsEquivalent: expected.treeYears,
      personDaysOfMeals: expected.personDaysOfMeals,
    });
    expect(carbon).toMatchObject({
      bagsSaved: platform.totalBagsSaved,
      foodWeightKg: lines.foodKg,
      carbonKgAvoided: lines.co2Kg,
      waterLitersAvoided: lines.waterLitres,
      carKmEquivalent: lines.carKm,
    });
    expect(social).toMatchObject({
      bagsSaved: platform.totalBagsSaved,
      foodWeightKg: lines.foodKg,
      mealsDistributed: lines.meals,
    });
    // 3 legacy lines: 1.2 kg of food x 2.5, 3 kg of CO2e on both, not 3
    // average bags (7.5 kg).
    expect([platform.co2ReductionKg, carbon.carbonKgAvoided]).toEqual([3, 3]);
  });

  it('two shops: the platform bag count is the sum of its merchants, each merchant its own lines', async () => {
    await seedShopA();
    await seed(shopB, [{ kind: 'delivered', quantity: 4 }]);

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const [a, b] = await Promise.all([merchantFigures(shopA), merchantFigures(shopB)]);

    expect(platform.totalBagsSaved).toBe(a.carbon.bagsSaved + b.carbon.bagsSaved);
    expect([a.carbon.bagsSaved, b.carbon.bagsSaved]).toEqual([3, 4]);
    expect(platform.co2ReductionKg).toBe(legacyLinesImpact(7).co2Kg);
    expect(b.carbon.carbonKgAvoided).toBe(legacyLinesImpact(4).co2Kg);
  });

  it('a line with its own stored weight counts that weight on the admin dashboard too', async () => {
    // 2 bags of a stated 3 kg each (multiplier 1): 6 kg of food, 15 kg of CO2e.
    await seed(shopB, [{ kind: 'picked_up', quantity: 2 }]);
    await orderModel.collection.updateMany(
      {},
      {
        $set: {
          'items.0.impact': {
            ...LINE_WITHOUT_IMPACT,
            kgPerUnit: 3,
            multiplier: 1,
            weightSource: 'offer_weight',
          },
        },
      },
    );

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const { carbon } = await merchantFigures(shopB);

    expect(platform).toMatchObject({ totalBagsSaved: 2, totalKgSaved: 6, co2ReductionKg: 15 });
    expect(carbon).toMatchObject({ foodWeightKg: 6, carbonKgAvoided: 15 });
    expect(platform.waterLitersSaved).toBe(carbon.waterLitersAvoided);
  });

  it('a line with a non-numeric stored impact counts zero food, and the other figures stand', async () => {
    // 2 good bags of a stated 3 kg (6 kg, 15 kg CO2e), then 3 bags on a line
    // whose stored impact is corrupt: text where numbers belong.
    await seed(shopB, [{ kind: 'picked_up', quantity: 2 }]);
    await orderModel.collection.updateMany(
      {},
      { $set: { 'items.0.impact': { ...LINE_WITHOUT_IMPACT, kgPerUnit: 3, multiplier: 1 } } },
    );
    await seed(shopB, [{ kind: 'delivered', quantity: 3 }]);
    await orderModel.collection.updateOne(
      { 'items.0.impact': { $exists: false } },
      {
        $set: {
          'items.0.impact': {
            ...LINE_WITHOUT_IMPACT,
            kgPerUnit: 'heavy',
            multiplier: ['1'],
            carbonPerKg: '2.5',
            waterPerKg: true,
          },
        },
      },
    );

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const { carbon } = await merchantFigures(shopB);

    // The money figures come from the same aggregation: still there.
    expect(platform.totalBagsSaved).toBe(5);
    expect(platform.estimatedValue).toBeGreaterThan(0);
    expect(platform.actualRevenue).toBeGreaterThan(0);
    expect(platform).toMatchObject({ totalKgSaved: 6, co2ReductionKg: 15 });
    expect(carbon).toMatchObject({ bagsSaved: 5, foodWeightKg: 6, carbonKgAvoided: 15 });
    expect(platform.waterLitersSaved).toBe(carbon.waterLitersAvoided);
  });

  it('nothing fulfilled: every surface reads zero, the empty figures complete', async () => {
    await seed(
      shopA,
      FULFILMENT_KINDS.filter(k => !isFulfilledKind(k)).map(kind => ({
        kind,
        quantity: NOISE_BAGS,
      })),
    );

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const { carbon } = await merchantFigures(shopA);

    expect(platform).toEqual({
      totalBagsSaved: 0,
      totalKgSaved: 0,
      totalMealsSaved: 0,
      co2ReductionKg: 0,
      waterLitersSaved: 0,
      carKmEquivalent: 0,
      treeYearsEquivalent: 0,
      personDaysOfMeals: 0,
      estimatedValue: 0,
      actualRevenue: 0,
    });
    expect([carbon.bagsSaved, carbon.carbonKgAvoided, carbon.carKmEquivalent]).toEqual([0, 0, 0]);
  });
});
