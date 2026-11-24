import { IMPACT_METHODOLOGY } from '@foodwaste/shared';

import { BAG_IMPACT, FOOD_UNIT_WEIGHT_KG } from '../../constants/sustainability.constants';
import { impactFromTotals } from '../bag-impact.util';

describe('BAG_IMPACT', () => {
  it('is the methodology the website shows, not a copy of it', () => {
    expect(BAG_IMPACT).toMatchObject({
      mealsPerKg: 1000 / IMPACT_METHODOLOGY.gramsPerMeal,
      co2PerTreeYear: IMPACT_METHODOLOGY.co2KgPerTreeYear,
      gramsCo2PerCarKm: IMPACT_METHODOLOGY.co2GramsPerCarKm,
    });
  });

  it('makes a surprise bag of unknown food weigh the methodology bag', () => {
    // itemImpactOf: one item of no category x the surprise-bag multiplier.
    expect(FOOD_UNIT_WEIGHT_KG.default * 2.5).toBe(IMPACT_METHODOLOGY.kgPerBag);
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
