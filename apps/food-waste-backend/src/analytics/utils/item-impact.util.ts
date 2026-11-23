import { IMPACT_METHODOLOGY } from '@foodwaste/shared';

import {
  CALCULATION_THRESHOLDS,
  FOOD_IMPACT_COEFFICIENTS,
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

/** One unit's weight by the first category; the first pattern that matches wins. */
const CATEGORY_WEIGHT: readonly (readonly [RegExp, number])[] = [
  [/meat|beef|pork|chicken|lamb/i, FOOD_IMPACT_COEFFICIENTS.meat.avgWeight],
  [/fish|seafood|salmon|tuna/i, FOOD_IMPACT_COEFFICIENTS.fish.avgWeight],
  [/dairy|milk|cheese|yogurt/i, FOOD_IMPACT_COEFFICIENTS.dairy.avgWeight],
  [/egg/i, FOOD_IMPACT_COEFFICIENTS.eggs.avgWeight],
  [/bread|bakery/i, FOOD_IMPACT_COEFFICIENTS.bread.avgWeight],
  [/rice|grain|cereal/i, FOOD_IMPACT_COEFFICIENTS.rice.avgWeight],
  [/pasta/i, FOOD_IMPACT_COEFFICIENTS.pasta.avgWeight],
  [/vegetable|salad|greens/i, FOOD_IMPACT_COEFFICIENTS.vegetables.avgWeight],
  [/fruit|apple|banana|orange/i, FOOD_IMPACT_COEFFICIENTS.fruits.avgWeight],
  [/prepared|meal|dinner|lunch/i, FOOD_IMPACT_COEFFICIENTS.prepared_meals.avgWeight],
  [/dessert|cake|pastry|sweet/i, FOOD_IMPACT_COEFFICIENTS.desserts.avgWeight],
  [/beverage|drink|coffee|tea|juice/i, FOOD_IMPACT_COEFFICIENTS.beverages.avgWeight],
];

/**
 * Carbon per kg by the first category. Narrower than the weight table (five
 * groups, fewer words); both are the rules the aggregation applied before
 * `methodVersion` 1, kept as they were. The one reading that differs is
 * the text parse: JavaScript's `s` takes a non-breaking space ("2 kg"),
 * MongoDB's did not, so such a weight now counts as stated.
 */
const CATEGORY_FOOTPRINT: readonly (readonly [
  RegExp,
  (typeof FOOD_IMPACT_COEFFICIENTS)[keyof typeof FOOD_IMPACT_COEFFICIENTS],
])[] = [
  [/meat|beef|pork|chicken|lamb/i, FOOD_IMPACT_COEFFICIENTS.meat],
  [/fish|seafood/i, FOOD_IMPACT_COEFFICIENTS.fish],
  [/dairy|milk|cheese/i, FOOD_IMPACT_COEFFICIENTS.dairy],
  [/vegetable|salad/i, FOOD_IMPACT_COEFFICIENTS.vegetables],
  [/fruit/i, FOOD_IMPACT_COEFFICIENTS.fruits],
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
 * kg CO2e and litres of water per kg of food in `category` (an order line's
 * stored `impact.category`): its group's carbon factor, else the
 * methodology's; one water factor for every food. Also restates version 1
 * lines (`order-line-impact-v2` release step).
 */
export function footprintOf(category: string): { carbonPerKg: number; waterPerKg: number } {
  return {
    carbonPerKg: lookup(CATEGORY_FOOTPRINT, category, FOOD_IMPACT_COEFFICIENTS.default)
      .carbonFootprint,
    waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
  };
}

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
 * bag by the type multiplier. Carbon comes from the first category (`footprintOf`).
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
    kgPerUnit: inRange
      ? stated.kg
      : lookup(CATEGORY_WEIGHT, category, FOOD_IMPACT_COEFFICIENTS.default.avgWeight),
    weightSource: inRange ? stated.from : 'category_estimate',
    offerType,
    category,
    multiplier: inRange
      ? 1
      : (ESTIMATE_MULTIPLIER.get(offerType) ?? OFFER_TYPE_MULTIPLIERS.specific_items),
    ...footprintOf(category),
    basis,
  };
}
