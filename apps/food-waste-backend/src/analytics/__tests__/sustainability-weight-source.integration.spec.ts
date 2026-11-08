/**
 * The kg saved of an order line take the offer type multiplier only when the
 * weight is a category estimate, against a real MongoDB.
 *
 * The multiplier scales a category's one-item estimate up to a bag (2.5 for a
 * surprise bag). It used to be applied to every weight, so a merchant who
 * stated 1.5 kg per bag and sold 2 bags was credited 7.5 kg instead of 3. A
 * stated weight is the weight field, or a figure in the description or title,
 * in that order, kept only inside the sanity range
 * (`CALCULATION_THRESHOLDS`); outside it the estimate is used, multiplier
 * included (`.claude/work/merchant-offer-shortcuts.md`, PR B).
 *
 * Real: AnalyticsService's sustainability aggregation (offer lookup, weight
 * parsing, multiplier, sums). Stand-ins: cache (off), logging, events.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/analytics/__tests__/sustainability-weight-source
 */
import { formatOfferWeight, OFFER_WEIGHT_KG } from '@foodwaste/shared';
import mongoose, { type Connection, type Model, Types } from 'mongoose';

import {
  fulfilmentOrder,
  type FulfilmentKind,
} from '../../../test/helpers/fulfilment-order-fixtures';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { OfferSchema, OfferType } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import {
  CALCULATION_THRESHOLDS,
  FOOD_IMPACT_COEFFICIENTS,
  OFFER_TYPE_MULTIPLIERS,
} from '../constants/sustainability.constants';
import { AnalyticsService } from '../services/analytics.service';
import { WEIGHT_IN_TEXT_CASES } from '../../../test/helpers/weight-in-text-cases';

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
}

/**
 * The multiplier an estimate takes per type. `parcels_bag` has no entry in
 * OFFER_TYPE_MULTIPLIERS and falls to the pipeline's default (specific items).
 * Typed over every OfferType, so a new type fails to compile here.
 */
const ESTIMATE_MULTIPLIER: Record<OfferType, number> = {
  [OfferType.SURPRISE_BAG]: OFFER_TYPE_MULTIPLIERS.surprise_bag,
  [OfferType.SPECIFIC_ITEMS]: OFFER_TYPE_MULTIPLIERS.specific_items,
  [OfferType.MEAL_DEAL]: OFFER_TYPE_MULTIPLIERS.meal_deal,
  [OfferType.PARCELS_BAG]: OFFER_TYPE_MULTIPLIERS.specific_items,
};

const ALL_TYPES = Object.values(OfferType);

/** No categories: the estimate is the default item weight (0.4 kg). */
const DEFAULT_ITEM_KG = FOOD_IMPACT_COEFFICIENTS.default.avgWeight;

const ORDERED_AT = new Date('2026-10-10T09:00:00Z');

/** Neutral text: no figure a weight could be read from. */
const PLAIN = {
  title: 'Panier du jour',
  description: 'Une selection de produits frais du jour, a recuperer en boutique.',
};

interface OfferFields {
  type: OfferType;
  estimatedWeight?: string;
  title?: string;
  description?: string;
  categories?: string[];
}

