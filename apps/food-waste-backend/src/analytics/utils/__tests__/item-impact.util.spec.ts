import { formatOfferWeight, IMPACT_METHODOLOGY, OFFER_WEIGHT_KG } from '@foodwaste/shared';

import { WEIGHT_IN_TEXT_CASES } from '../../../../test/helpers/weight-in-text-cases';
import { OfferType } from '../../../offers/schemas/offer.schema';
import {
  CALCULATION_THRESHOLDS,
  FOOD_IMPACT_COEFFICIENTS,
  IMPACT_METHOD_VERSION,
  OFFER_TYPE_MULTIPLIERS,
} from '../../constants/sustainability.constants';
import { itemImpactOf, type ImpactSource } from '../item-impact.util';

/**
 * The impact inputs of one order line, fixed when the order is placed and
 * read by the sustainability figures. One calculation for order creation and
 * the backfill (`.claude/work/historical-sustainability-integrity.md`).
 */

/** The multiplier an estimate takes, typed over every OfferType so a new type fails here. */
const ESTIMATE_MULTIPLIER: Record<OfferType, number> = {
  [OfferType.SURPRISE_BAG]: OFFER_TYPE_MULTIPLIERS.surprise_bag,
  [OfferType.SPECIFIC_ITEMS]: OFFER_TYPE_MULTIPLIERS.specific_items,
  [OfferType.MEAL_DEAL]: OFFER_TYPE_MULTIPLIERS.meal_deal,
  // No entry in OFFER_TYPE_MULTIPLIERS: counted as specific items.
  [OfferType.PARCELS_BAG]: OFFER_TYPE_MULTIPLIERS.specific_items,
};

const PLAIN = {
  title: 'Panier du jour',
  description: 'Une selection de produits frais du jour, a recuperer en boutique.',
};
const DEFAULT = FOOD_IMPACT_COEFFICIENTS.default;
const TOO_HEAVY = `${CALCULATION_THRESHOLDS.maxReasonableWeightPerItem + 30} kg`;

const impact = (fields: ImpactSource) => itemImpactOf({ ...PLAIN, categories: [], ...fields });

