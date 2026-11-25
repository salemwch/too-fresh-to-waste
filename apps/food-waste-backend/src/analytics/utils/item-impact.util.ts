import { IMPACT_METHODOLOGY } from '@foodwaste/shared';

import {
  CALCULATION_THRESHOLDS,
  FOOD_UNIT_WEIGHT_KG,
  IMPACT_METHOD_VERSION,
  OFFER_TYPE_MULTIPLIERS,
  WEIGHT_ESTIMATION_RULES,
} from '../constants/sustainability.constants';

/** Where `kgPerUnit` came from. `legacy_estimate`: backfilled, not order-time data. */
export const IMPACT_WEIGHT_SOURCES = [
  'weight_field',
  'description',
  'title',
  'category_estimate',
  'legacy_estimate',
] as const;
export type ImpactWeightSource = (typeof IMPACT_WEIGHT_SOURCES)[number];

/**
 * What the inputs were read from: the offer as it was when the order was
 * placed, or the offer as it was when the backfill ran (orders placed before
 * the impact was captured).
 */
export const IMPACT_BASES = ['order_time', 'current_offer'] as const;
export type ImpactBasis = (typeof IMPACT_BASES)[number];

/**
 * The environmental impact inputs of one order line, fixed when the order is
 * placed (`items.impact`). The sustainability figures multiply these and never
 * re-read the offer, so a later edit of the offer does not restate a past
 * order, and a later formula change does not either unless a migration says so
 * (`methodVersion`).
 */
export interface ItemImpact {
  methodVersion: number;
  /** Weight of one unit (one bag), before the multiplier. */
  kgPerUnit: number;
  weightSource: ImpactWeightSource;
  /** The offer's type, as read ('' when it had none). */
  offerType: string;
  /** The offer's first category, as read ('' when it had none). */
  category: string;
  /** 1 for a stated weight; the type multiplier for a category estimate. */
  multiplier: number;
  /** kg CO2 per kg of food. */
  carbonPerKg: number;
  /** Litres of water per kg of food. */
  waterPerKg: number;
  basis: ImpactBasis;
}

/** The offer fields the calculation reads; anything else is ignored. */
export interface ImpactSource {
  type?: unknown;
  title?: unknown;
  description?: unknown;
  estimatedWeight?: unknown;
  categories?: unknown;
}

/**
 * One unit's weight by the first category; the first pattern that matches wins.
 * The rules the aggregation applied before `methodVersion` 1, kept as they
 * were. The one reading that differs is the text parse: JavaScript's `\s`
 * takes a non-breaking space ("2 kg"), MongoDB's did not, so such a weight now
 * counts as stated.
 */
const CATEGORY_WEIGHT: readonly (readonly [RegExp, number])[] = [
  [/meat|beef|pork|chicken|lamb/i, FOOD_UNIT_WEIGHT_KG.meat],
  [/fish|seafood|salmon|tuna/i, FOOD_UNIT_WEIGHT_KG.fish],
  [/dairy|milk|cheese|yogurt/i, FOOD_UNIT_WEIGHT_KG.dairy],
  [/egg/i, FOOD_UNIT_WEIGHT_KG.eggs],
  [/bread|bakery/i, FOOD_UNIT_WEIGHT_KG.bread],
  [/rice|grain|cereal/i, FOOD_UNIT_WEIGHT_KG.rice],
  [/pasta/i, FOOD_UNIT_WEIGHT_KG.pasta],
  [/vegetable|salad|greens/i, FOOD_UNIT_WEIGHT_KG.vegetables],
  [/fruit|apple|banana|orange/i, FOOD_UNIT_WEIGHT_KG.fruits],
  [/prepared|meal|dinner|lunch/i, FOOD_UNIT_WEIGHT_KG.prepared_meals],
  [/dessert|cake|pastry|sweet/i, FOOD_UNIT_WEIGHT_KG.desserts],
  [/beverage|drink|coffee|tea|juice/i, FOOD_UNIT_WEIGHT_KG.beverages],
];

/** The multiplier a category estimate takes by offer type; any other type counts as specific items. */
const ESTIMATE_MULTIPLIER: ReadonlyMap<string, number> = new Map(
  Object.entries(OFFER_TYPE_MULTIPLIERS),
);

const text = (value: unknown): string => (typeof value === 'string' ? value : '');

function firstCategoryOf(categories: unknown): string {
  return Array.isArray(categories) ? text((categories as unknown[])[0]) : '';
}

/**
 * kg CO2e and litres of water per kg of food: one factor each for every food,
 * whatever its category (`IMPACT_METHODOLOGY`, FAO 2013; method 3). Written on
 * every new order line and by the `order-line-impact` release step when it
 * restates a line of an older method.
 */
export const FOOD_FOOTPRINT_PER_KG: Readonly<{ carbonPerKg: number; waterPerKg: number }> =
  Object.freeze({
    carbonPerKg: IMPACT_METHODOLOGY.co2KgPerKg,
    waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
  });

function lookup<T>(table: readonly (readonly [RegExp, T])[], category: string, fallback: T): T {
  return table.find(([pattern]) => pattern.test(category))?.[1] ?? fallback;
}

/**
 * The first weight the merchant wrote (weight field, then description, then
 * title) and where, or null when none is written. Only the first figure found
 * counts: one outside the sanity range is not skipped for the next.
 */
function statedWeightOf(
  source: ImpactSource,
): { kg: number; from: 'weight_field' | 'description' | 'title' } | null {
  const fields = [
    ['weight_field', source.estimatedWeight],
    ['description', source.description],
    ['title', source.title],
  ] as const;
  for (const [from, value] of fields) {
    const kg = WEIGHT_ESTIMATION_RULES.parseWeightFromText(text(value));
    if (kg !== null) {
      return { kg, from };
    }
  }
  return null;
}

/**
 * The impact inputs of one unit of `offer`, the single calculation used when
 * an order is placed and by the backfill.
 *
 * A weight the merchant wrote is kept when inside the sanity range
 * (`CALCULATION_THRESHOLDS`) and takes no multiplier: it is already the weight
 * of one unit. Otherwise the first category's one-item estimate, scaled to a
 * bag by the type multiplier. CO2 and water: one factor each for every food
 * (`FOOD_FOOTPRINT_PER_KG`).
 */
export function itemImpactOf(offer: ImpactSource, basis: ImpactBasis = 'order_time'): ItemImpact {
  const category = firstCategoryOf(offer.categories);
  const offerType = text(offer.type);
  const stated = statedWeightOf(offer);
  const inRange =
    stated !== null &&
    stated.kg >= CALCULATION_THRESHOLDS.minReasonableWeightPerItem &&
    stated.kg <= CALCULATION_THRESHOLDS.maxReasonableWeightPerItem;
  return {
    methodVersion: IMPACT_METHOD_VERSION,
    kgPerUnit: inRange ? stated.kg : lookup(CATEGORY_WEIGHT, category, FOOD_UNIT_WEIGHT_KG.default),
    weightSource: inRange ? stated.from : 'category_estimate',
    offerType,
    category,
    multiplier: inRange
      ? 1
      : (ESTIMATE_MULTIPLIER.get(offerType) ?? OFFER_TYPE_MULTIPLIERS.specific_items),
    ...FOOD_FOOTPRINT_PER_KG,
    basis,
  };
}
