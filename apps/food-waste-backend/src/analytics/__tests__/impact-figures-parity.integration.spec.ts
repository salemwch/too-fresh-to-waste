/**
 * The admin dashboard, admin Analytics and the merchant carbon report show the
 * same impact figures for the same orders, against a real MongoDB.
 *
 * Production, 2026-11-07: the same three bags read 15.75 kg of CO₂ on Analytics
 * and 15.8 on the dashboard. Admin kept two decimals, the merchant report one,
 * and each service restated the factors. Both now derive from `bagImpact`;
 * this holds them to it, over every fulfilment outcome:
 *
 * - only food that reached a customer (picked up, delivered) counts; an order
 *   still with a driver, cancelled, or soft-deleted counts nothing;
 * - each surface shows `bagImpact` of its own bag count, so a figure can only
 *   differ when the bags differ;
 * - the platform bag count is the sum of its merchants' bag counts.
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
import { bagImpact } from '../utils/bag-impact.util';

const MONGO_URI = requireMongoTestUri();
const ORDERED_AT = new Date('2026-10-10T09:00:00Z');
const PERIOD: AnalyticsPeriod = {
  startDate: new Date('2026-10-01T00:00:00Z'),
  endDate: new Date('2026-10-31T00:00:00Z'),
  periodType: AnalyticsPeriodType.MONTH,
};
/** Bags on every order that must not count: large, so a leak is visible. */
const NOISE_BAGS = 50;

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

  it('one shop: admin and the merchant report show the same figures, from bagImpact(3)', async () => {
    await seedShopA();
    const expected = bagImpact(3);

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
      bagsSaved: 3,
      foodWeightKg: platform.totalKgSaved,
      carbonKgAvoided: platform.co2ReductionKg,
      waterLitersAvoided: platform.waterLitersSaved,
      carKmEquivalent: platform.carKmEquivalent,
    });
    expect(social).toMatchObject({
      foodWeightKg: platform.totalKgSaved,
      mealsDistributed: platform.totalMealsSaved,
    });
    // The figure production showed two ways.
    expect([platform.co2ReductionKg, carbon.carbonKgAvoided]).toEqual([15.8, 15.8]);
  });

  it('two shops: the platform bag count is the sum of its merchants, and each surface is bagImpact of its own bags', async () => {
    await seedShopA();
    await seed(shopB, [{ kind: 'delivered', quantity: 4 }]);

    const platform = await admin.calculateWasteReductionImpact(PERIOD);
    const [a, b] = await Promise.all([merchantFigures(shopA), merchantFigures(shopB)]);

    expect(platform.totalBagsSaved).toBe(a.carbon.bagsSaved + b.carbon.bagsSaved);
    expect([a.carbon.bagsSaved, b.carbon.bagsSaved]).toEqual([3, 4]);
    expect(platform.co2ReductionKg).toBe(bagImpact(7).co2Kg);
    expect(b.carbon.carbonKgAvoided).toBe(bagImpact(4).co2Kg);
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