describe('itemImpactOf', () => {
  describe.each(Object.values(OfferType))('a %s', type => {
    it.each<[string, ImpactSource, number, string]>([
      ['the weight field', { estimatedWeight: '1.5 kg' }, 1.5, 'weight_field'],
      ['the description', { description: 'Environ 750 g de pains.' }, 0.75, 'description'],
      ['the title', { title: 'Panier de legumes 2 kg' }, 2, 'title'],
    ])('a weight in %s is kept as stated, with no multiplier', (_where, fields, kg, source) => {
      expect(impact({ type, ...fields })).toMatchObject({
        kgPerUnit: kg,
        weightSource: source,
        multiplier: 1,
        offerType: type,
      });
    });

    it('no weight written: the category estimate takes the type multiplier', () => {
      expect(impact({ type })).toMatchObject({
        kgPerUnit: DEFAULT.avgWeight,
        weightSource: 'category_estimate',
        multiplier: ESTIMATE_MULTIPLIER[type],
      });
    });

    it.each([
      ['above', TOO_HEAVY],
      ['below', '5 g'],
    ])('a stated weight %s the sanity range: the estimate, multiplier included', (_s, weight) => {
      expect(impact({ type, estimatedWeight: weight })).toMatchObject({
        kgPerUnit: DEFAULT.avgWeight,
        weightSource: 'category_estimate',
        multiplier: ESTIMATE_MULTIPLIER[type],
      });
    });
  });

  it.each([
    CALCULATION_THRESHOLDS.minReasonableWeightPerItem,
    CALCULATION_THRESHOLDS.maxReasonableWeightPerItem,
  ])('a weight exactly at the edge of the range (%d kg) is stated', kg => {
    expect(impact({ type: OfferType.SURPRISE_BAG, estimatedWeight: `${kg} kg` })).toMatchObject({
      kgPerUnit: kg,
      weightSource: 'weight_field',
      multiplier: 1,
    });
  });

  // The offer forms and the server accept OFFER_WEIGHT_KG, written by
  // formatOfferWeight. Every weight they accept must count as stated, never
  // swapped for an estimate times the multiplier, so the two ranges cannot drift.
  it.each([OFFER_WEIGHT_KG.min, OFFER_WEIGHT_KG.max])(
    'a weight the offer form accepts at its edge (%d kg) is stated',
    kg => {
      expect(
        impact({ type: OfferType.SURPRISE_BAG, estimatedWeight: formatOfferWeight(kg) }),
      ).toMatchObject({ kgPerUnit: kg, weightSource: 'weight_field', multiplier: 1 });
    },
  );

  it('the weight field wins over the description, the description over the title', () => {
    expect(
      impact({ estimatedWeight: '1 kg', description: 'Panier de 5 kg', title: 'Lot 3 kg' })
        .kgPerUnit,
    ).toBe(1);
    expect(impact({ description: 'Panier de 5 kg', title: 'Lot 3 kg' }).kgPerUnit).toBe(5);
  });

  it('the first figure out of range is not skipped for a later one', () => {
    expect(
      impact({ type: OfferType.SURPRISE_BAG, estimatedWeight: TOO_HEAVY, title: 'Lot 2 kg' }),
    ).toMatchObject({ weightSource: 'category_estimate', kgPerUnit: DEFAULT.avgWeight });
  });

  it('a count in the description falls through to a weight in the title', () => {
    expect(
      impact({ title: 'Panier boulanger 1 kg', description: 'Avec 12 galettes du jour.' }),
    ).toMatchObject({ kgPerUnit: 1, weightSource: 'title' });
  });

  describe('reading a weight out of the title', () => {
    it.each(WEIGHT_IN_TEXT_CASES)('%s: %j', (_case, title, kg) => {
      const read = impact({ type: OfferType.SURPRISE_BAG, title });

      if (kg === null) {
        expect(read.weightSource).toBe('category_estimate');
      } else {
        expect(read.weightSource).toBe('title');
        expect(read.kgPerUnit).toBeCloseTo(kg, 6);
      }
    });
  });

  describe('the first category', () => {
    // Method 2: carbon by group, else the methodology's 2.5; one water factor, 190 L.
    it.each<[string, number, number, number]>([
      ['Meat', 0.5, 27.0, 190],
      ['Fresh salmon', 0.3, 2.5, 190], // weight table knows salmon, footprint table does not
      ['Seafood', 0.3, 13.6, 190],
      ['Yogurt', 0.4, 2.5, 190],
      ['Cheese', 0.4, 9.8, 190],
      ['Eggs', 0.05, 2.5, 190],
      ['Bakery', 0.8, 2.5, 190],
      ['Cereal', 0.5, 2.5, 190],
      ['Pasta', 0.5, 2.5, 190],
      ['Greens', 0.3, 2.5, 190],
      ['Salad', 0.3, 2.0, 190],
      ['Fruit', 0.2, 1.1, 190],
      ['Prepared meals', 0.6, 2.5, 190],
      ['Pastry', 0.3, 2.5, 190],
      ['Juice', 0.5, 2.5, 190],
      ['Unknown', DEFAULT.avgWeight, DEFAULT.carbonFootprint, IMPACT_METHODOLOGY.waterLitresPerKg],
    ])('%s: %d kg estimate, %d kg CO2 and %d L per kg', (category, kg, carbon, water) => {
      expect(impact({ type: OfferType.SPECIFIC_ITEMS, categories: [category, 'meat'] })).toEqual(
        expect.objectContaining({
          category,
          kgPerUnit: kg,
          carbonPerKg: carbon,
          waterPerKg: water,
        }),
      );
    });

    it('carbon and water follow the category even when the weight is stated', () => {
      expect(impact({ estimatedWeight: '2 kg', categories: ['Meat'] })).toMatchObject({
        kgPerUnit: 2,
        carbonPerKg: FOOD_IMPACT_COEFFICIENTS.meat.carbonFootprint,
        waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
      });
    });
  });

  it('an offer with nothing usable: the default estimate, one item, default footprint', () => {
    expect(itemImpactOf({})).toEqual({
      methodVersion: IMPACT_METHOD_VERSION,
      kgPerUnit: DEFAULT.avgWeight,
      weightSource: 'category_estimate',
      offerType: '',
      category: '',
      multiplier: 1,
      carbonPerKg: DEFAULT.carbonFootprint,
      waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
      basis: 'order_time',
    });
  });

  it.each<[string, ImpactSource]>([
    ['numbers', { type: 7, title: 2, description: 3, estimatedWeight: 4, categories: [5] }],
    [
      'null',
      { type: null, title: null, description: null, estimatedWeight: null, categories: null },
    ],
    ['a categories string', { categories: 'meat' }],
  ])('malformed fields (%s) read as absent', (_case, fields) => {
    expect(itemImpactOf(fields)).toEqual(itemImpactOf({}));
  });

  it('an inherited key as the type is not a multiplier', () => {
    expect(itemImpactOf({ type: 'toString' }).multiplier).toBe(1);
  });

  it('records the basis it was given', () => {
    expect(itemImpactOf({}, 'current_offer').basis).toBe('current_offer');
  });
});
