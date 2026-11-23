import { BAG_IMPACT } from '../constants/sustainability.constants';

/** What rescued food means for the planet, rounded for display. */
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

/** Raw, unrounded totals of rescued food: kg of food, kg of CO2, litres of water. */
export interface ImpactTotals {
  foodKg: number;
  co2Kg: number;
  waterLitres: number;
}

/** A total that is not a finite positive number (NaN, negative, infinite) reads as none. */
const counted = (value: number): number => (Number.isFinite(value) && value > 0 ? value : 0);

/**
 * Every impact figure a dashboard shows, from the raw totals, with ONE
 * rounding rule - for admin platform analytics, the merchant sustainability
 * page and the public profile alike, whether the totals come from an average
 * bag (`bagImpact`) or from each order line's stored impact
 * (`orderLineImpactStages`).
 *
 * They each rounded on their own: admin kept two decimals of CO₂ (15.75 kg),
 * the merchant report one (15.8 kg), and the web formatted the two differently
 * again, so the same orders read as two figures. Each figure, car-km and
 * tree-years included, is derived from the unrounded totals. Person-days
 * divide the meals as shown, so a reader checking "8 meals is 2.7 days" gets
 * the card's own arithmetic.
 */
export function impactFromTotals(totals: ImpactTotals): BagImpact {
  const foodKg = counted(totals.foodKg);
  const co2Kg = counted(totals.co2Kg);
  const meals = Math.round(foodKg * BAG_IMPACT.mealsPerKg);

  return {
    foodKg: round(foodKg, 1),
    meals,
    co2Kg: round(co2Kg, 1),
    waterLitres: Math.round(counted(totals.waterLitres)),
    carKm: Math.round((co2Kg * 1000) / BAG_IMPACT.gramsCo2PerCarKm),
    treeYears: round(co2Kg / BAG_IMPACT.co2PerTreeYear, 2),
    personDaysOfMeals: round(meals / BAG_IMPACT.mealsPerPersonPerDay, 1),
  };
}

/**
 * The impact of `bags` average bags (`BAG_IMPACT`), for the surfaces that have
 * only a bag count. Rounded by `impactFromTotals`.
 */
export function bagImpact(bags: number): BagImpact {
  const foodKg = counted(bags) * BAG_IMPACT.avgKgPerBag;
  return impactFromTotals({
    foodKg,
    co2Kg: foodKg * BAG_IMPACT.carbonPerKg,
    waterLitres: foodKg * BAG_IMPACT.waterPerKg,
  });
}
