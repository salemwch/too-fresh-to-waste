/**
 * Sustainability calculation constants. The methodology's factors (CO2 of food
 * of no known category, water, bag weight, meals, tree and car equivalents)
 * come from `IMPACT_METHODOLOGY` in `@foodwaste/shared`, each with its source;
 * the website reads the same object.
 */
import {
  IMPACT_MEALS_PER_KG,
  IMPACT_METHODOLOGY,
  toAsciiDigits,
  toAsciiNumber,
} from '@foodwaste/shared';

// kg CO2e per kg by food category, and one item's weight. Water is one factor
// for every food (`IMPACT_METHODOLOGY.waterLitresPerKg`).
export const FOOD_IMPACT_COEFFICIENTS = {
  // Meat & Protein
  meat: {
    carbonFootprint: 27.0, // kg CO2 per kg
    avgWeight: 0.5, // average weight per item in kg
  },
  fish: {
    carbonFootprint: 13.6,
    avgWeight: 0.3,
  },
  dairy: {
    carbonFootprint: 9.8,
    avgWeight: 0.4,
  },
  eggs: {
    carbonFootprint: 4.2,
    avgWeight: 0.05, // per egg
  },

  // Grains & Cereals
  bread: {
    carbonFootprint: 1.4,
    avgWeight: 0.8, // per loaf
  },
  rice: {
    carbonFootprint: 4.0,
    avgWeight: 0.5,
  },
  pasta: {
    carbonFootprint: 1.1,
    avgWeight: 0.5,
  },

  // Fruits & Vegetables
  vegetables: {
    carbonFootprint: 2.0,
    avgWeight: 0.3,
  },
  fruits: {
    carbonFootprint: 1.1,
    avgWeight: 0.2,
  },

  // Prepared Foods
  prepared_meals: {
    carbonFootprint: 5.5, // Mixed category average
    avgWeight: 0.6,
  },
  desserts: {
    carbonFootprint: 3.2,
    avgWeight: 0.3,
  },
  beverages: {
    carbonFootprint: 0.7,
    avgWeight: 0.5, // per bottle/can
  },

  // Default fallback for unknown categories
  // Food of no known category: the methodology's factor (FAO 2013). 0.4 kg x the
  // surprise-bag multiplier 2.5 is its 1 kg bag.
  default: {
    carbonFootprint: IMPACT_METHODOLOGY.co2KgPerKg,
    avgWeight: 0.4,
  },
} as const;

// Offer type multipliers for portion estimation: they scale a category's one-item
// estimate up to a bag. Never applied to a weight the merchant stated (weight
// field, description or title), which is already the weight of one unit.
export const OFFER_TYPE_MULTIPLIERS = {
  surprise_bag: 2.5, // Surprise bags typically contain multiple items
  specific_items: 1.0, // Single item basis
  meal_deal: 1.8, // Meal deals contain multiple components
} as const;

// Additional sustainability factors
export const SUSTAINABILITY_FACTORS = {
  // Packaging waste reduction factor (kg plastic saved per food kg)
  packagingReduction: 0.15,

  // Transportation emissions saved (kg CO2 per km not traveled)
  transportationSaved: 0.21,

  // Average distance food travels before waste (km)
  avgFoodMiles: 2400,

  // Energy savings from avoiding food production (kWh per kg)
  energySavings: 4.2,
} as const;

// Reading a weight the merchant wrote in an offer's text
export const WEIGHT_ESTIMATION_RULES = {
  // Parse weight from description or estimated weight field
  parseWeightFromText: (text: string): number | null => {
    if (!text) {
      return null;
    }

    const match = WEIGHT_IN_TEXT.exec(text);
    if (!match) {
      return null;
    }
    const count = match[1] === undefined ? 1 : Number(toAsciiDigits(match[1]));
    const value = Number(toAsciiNumber(match[2] ?? ''));
    const unit = (match[3] ?? '').toLowerCase();
    const kg = GRAM_UNIT_INITIALS.includes(unit.charAt(0)) ? value / 1000 : value;
    return count * kg;
  },
} as const;

/**
 * Bag-level impact constants — the SINGLE SOURCE OF TRUTH for rescued-food
 * impact, shared by the merchant sustainability endpoints and the admin
 * platform analytics.
 *
 * ⚠️ Both surfaces MUST derive from these. Admin analytics previously carried
 * its own inline numbers (0.35 kg/item, 2.3 kg CO₂/kg, 0.3 kg/meal), which
 * under-reported platform CO₂ by ~6.5× versus the merchant dashboards for the
 * same orders. Never reintroduce local copies.
 *
 * Methodology: `IMPACT_METHODOLOGY` (`@foodwaste/shared`), sources there.
 */
