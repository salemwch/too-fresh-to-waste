import {
  DYNAMIC_PRICING,
  dynamicPriceLevels,
  dynamicPricingStep,
  isBelowDayStart,
  millimesOf,
  roundUpToPriceStep,
  type DynamicPriceLevel,
  type DynamicPricingStepInput,
} from '../dynamic-pricing';
import { discountPercentOf, isOfferDiscountAllowed } from '../offer-discount';

/** The levels of a setup the rule accepts; fails the test otherwise. */
function levelsOf(original: number, start: number, deepest: number): DynamicPriceLevel[] {
  const result = dynamicPriceLevels(original, start, deepest);
  if (!result.ok) {
    throw new Error(`refused: ${result.reason}`);
  }
  return result.levels;
}

const pricesOf = (levels: readonly DynamicPriceLevel[]): number[] => levels.map(l => l.price);

describe('the dynamic pricing constants', () => {
  it('five levels, 70 % deepest by default, 40-90 % for the merchant, 50-millime steps', () => {
    expect(DYNAMIC_PRICING).toEqual({
      levels: 5,
      defaultDeepestDiscount: 70,
      minDeepestDiscount: 40,
      maxDeepestDiscount: 90,
      stepMillimes: 50,
    });
  });
});

describe('roundUpToPriceStep', () => {
  it.each([
    // Owner's examples (2026-12-06).
    [4210, 4250],
    [4240, 4250],
    [4260, 4300],
    // Already on a step: unchanged. One millime over: the next step.
    [4250, 4250],
    [4300, 4300],
    [4251, 4300],
    [1, 50],
    [0, 0],
  ])('%d millimes -> %d', (millimes, rounded) => {
    expect(roundUpToPriceStep(millimes)).toBe(rounded);
  });
});

describe('dynamicPriceLevels', () => {
  it('spreads the levels evenly from the start to the deepest discount', () => {
    // 12.000 at 50 % (6.000) down to 70 % (3.600): exact 6.000, 5.400, 4.800, 4.200, 3.600.
    expect(pricesOf(levelsOf(12, 6, 70))).toEqual([6, 5.4, 4.8, 4.2, 3.6]);
  });

  it('rounds each lower level up to the next 50 millimes, never to the nearest 100', () => {
    // 10.000 from 57.9 % (4.210) to 70 % (3.000): exact 3.9075, 3.605, 3.3025, 3.000.
    expect(pricesOf(levelsOf(10, 4.21, 70))).toEqual([4.21, 3.95, 3.65, 3.35, 3]);
  });

  it('keeps level 0 at the merchant price exactly, unrounded', () => {
    const [start] = levelsOf(10, 4.21, 70);
    expect(start).toEqual({
      price: 4.21,
      priceMillimes: 4210,
      discountPercent: 58,
      rounding: 'start',
    });
  });

  it('gives each level its discount from the final rounded price', () => {
    const levels = levelsOf(10, 4.21, 70);
    levels.forEach(level => {
      expect(level.discountPercent).toBe(discountPercentOf(10, level.price));
      expect(level.priceMillimes).toBe(millimesOf(level.price));
    });
  });

  it.each([
    [12, 6, 70],
    [10, 4.25, 70],
    [7.5, 4.5, 90],
    [33.333, 19.999, 85],
    [3.2, 1.9, 90],
    [100, 60, 41],
    [0.5, 0.3, 90],
    [1, 0.6, 90],
    [2.75, 1.65, 88],
    [10.64, 6.384, 41],
  ])(
    '%d from %d to %d %%: lower levels are 50-millime prices within the bounds, never rising',
    (original, start, deepest) => {
      const levels = levelsOf(original, start, deepest);
      const originalMillimes = millimesOf(original);
      expect(levels).toHaveLength(5);
      expect(levels[0]?.price).toBe(start);
      levels.forEach((level, i) => {
        expect(level.priceMillimes).toBeGreaterThan(0);
        // Three decimals in TND, from whole millimes.
        expect(level.price).toBe(level.priceMillimes / 1000);
        // Never deeper than the merchant's deepest discount, judged exactly.
        expect(level.priceMillimes * 100).toBeGreaterThanOrEqual(
          originalMillimes * (100 - deepest),
        );
        // The platform's 40-90 % rule still holds on the stored, rounded percent.
        expect(isOfferDiscountAllowed(discountPercentOf(original, level.price))).toBe(true);
        if (i > 0) {
          const before = levels[i - 1];
          expect(level.priceMillimes).toBeLessThanOrEqual(before.priceMillimes);
          if (level.rounding === 'up') {
            expect(level.priceMillimes % 50).toBe(0);
          } else {
            expect(level.rounding).toBe('held');
            expect(level.priceMillimes).toBe(before.priceMillimes);
          }
        }
      });
    },
  );

  it('holds a level at the one before when rounding up would raise it', () => {
    // 10.000 from 40 % (6.000) to 41 % (5.900): exact level 1 is 5.975, which rounds up to 6.000.
    const levels = levelsOf(10, 6, 41);
    expect(levels[1]).toEqual({
      price: 6,
      priceMillimes: 6000,
      discountPercent: 40,
      rounding: 'up',
    });
    // Level 1 lands on the start, exactly: rounded up, equal, not above.
    // Start 5.990 instead: level 1 exact 5.9675 -> 6.000 is above 5.990, so held.
    const held = levelsOf(10, 5.99, 41);
    expect(held[1]).toEqual({
      price: 5.99,
      priceMillimes: 5990,
      discountPercent: 40,
      rounding: 'held',
    });
    expect(held[4]?.rounding).toBe('up');
    expect(held[4]?.price).toBe(5.9);
  });

  it('never rounds down: the deepest level stays at or above the deepest price', () => {
    // 10.640 to 90 %: exact 1.064 rounds up to 1.100, never down to 1.050 (90.13 %).
    const levels = levelsOf(10.64, 6.384, 90);
    expect(levels[4]?.price).toBe(1.1);
  });

  describe('refuses a setup the rule cannot honour, never clamping it', () => {
    it.each([
      [10, 4, 60, 'deepest_not_deeper'],
      [10, 4, 50, 'deepest_not_deeper'],
      [10, 6, 39, 'deepest_out_of_range'],
      [10, 6, 91, 'deepest_out_of_range'],
      [10, 6, 70.5, 'deepest_out_of_range'],
      [10, 6.1, 70, 'start_out_of_range'],
      [10, 0.9, 95, 'deepest_out_of_range'],
      [10, 0.5, 90, 'start_out_of_range'],
      [0, 0, 70, 'invalid_price'],
      [10, 12, 70, 'invalid_price'],
      [Number.NaN, 4, 70, 'invalid_price'],
      [10, -1, 70, 'invalid_price'],
    ])('%d from %d to %d %%: %s', (original, start, deepest, reason) => {
      expect(dynamicPriceLevels(original, start, deepest)).toEqual({ ok: false, reason });
    });
  });
});

