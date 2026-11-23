import { BAG_IMPACT } from '../../constants/sustainability.constants';
import { bagImpact, impactFromTotals } from '../bag-impact.util';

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
    // Production, 2026-11-07, last 7 days: 3 bags read 15.75 kg CO₂ on
    // Analytics and 15.8 on the dashboard. One rounding now: 15.8 everywhere.
    [
      3,
      {
        foodKg: 4.5,
        meals: 8,
        co2Kg: 15.8,
        waterLitres: 6750,
        carKm: 131,
        treeYears: 0.75,
        personDaysOfMeals: 2.7,
      },
    ],
    [
      1,
      {
        foodKg: 1.5,
        meals: 3,
        co2Kg: 5.3,
        waterLitres: 2250,
        carKm: 44,
        treeYears: 0.25,
        personDaysOfMeals: 1,
      },
    ],
    [
      1000,
      {
        foodKg: 1500,
        meals: 2505,
        co2Kg: 5250,
        waterLitres: 2_250_000,
        carKm: 43_750,
        treeYears: 250,
        personDaysOfMeals: 835,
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

  it('derives every figure from the shared ADEME factors, not local copies', () => {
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
      meals: 4,
      co2Kg: 24.4,
      waterLitres: 2440,
      carKm: 203,
      treeYears: 1.16,
      personDaysOfMeals: 1.3,
    });
  });

  it('derives car-km and tree-years from the CO2 total, not from the food weight', () => {
    // Meat: little food, much CO2.
    expect(impactFromTotals({ foodKg: 1, co2Kg: 27, waterLitres: 15415 })).toMatchObject({
      foodKg: 1,
      meals: 2,
      co2Kg: 27,
      carKm: 225,
      treeYears: 1.29,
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