export const BAG_IMPACT = {
  /** A bag of no stated weight (Too Good To Go's conservative figure). */
  avgKgPerBag: IMPACT_METHODOLOGY.kgPerBag,
  /** kg CO2e per kg of food of no known category (FAO 2013). */
  carbonPerKg: FOOD_IMPACT_COEFFICIENTS.default.carbonFootprint,
  /** Litres of blue water per kg of food (FAO 2013). */
  waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
  /** WRAP: 420 g per meal. */
  mealsPerKg: IMPACT_MEALS_PER_KG,
  /** Market estimate for Tunisia (TND per kg of rescued food) */
  tndValuePerKg: 5.0,
  /** kg CO2 a mature tree absorbs in a year (European Commission). */
  co2PerTreeYear: IMPACT_METHODOLOGY.co2KgPerTreeYear,
  /** g CO2 per km of a new EU car (EEA 2023). */
  gramsCo2PerCarKm: IMPACT_METHODOLOGY.co2GramsPerCarKm,
  /** Assumed meals consumed per person per day */
  mealsPerPersonPerDay: 3,
} as const;

/**
 * The rules `itemImpactOf` applies (analytics/utils/item-impact.util.ts),
 * stored on every order line's `items.impact`. Raise it with any change to
 * those rules or to the coefficients above: lines already stored keep the
 * figures they were written with unless a migration deliberately restates them.
 *
 * 1: the unsourced "ADEME" factors (3.5 kg CO2e/kg for unknown food, total
 *    water footprints by category, 1,500 L/kg otherwise).
 * 2 (2026-11-23): `IMPACT_METHODOLOGY` - 2.5 kg CO2e/kg for unknown food,
 *    190 L of blue water per kg for every food. Weights unchanged, so version
 *    1 lines are restated from what they store (`order-line-impact-v2`).
 */
export const IMPACT_METHOD_VERSION = 2;

// Cache TTL for sustainability calculations (5 minutes)
export const SUSTAINABILITY_CACHE_TTL = 5 * 60 * 1000;

/**
 * A weight written in an offer's text, read by
 * `WEIGHT_ESTIMATION_RULES.parseWeightFromText` when an order line's impact is
 * captured (`itemImpactOf`). No `g` flag, so `exec` keeps no state.
 *
 * Captures: 1 an optional pack count ("6 x" in "6 x 80 g"), 2 the figure, `.`
 * `,` or `٫` as the decimal mark ("1,5"), 3 the unit. Digits may be ASCII or
 * Arabic-Indic ("٢ كغ"); read them through `toAsciiDigits` /
 * `toAsciiNumber`. Units in French, English and Arabic (كغ, كلغ, كيلو,
 * كيلوغرام; غ, غرام, جرام); a unit starting with one of
 * `GRAM_UNIT_INITIALS` is grams. The unit must end the word (no letter or
 * digit after it), so "12 galettes", "3 gâteaux" or "2 غداء" are counts, not
 * grams. Case-insensitive.
 */
export const WEIGHT_IN_TEXT =
  /(?:([0-9٠-٩۰-۹]{1,3})\s*[x×*]\s*)?([0-9٠-٩۰-۹]+(?:[.,٫][0-9٠-٩۰-۹]+)?)\s*(kilogrammes?|kilograms?|kilos?|kgs?|grammes?|grams?|gr|g|كيلوغرامات|كيلوغرام|كيلوجرامات|كيلوجرام|كيلو|كلغ|كغ|غرامات|غرام|جرامات|جرام|غ)(?![\p{L}\p{N}])/iu;

/** First letter of a gram unit in `WEIGHT_IN_TEXT`; every other unit is kg. */
export const GRAM_UNIT_INITIALS: readonly string[] = ['g', 'غ', 'ج'];

// Minimum thresholds for meaningful calculations
export const CALCULATION_THRESHOLDS = {
  minOrdersForCalculation: 1,
  minQuantityForCalculation: 1,
  maxReasonableWeightPerItem: 50, // kg - sanity check
  minReasonableWeightPerItem: 0.01, // kg - sanity check
} as const;
