/**
 * The merchant sustainability figures count each order line from the impact
 * fixed when the order was placed (`items.impact`), against a real MongoDB.
 *
 * They used to read the offer's title, description, weight, type and category
 * live, so editing an offer restated every past order
 * (`.claude/work/historical-sustainability-integrity.md`). How the impact is
 * computed is `itemImpactOf`'s table (`item-impact.util.spec.ts`); this spec
 * holds the aggregation to the stored numbers: kg = kgPerUnit x quantity x
 * multiplier, carbon and water from the line's own coefficients, and a line
 * with no impact counted as the default estimate and reported.
 *
 * Real: AnalyticsService's sustainability aggregation. Stand-ins: cache (off),
 * logging, events.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/analytics/__tests__/sustainability-stored-impact
 */
import { IMPACT_METHODOLOGY } from '@foodwaste/shared';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  fulfilmentOrder,
  type FulfilmentKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OfferSchema, OfferType } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import {
  FOOD_IMPACT_COEFFICIENTS,
  OFFER_TYPE_MULTIPLIERS,
  SUSTAINABILITY_FACTORS,
} from '../constants/sustainability.constants';
import { AnalyticsService } from '../services/analytics.service';
import { itemImpactOf, type ItemImpact } from '../utils/item-impact.util';

interface Filters {
  dateRange: { startDate: Date; endDate: Date };
  establishmentIds: string[];
  granularity: { period: string };
}

interface Figures {
  foodSaved: number;
  carbonReduced: number;
  waterSaved: number;
  packagingSaved: number;
  energySaved: number;
  totalOrders: number;
}

interface PrivateMetrics {
  calculateSustainabilityMetrics: (f: Filters) => Promise<Figures>;
}

const ORDERED_AT = new Date('2026-10-10T09:00:00Z');
const DEFAULT = FOOD_IMPACT_COEFFICIENTS.default;
const MEAT = FOOD_IMPACT_COEFFICIENTS.meat;

/**
 * What the figures report as carbon for `kg` of food: the stored factor alone.
 * The FAO factor is the food's whole footprint; nothing is added on top.
 */
const carbonOf = (kg: number, carbonPerKg: number): number => kg * carbonPerKg;

/** A stated 1.5 kg surprise bag of meat. */
const STATED_MEAT = itemImpactOf({
  type: OfferType.SURPRISE_BAG,
  estimatedWeight: '1.5 kg',
  categories: ['Meat'],
});

/** An estimated meal deal with no category. */
const ESTIMATED_MEAL = itemImpactOf({ type: OfferType.MEAL_DEAL });

interface Line {
  quantity: number;
  /** Omitted: a line written before the capture. */
  impact?: ItemImpact;
}

