import { IMPACT_METHODOLOGY } from '@foodwaste/shared';

import { BAG_IMPACT, FOOD_IMPACT_COEFFICIENTS } from '../../constants/sustainability.constants';
import { bagImpact, impactFromTotals } from '../bag-impact.util';

describe('BAG_IMPACT', () => {
  it('is the methodology the website shows, not a copy of it', () => {
    expect(BAG_IMPACT).toMatchObject({
      avgKgPerBag: IMPACT_METHODOLOGY.kgPerBag,
      carbonPerKg: IMPACT_METHODOLOGY.co2KgPerKg,
      waterPerKg: IMPACT_METHODOLOGY.waterLitresPerKg,
      mealsPerKg: 1000 / IMPACT_METHODOLOGY.gramsPerMeal,
      co2PerTreeYear: IMPACT_METHODOLOGY.co2KgPerTreeYear,
      gramsCo2PerCarKm: IMPACT_METHODOLOGY.co2GramsPerCarKm,
    });
  });

  it('makes a surprise bag of unknown food weigh the methodology bag', () => {
    // itemImpactOf: one item of no category x the surprise-bag multiplier.
    expect(FOOD_IMPACT_COEFFICIENTS.default.avgWeight * 2.5).toBe(IMPACT_METHODOLOGY.kgPerBag);
  });
});

describe('bagImpact', () => {
  const ZERO = {
    foodKg: 0,
    meals: 0,
    co2Kg: 0,
    waterLitres: 0,
    carKm: 0,
    treeYears: 0,
    personDaysOfMeals: 0,
  };

  it.each([
    // IMPACT_METHODOLOGY: 1 kg a bag, 2.5 kg CO2e and 190 L per kg, 420 g a
    // meal, 22 kg CO2 a tree-year, 106.4 g CO2 a car-km.
    [
      3,
      {
        foodKg: 3,
        meals: 7, // 7.14
        co2Kg: 7.5,
        waterLitres: 570,
        carKm: 70, // 70.49
        treeYears: 0.34, // 0.341
        personDaysOfMeals: 2.3,
      },
    ],
    [
      1,
      {
        foodKg: 1,
        meals: 2, // 2.38
        co2Kg: 2.5,
        waterLitres: 190,
        carKm: 23, // 23.496
        treeYears: 0.11,
        personDaysOfMeals: 0.7,
      },
    ],
    [
      1000,
      {
        foodKg: 1000,
        meals: 2381, // 2380.95
        co2Kg: 2500,
        waterLitres: 190_000,
        carKm: 23_496,
        treeYears: 113.64,
        personDaysOfMeals: 793.7,
      },
    ],
  ])('%i bags give the figures a dashboard shows', (bags, expected) => {
    expect(bagImpact(bags)).toEqual(expected);
  });

  it.each([
    ['no bags', 0],
    ['a negative count', -2],
    ['a count that is not a number', Number.NaN],
    ['an infinite count', Number.POSITIVE_INFINITY],
  ])('%s reads as no impact, never NaN or a negative figure', (_case, bags) => {
    expect(bagImpact(bags)).toEqual(ZERO);
  });

  it('derives every figure from the shared methodology factors, not local copies', () => {
    const bags = 40;
    const kg = bags * BAG_IMPACT.avgKgPerBag;
    const co2 = kg * BAG_IMPACT.carbonPerKg;

    expect(bagImpact(bags)).toEqual({
      foodKg: kg,
      meals: Math.round(kg * BAG_IMPACT.mealsPerKg),
      co2Kg: co2,
      waterLitres: kg * BAG_IMPACT.waterPerKg,
      carKm: Math.round((co2 * 1000) / BAG_IMPACT.gramsCo2PerCarKm),
      treeYears: Math.round((co2 / BAG_IMPACT.co2PerTreeYear) * 100) / 100,
      personDaysOfMeals:
        Math.round(
          (Math.round(kg * BAG_IMPACT.mealsPerKg) / BAG_IMPACT.mealsPerPersonPerDay) * 10,
        ) / 10,
    });
  });
});

describe('impactFromTotals', () => {
  it('rounds raw line totals the way a dashboard shows them', () => {
    // 2.44 kg of food, 24.36 kg CO2, 2440.4 L: one decimal, one decimal, whole.
    expect(impactFromTotals({ foodKg: 2.44, co2Kg: 24.36, waterLitres: 2440.4 })).toEqual({
      foodKg: 2.4,
      meals: 6, // 5.81
      co2Kg: 24.4,
      waterLitres: 2440,
      carKm: 229, // 228.95
      treeYears: 1.11,
      personDaysOfMeals: 2,
    });
  });

  it('derives car-km and tree-years from the CO2 total, not from the food weight', () => {
    // Meat: little food, much CO2.
    expect(impactFromTotals({ foodKg: 1, co2Kg: 27, waterLitres: 15415 })).toMatchObject({
      foodKg: 1,
      meals: 2,
      co2Kg: 27,
      carKm: 254, // 253.76
      treeYears: 1.23,
    });
  });

  it('is what bagImpact shows for the same totals', () => {
    const kg = 3 * BAG_IMPACT.avgKgPerBag;
    expect(
      impactFromTotals({
        foodKg: kg,
        co2Kg: kg * BAG_IMPACT.carbonPerKg,
        waterLitres: kg * BAG_IMPACT.waterPerKg,
      }),
    ).toEqual(bagImpact(3));
  });

  it.each([
    ['food', { foodKg: Number.NaN, co2Kg: 0, waterLitres: 0 }],
    ['CO2', { foodKg: 0, co2Kg: -4, waterLitres: 0 }],
    ['water', { foodKg: 0, co2Kg: 0, waterLitres: Number.POSITIVE_INFINITY }],
  ])('a %s total that is not a finite positive number reads as none', (_case, totals) => {
    expect(impactFromTotals(totals)).toEqual({
      foodKg: 0,
      meals: 0,
      co2Kg: 0,
      waterLitres: 0,
      carKm: 0,
      treeYears: 0,
      personDaysOfMeals: 0,
    });
  });
});
