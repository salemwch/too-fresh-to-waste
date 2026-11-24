/**
 * The one impact methodology (owner, 2026-11-23): the CO2, water and meal
 * factors the backend, the website and the app use, so no surface states a
 * factor of its own. Each factor names its source; a change here is a
 * methodology change: raise the backend's `IMPACT_METHOD_VERSION` and restate
 * stored order lines (the backend's `order-line-impact` release step restates
 * every line below the current version).
 *
 * Method 3 (owner, 2026-11-24): one CO2 factor and one water factor for every
 * food, whatever its category. Method 2 still gave five groups (meat, fish,
 * dairy, vegetables, fruit) carbon factors of their own; they had no source,
 * matched only categories naming those words, and a bag's contents are
 * unknown anyway, so the sourced FAO average now applies to every line.
 *
 * Every figure is an estimate and is labelled as one wherever it is shown.
 * Spec: `.claude/work/merchant-impact-social-proof.md` (Decisions, 2026-11-23).
 */
export const IMPACT_METHODOLOGY = Object.freeze({
  /**
   * kg CO2e per kg of food wasted, the one factor for every food. FAO 2013,
   * Food Wastage Footprint: 3.3 Gt CO2e for 1.3 Gt of food lost or wasted,
   * land-use change excluded. https://www.fao.org/4/i3347e/i3347e.pdf
   */
  co2KgPerKg: 2.5,
  /**
   * Litres of blue water (surface and ground water) per kg of food wasted.
   * FAO 2013: 250 km3 for 1.3 Gt. The same factor for every item.
   * https://www.fao.org/4/i3347e/i3347e.pdf
   */
  waterLitresPerKg: 190,
  /**
   * kg per bag when the merchant stated no weight. Too Good To Go weighed 150
   * bags at 1.5 kg on average and publishes 1 kg as the conservative figure.
   * https://www.toogoodtogo.com/en-gb/about-us/our-impact-calculation
   */
  kgPerBag: 1,
  /**
   * Grams of food per meal. WRAP meal-equivalent guidance (420 g).
   * https://wrap.ngo/resources/guide/reporting-amounts-food-surplus-redistributed-weight-and-meal-equivalents-wrap
   */
  gramsPerMeal: 420,
  /**
   * kg CO2 a mature tree absorbs in a year, the European Commission's figure
   * ("over 22 kg"). An illustration, never a claim of offset.
   * https://environment.ec.europa.eu/3-billion-trees_en
   */
  co2KgPerTreeYear: 22,
  /**
   * g CO2 per km of a new car registered in the EU in 2023 (EEA, 106.4).
   * An illustration. https://www.eea.europa.eu/en/analysis/indicators/co2-performance-of-new-passenger
   */
  co2GramsPerCarKm: 106.4,
} as const);

/**
 * The documents `IMPACT_METHODOLOGY` cites, for a page that links its sources
 * (the public store page) rather than restating them.
 */
export const IMPACT_METHODOLOGY_SOURCES = Object.freeze({
  /** CO2 and blue water per kg (`co2KgPerKg`, `waterLitresPerKg`). */
  fao2013: 'https://www.fao.org/4/i3347e/i3347e.pdf',
  /** Grams per meal (`gramsPerMeal`). */
  wrapMeals:
    'https://wrap.ngo/resources/guide/reporting-amounts-food-surplus-redistributed-weight-and-meal-equivalents-wrap',
  /** CO2 a tree absorbs a year (`co2KgPerTreeYear`). */
  europeanCommissionTrees: 'https://environment.ec.europa.eu/3-billion-trees_en',
} as const);

/** Meals in a kg of food: 1000 / `gramsPerMeal` (about 2.38). */
export const IMPACT_MEALS_PER_KG = 1000 / IMPACT_METHODOLOGY.gramsPerMeal;

/** Estimated impact of a quantity of rescued food, unrounded. */
export interface FoodImpactEstimate {
  co2Kg: number;
  waterLitres: number;
  meals: number;
}

/** CO2, blue water and meals of `kg` of food (one factor each for every food). */
export function impactOfFoodKg(kg: number): FoodImpactEstimate {
  return {
    co2Kg: kg * IMPACT_METHODOLOGY.co2KgPerKg,
    waterLitres: kg * IMPACT_METHODOLOGY.waterLitresPerKg,
    meals: kg * IMPACT_MEALS_PER_KG,
  };
}

/** One bag of no stated weight: 2.5 kg CO2e, 190 L, about 2.4 meals. */
export const IMPACT_PER_BAG: FoodImpactEstimate = Object.freeze(
  impactOfFoodKg(IMPACT_METHODOLOGY.kgPerBag),
);