describe('sustainability figures read the impact stored on each order line (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: PrivateMetrics;
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `sustainability_stored_impact_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    connection.model('Offer', OfferSchema);
    await orderModel.init();

    const analytics = Object.create(AnalyticsService.prototype) as AnalyticsService;
    Object.assign(analytics, {
      orderModel,
      cacheEnabled: false,
      logger,
      eventEmitter: { emit: jest.fn() },
    });
    service = analytics as unknown as PrivateMetrics;
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** Fulfilled, paid orders of `lines` (one order each) in a shop of their own; returns its figures. */
  const figuresOfOrders = async (
    orders: readonly (readonly Line[])[],
    kind: FulfilmentKind = 'picked_up',
  ): Promise<Figures> => {
    const establishmentId = new Types.ObjectId();
    for (const lines of orders) {
      await insertOrder(establishmentId, lines, kind);
    }
    logger.error.mockClear();
    logger.warn.mockClear();
    const result = await service.calculateSustainabilityMetrics.call(service, {
      dateRange: {
        startDate: new Date('2026-10-01T00:00:00Z'),
        endDate: new Date('2026-10-31T00:00:00Z'),
      },
      establishmentIds: [establishmentId.toHexString()],
      granularity: { period: 'day' },
    });
    // A zero must be the figure, not the error fallback.
    expect(logger.error.mock.calls).toEqual([]);
    expect(result.totalOrders).toBe(orders.length);
    return result;
  };

  /** One fulfilled, paid order of `lines` in a shop of its own; returns its figures. */
  const figuresOf = async (
    lines: readonly Line[],
    kind: FulfilmentKind = 'picked_up',
  ): Promise<Figures> => {
    const result = await figuresOfOrders([lines], kind);
    return result;
  };

  const insertOrder = async (
    establishmentId: Types.ObjectId,
    lines: readonly Line[],
    kind: FulfilmentKind,
  ): Promise<void> => {
    const base = fulfilmentOrder({
      kind,
      merchantId: new Types.ObjectId(),
      establishmentId,
      customerId: new Types.ObjectId(),
      quantity: 1,
      createdAt: ORDERED_AT,
    });
    const [template] = base['items'] as Record<string, unknown>[];
    const items = lines.map(line => ({
      ...template,
      // No offer is stored at all: the figures must not need one.
      offerId: new Types.ObjectId(),
      quantity: line.quantity,
      ...(line.impact ? { impact: line.impact } : {}),
    }));
    await orderModel.collection.insertOne({ ...base, items } as never);
  };

  it('a stated weight: kgPerUnit x quantity, carbon and water at the stored coefficients', async () => {
    const figures = await figuresOf([{ quantity: 2, impact: STATED_MEAT }]);

    expect(figures.foodSaved).toBeCloseTo(3, 2);
    expect(figures.carbonReduced).toBeCloseTo(carbonOf(3, MEAT.carbonFootprint), 1);
    expect(figures.waterSaved).toBe(Math.round(3 * IMPACT_METHODOLOGY.waterLitresPerKg));
    // Packaging and energy from the same 3 kg.
    expect(figures.packagingSaved).toBeCloseTo(3 * SUSTAINABILITY_FACTORS.packagingReduction, 2);
    expect(figures.energySaved).toBeCloseTo(3 * SUSTAINABILITY_FACTORS.energySavings, 2);
    expect(logger.warn.mock.calls).toEqual([]);
  });

  it('two orders count as two, their lines summed', async () => {
    const figures = await figuresOfOrders([
      [{ quantity: 2, impact: STATED_MEAT }],
      [{ quantity: 1, impact: STATED_MEAT }],
    ]);

    expect(figures.foodSaved).toBeCloseTo(4.5, 2);
  });

  it('an estimate: the stored multiplier applies', async () => {
    const kg = DEFAULT.avgWeight * 2 * OFFER_TYPE_MULTIPLIERS.meal_deal;

    const figures = await figuresOf([{ quantity: 2, impact: ESTIMATED_MEAL }]);

    expect(figures.foodSaved).toBeCloseTo(kg, 2);
    expect(figures.waterSaved).toBe(Math.round(kg * IMPACT_METHODOLOGY.waterLitresPerKg));
  });

  it('one order of a stated line and an estimated one: each counted its own way', async () => {
    const figures = await figuresOf([
      { quantity: 2, impact: STATED_MEAT },
      { quantity: 1, impact: ESTIMATED_MEAL },
    ]);

    expect(figures.foodSaved).toBeCloseTo(
      1.5 * 2 + DEFAULT.avgWeight * OFFER_TYPE_MULTIPLIERS.meal_deal,
      2,
    );
  });

  it("a line stored under an older method keeps its own coefficients, not today's", async () => {
    const older: ItemImpact = {
      ...STATED_MEAT,
      methodVersion: 0,
      kgPerUnit: 2,
      multiplier: 1,
      carbonPerKg: 10,
      waterPerKg: 1000,
    };

    const figures = await figuresOf([{ quantity: 1, impact: older }]);

    expect(figures.foodSaved).toBeCloseTo(2, 2);
    expect(figures.carbonReduced).toBeCloseTo(carbonOf(2, 10), 1);
    expect(figures.waterSaved).toBe(2000);
  });

  it('a line with no impact counts as the default estimate and is reported', async () => {
    const figures = await figuresOf([{ quantity: 3 }, { quantity: 1, impact: STATED_MEAT }]);

    expect(figures.foodSaved).toBeCloseTo(DEFAULT.avgWeight * 3 + 1.5, 2);
    expect(figures.carbonReduced).toBeCloseTo(
      carbonOf(DEFAULT.avgWeight * 3, DEFAULT.carbonFootprint) +
        carbonOf(1.5, MEAT.carbonFootprint),
      1,
    );
    expect(figures.waterSaved).toBe(
      Math.round(
        DEFAULT.avgWeight * 3 * IMPACT_METHODOLOGY.waterLitresPerKg +
          1.5 * IMPACT_METHODOLOGY.waterLitresPerKg,
      ),
    );
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0]?.[0])).toContain('1 order line(s)');
  });

  it('the report counts lines without impact, not orders', async () => {
    await figuresOf([{ quantity: 1 }, { quantity: 2 }, { quantity: 1, impact: STATED_MEAT }]);

    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(String(logger.warn.mock.calls[0]?.[0])).toContain('2 order line(s)');
  });

  it('a delivered order counts the same as a picked-up one', async () => {
    const figures = await figuresOf([{ quantity: 2, impact: STATED_MEAT }], 'delivered');

    expect(figures.foodSaved).toBeCloseTo(3, 2);
  });
});