describe('dynamicPricingStep', () => {
  const from = new Date('2026-12-06T10:00:00Z');
  const until = new Date('2026-12-06T15:00:00Z'); // five hours: a fifth is one hour
  const at = (minutes: number): Date => new Date(from.getTime() + minutes * 60_000);
  const input = (over: Partial<DynamicPricingStepInput>): DynamicPricingStepInput => ({
    level: 0,
    checkpoint: 0,
    from,
    until,
    now: at(60),
    total: 10,
    booked: 0,
    ...over,
  });

  it('judges nothing before the first fifth of the window', () => {
    expect(dynamicPricingStep(input({ now: at(59) }))).toBeNull();
  });

  it('steps one level at a fifth when bookings are behind pace', () => {
    expect(dynamicPricingStep(input({ booked: 1 }))).toEqual({ checkpoint: 1, level: 1 });
  });

  it('keeps the level of a bag on pace, and marks the fifth judged', () => {
    // 10 x 1/5 = 2 booked is on pace, exactly at the boundary.
    expect(dynamicPricingStep(input({ booked: 2 }))).toEqual({ checkpoint: 1, level: 0 });
  });

  it('never judges a fifth twice: the second sweep in the same fifth does nothing', () => {
    expect(dynamicPricingStep(input({ checkpoint: 1, level: 1, now: at(119) }))).toBeNull();
  });

  it('steps at most one level when the sweep missed fifths', () => {
    expect(dynamicPricingStep(input({ now: at(200) }))).toEqual({ checkpoint: 3, level: 1 });
  });

  it('judges pace by the share of the window reached', () => {
    // At 3/5, 6 of 10 is on pace, 5 is behind.
    expect(dynamicPricingStep(input({ checkpoint: 2, level: 1, now: at(180), booked: 6 }))).toEqual(
      {
        checkpoint: 3,
        level: 1,
      },
    );
    expect(dynamicPricingStep(input({ checkpoint: 2, level: 1, now: at(180), booked: 5 }))).toEqual(
      {
        checkpoint: 3,
        level: 2,
      },
    );
  });

  it('never goes past the deepest level', () => {
    expect(dynamicPricingStep(input({ checkpoint: 3, level: 4, now: at(240) }))).toEqual({
      checkpoint: 4,
      level: 4,
    });
  });

  it('has four fifths to judge: none at or after the end of the window', () => {
    expect(dynamicPricingStep(input({ checkpoint: 4, level: 3, now: at(299) }))).toBeNull();
    expect(dynamicPricingStep(input({ now: until }))).toBeNull();
    expect(dynamicPricingStep(input({ now: at(400) }))).toBeNull();
  });

  it('judges nothing for a window that does not run forward', () => {
    expect(dynamicPricingStep(input({ until: from }))).toBeNull();
    expect(dynamicPricingStep(input({ until: new Date(Number.NaN) }))).toBeNull();
  });

  it('does not step a sold-out bag', () => {
    expect(dynamicPricingStep(input({ booked: 10, now: at(240) }))).toEqual({
      checkpoint: 4,
      level: 0,
    });
  });

  it('a bag added later raises the pace it is judged by, not its price', () => {
    // 2 of 10 is on pace at 1/5; after 5 more bags, 2 of 15 is behind.
    expect(dynamicPricingStep(input({ booked: 2, total: 10 }))?.level).toBe(0);
    expect(dynamicPricingStep(input({ booked: 2, total: 15 }))?.level).toBe(1);
  });
});

describe('millimesOf', () => {
  it.each([
    [4.21, 4210],
    [0.05, 50],
    [0, 0],
    // Float noise from arithmetic on TND values is one price.
    [4.2500000001, 4250],
    [0.1 + 0.2, 300],
  ])('%s TND is %s millimes', (tnd, millimes) => {
    expect(millimesOf(tnd)).toBe(millimes);
  });
});

describe('isBelowDayStart (card label and notice check alike)', () => {
  it.each([
    ['one step below', 5.6, 6.3, true],
    ['one millime below', 6.299, 6.3, true],
    ['at the start', 6.3, 6.3, false],
    // A raw float comparison would call this reduced.
    ['float noise under the start', 6.2999999999, 6.3, false],
    ['above the start', 7, 6.3, false],
    ['no start (fixed price)', 5, undefined, false],
    ['a null start', 5, null, false],
  ])('%s', (_case, price, start, expected) => {
    expect(isBelowDayStart(price, start)).toBe(expected);
  });
});