describe('kg saved: the type multiplier applies to category estimates only (real MongoDB)', () => {
  let connection: Connection;
  let orderModel: Model<OrderDocument>;
  let service: PrivateMetrics;
  const logger = { log: jest.fn(), error: jest.fn(), warn: jest.fn(), debug: jest.fn() };

  beforeAll(async () => {
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `sustainability_weight_source_${process.pid}_${Date.now()}`,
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

  /** An offer as stored, without the fields the pipeline does not read. */
  const offer = async (fields: OfferFields): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('offers').insertOne({
      _id: id,
      ...PLAIN,
      categories: [],
      ...fields,
    });
    return id;
  };

  /** One fulfilled, paid order per line, all in one shop; returns its kg saved. */
  const foodSaved = async (
    lines: readonly { offerId: Types.ObjectId; quantity: number }[],
    kind: FulfilmentKind = 'picked_up',
  ): Promise<number> => {
    const establishmentId = new Types.ObjectId();
    const [first, ...rest] = lines.map(line =>
      fulfilmentOrder({
        kind,
        merchantId: new Types.ObjectId(),
        establishmentId,
        customerId: new Types.ObjectId(),
        quantity: line.quantity,
        createdAt: ORDERED_AT,
        offerId: line.offerId,
      }),
    );
    if (!first) {
      throw new Error('at least one line');
    }
    // Every line in one order: the pipeline sums the lines of an order.
    const items = [first, ...rest].flatMap(o => o['items'] as unknown[]);
    await orderModel.collection.insertOne({ ...first, items } as never);

    logger.error.mockClear();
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
    expect(result.totalOrders).toBe(1);
    return result.foodSaved;
  };

  describe.each(ALL_TYPES)('a %s', type => {
    it('weight field "1.5 kg", 2 bags: 3 kg, no multiplier', async () => {
      const offerId = await offer({ type, estimatedWeight: '1.5 kg' });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(3, 2);
    });

    it('weight in the description "750 g", 2 bags: 1.5 kg, no multiplier', async () => {
      const offerId = await offer({
        type,
        description: 'Environ 750 g de viennoiseries et de pains du jour.',
      });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(1.5, 2);
    });

    it('weight in the title "2 kg", 3 bags: 6 kg, no multiplier', async () => {
      const offerId = await offer({ type, title: 'Panier de legumes 2 kg' });

      expect(await foodSaved([{ offerId, quantity: 3 }])).toBeCloseTo(6, 2);
    });

    it('no weight written: the category estimate takes the type multiplier', async () => {
      const offerId = await offer({ type });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(
        DEFAULT_ITEM_KG * 2 * ESTIMATE_MULTIPLIER[type],
        2,
      );
    });

    it('a stated weight outside the sanity range: the estimate, multiplier included', async () => {
      const tooHeavy = `${CALCULATION_THRESHOLDS.maxReasonableWeightPerItem + 30} kg`;
      const offerId = await offer({ type, estimatedWeight: tooHeavy });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(
        DEFAULT_ITEM_KG * 2 * ESTIMATE_MULTIPLIER[type],
        2,
      );
    });
  });

  it('the weight field wins over a figure in the description', async () => {
    const offerId = await offer({
      type: OfferType.SURPRISE_BAG,
      estimatedWeight: '1 kg',
      description: 'Un grand panier de 5 kg de fruits et legumes du jour.',
    });

    expect(await foodSaved([{ offerId, quantity: 1 }])).toBeCloseTo(1, 2);
  });

  it('a figure in the description wins over one in the title', async () => {
    const offerId = await offer({
      type: OfferType.SURPRISE_BAG,
      title: 'Panier de legumes 3 kg',
      description: 'Environ 750 g de viennoiseries et de pains du jour.',
    });

    expect(await foodSaved([{ offerId, quantity: 1 }])).toBeCloseTo(0.75, 2);
  });

  // The offer forms and the server accept 0.1 to 50 kg (OFFER_WEIGHT_KG). Every
  // weight they accept must be counted as stated, never swapped here for an
  // estimate times the multiplier, so the two ranges cannot drift apart.
  it.each([OFFER_WEIGHT_KG.min, OFFER_WEIGHT_KG.max])(
    'a weight the offer form accepts at its edge (%d kg) is counted as stated',
    async kg => {
      const offerId = await offer({
        type: OfferType.SURPRISE_BAG,
        estimatedWeight: formatOfferWeight(kg),
      });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(kg * 2, 2);
    },
  );

  // What a merchant actually writes. A figure is a weight only when a unit
  // follows it as a whole word: "12 galettes" is twelve biscuits, not 12 g.
  // A comma is a decimal mark ("1,5 kg"), and "6 x 80 g" is the whole pack.
  // The same table holds `parseWeightFromText` (weight-in-text.spec.ts).
  describe('reading a weight out of the text', () => {
    const ESTIMATE = DEFAULT_ITEM_KG * OFFER_TYPE_MULTIPLIERS.surprise_bag;

    it.each(WEIGHT_IN_TEXT_CASES)('in the title, %s: %j', async (_case, title, kg) => {
      const offerId = await offer({ type: OfferType.SURPRISE_BAG, title });

      expect(await foodSaved([{ offerId, quantity: 1 }])).toBeCloseTo(kg ?? ESTIMATE, 3);
    });

    it('a description read the same way ("1,2 kg")', async () => {
      const offerId = await offer({
        type: OfferType.SURPRISE_BAG,
        description: 'Fruits de saison, environ 1,2 kg par panier.',
      });

      expect(await foodSaved([{ offerId, quantity: 2 }])).toBeCloseTo(2.4, 3);
    });

    it('a count in the description falls through to a weight in the title', async () => {
      const offerId = await offer({
        type: OfferType.SURPRISE_BAG,
        title: 'Panier boulanger 1 kg',
        description: 'Avec 12 galettes et du pain du jour.',
      });

      expect(await foodSaved([{ offerId, quantity: 1 }])).toBeCloseTo(1, 3);
    });
  });

  it('kg saved grow with the quantity, stated or estimated', async () => {
    const stated = await offer({ type: OfferType.SURPRISE_BAG, estimatedWeight: '1.2 kg' });
    const estimated = await offer({ type: OfferType.SURPRISE_BAG });

    expect(await foodSaved([{ offerId: stated, quantity: 5 }])).toBeCloseTo(6, 2);
    expect(await foodSaved([{ offerId: estimated, quantity: 5 }])).toBeCloseTo(
      DEFAULT_ITEM_KG * 5 * OFFER_TYPE_MULTIPLIERS.surprise_bag,
      2,
    );
  });

  it('one order of a stated bag and an estimated one: each line counted its own way', async () => {
    const stated = await offer({ type: OfferType.SURPRISE_BAG, estimatedWeight: '1.5 kg' });
    const estimated = await offer({ type: OfferType.MEAL_DEAL });

    expect(
      await foodSaved([
        { offerId: stated, quantity: 2 },
        { offerId: estimated, quantity: 1 },
      ]),
    ).toBeCloseTo(1.5 * 2 + DEFAULT_ITEM_KG * 1 * OFFER_TYPE_MULTIPLIERS.meal_deal, 2);
  });

  it('a delivered order counts a stated weight the same as a picked-up one', async () => {
    const offerId = await offer({ type: OfferType.SURPRISE_BAG, estimatedWeight: '1.5 kg' });

    expect(await foodSaved([{ offerId, quantity: 2 }], 'delivered')).toBeCloseTo(3, 2);
  });
});
