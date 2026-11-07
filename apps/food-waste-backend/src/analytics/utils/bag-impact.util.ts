import { BAG_IMPACT } from '../constants/sustainability.constants';

/** What a number of rescued bags means for the planet, rounded for display. */
export interface BagImpact {
  /** Food rescued, kg, one decimal */
  foodKg: number;
  /** Meals, whole */
  meals: number;
  /** CO₂ avoided, kg, one decimal */
  co2Kg: number;
  /** Water footprint avoided, litres, whole */
  waterLitres: number;
  /** Kilometres an average car would emit the same CO₂ over, whole */
  carKm: number;
  /** Years one tree takes to absorb the same CO₂, two decimals */
  treeYears: number;
  /** Days of meals for one person, one decimal */
  personDaysOfMeals: number;
}

const round = (value: number, decimals: number): number => {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
};

/**
 * Every impact figure a dashboard shows, from the bag count, with ONE rounding
 * rule - for admin platform analytics and the merchant carbon report alike.
 *
 * They each rounded on their own: admin kept two decimals of CO₂ (15.75 kg),
 * the merchant report one (15.8 kg), and the web formatted the two differently
 * again, so the same orders read as two figures. Each figure, car-km and
 * tree-years included, is derived from the unrounded food weight. Person-days
 * divide the meals as shown, so a reader checking "8 meals is 2.7 days" gets
 * the card's own arithmetic.
 */
export function bagImpact(bags: number): BagImpact {
  // Math.max(0, NaN) is NaN: a count that is not a number reads as no bags.
  const counted = Number.isFinite(bags) && bags > 0 ? bags : 0;
  const foodKg = counted * BAG_IMPACT.avgKgPerBag;
  const co2Kg = foodKg * BAG_IMPACT.carbonPerKg;
  const meals = Math.round(foodKg * BAG_IMPACT.mealsPerKg);

  return {
    foodKg: round(foodKg, 1),
    meals,
    co2Kg: round(co2Kg, 1),
    waterLitres: Math.round(foodKg * BAG_IMPACT.waterPerKg),
    carKm: Math.round((co2Kg * 1000) / BAG_IMPACT.gramsCo2PerCarKm),
    treeYears: round(co2Kg / BAG_IMPACT.co2PerTreeYear, 2),
    personDaysOfMeals: round(meals / BAG_IMPACT.mealsPerPersonPerDay, 1),
  };
}
