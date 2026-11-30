import {
  SUBSCRIPTION_CYCLE_DAYS,
  SUBSCRIPTION_CYCLES,
  SUBSCRIPTION_PRICES_HT_MILLIMES,
  SUBSCRIPTION_TIERS,
  SUBSCRIPTION_VAT_PERCENT,
  subscriptionPrice,
  withSubscriptionVat,
  type SubscriptionCycle,
  type SubscriptionTier,
} from '../subscription-pricing';

/**
 * Money logic: the backend charges `ttcMillimes`, the webhook checks the
 * captured amount against it, and the merchant dashboard shows these figures.
 *
 * Expected amounts are literals from the owner's grid (2026-11-05, yearly
 * confirmed 2026-11-17), never derived from the module's own constants, so an
 * edit to the table fails here instead of moving the expectation with it. The
 * per-day figures are the ones the owner wrote: 663 / 997 millimes a day
 * monthly, 652 / 981 yearly.
 */

const GRID: Array<[SubscriptionTier, SubscriptionCycle, number, number, number, number]> = [
  // tier, cycle, HT, VAT, TTC charged, per-day HT
  ['standard', 'monthly', 19_900, 3_781, 23_681, 663],
  ['standard', 'yearly', 238_000, 45_220, 283_220, 652],
  ['pro', 'monthly', 29_900, 5_681, 35_581, 997],
  ['pro', 'yearly', 358_000, 68_020, 426_020, 981],
];

describe('subscriptionPrice', () => {
  it.each(GRID)(
    '%s / %s: %d HT + %d VAT = %d charged, %d a day',
    (tier, cycle, ht, vat, ttc, perDay) => {
      expect(subscriptionPrice(tier, cycle)).toEqual({
        htMillimes: ht,
        vatMillimes: vat,
        ttcMillimes: ttc,
        perDayHtMillimes: perDay,
      });
    },
  );

  it('covers every tier and cycle, so a tier added later fails until it is priced here', () => {
    const priced = GRID.map(([tier, cycle]) => `${tier}/${cycle}`).sort();
    const all = SUBSCRIPTION_TIERS.flatMap(tier =>
      SUBSCRIPTION_CYCLES.map(cycle => `${tier}/${cycle}`),
    ).sort();
    expect(priced).toEqual(all);
  });

  it.each(
    SUBSCRIPTION_TIERS.flatMap(tier =>
      SUBSCRIPTION_CYCLES.map((cycle): [SubscriptionTier, SubscriptionCycle] => [tier, cycle]),
    ),
  )(
    '%s / %s: every amount is a whole number of millimes and HT + VAT is exactly what is charged',
    (tier, cycle) => {
      const price = subscriptionPrice(tier, cycle);
      for (const amount of Object.values(price)) {
        expect(Number.isSafeInteger(amount)).toBe(true);
        expect(amount).toBeGreaterThan(0);
      }
      expect(price.htMillimes + price.vatMillimes).toBe(price.ttcMillimes);
    },
  );
});

describe('withSubscriptionVat', () => {
  // Every grid price lands on a whole millime, so these amounts are the only
  // place a change of rounding (floor, ceil, none) shows.
  it.each([
    [50, 60, 'x.5 rounds up'],
    [3, 4, 'above half rounds up'],
    [1, 1, 'below half rounds down'],
    [0, 0, 'nothing stays nothing'],
    [10, 12, 'where 10 x 1.19 is 11.899999999999999 in floats'],
    [19_900, 23_681, 'a grid price, a whole millime'],
  ])('%d HT is %d with tax: %s', (ht, ttc) => {
    expect(withSubscriptionVat(ht)).toBe(ttc);
  });
});

describe('the price grid', () => {
  it('adds the Tunisian standard VAT rate, 19%', () => {
    expect(SUBSCRIPTION_VAT_PERCENT).toBe(19);
  });

  it('a month is 30 days and a year 365, the lengths the expiry grants', () => {
    expect(SUBSCRIPTION_CYCLE_DAYS).toEqual({ monthly: 30, yearly: 365 });
  });

  it('Pro costs more than Standard in every cycle', () => {
    for (const cycle of SUBSCRIPTION_CYCLES) {
      expect(SUBSCRIPTION_PRICES_HT_MILLIMES.pro[cycle]).toBeGreaterThan(
        SUBSCRIPTION_PRICES_HT_MILLIMES.standard[cycle],
      );
    }
  });

  it('a year costs less than twelve months, never more', () => {
    for (const tier of SUBSCRIPTION_TIERS) {
      const { monthly, yearly } = SUBSCRIPTION_PRICES_HT_MILLIMES[tier];
      expect(yearly).toBeLessThanOrEqual(12 * monthly);
    }
  });

  it('cannot be edited at runtime by a caller', () => {
    expect(Object.isFrozen(SUBSCRIPTION_PRICES_HT_MILLIMES)).toBe(true);
    expect(Object.isFrozen(SUBSCRIPTION_PRICES_HT_MILLIMES.pro)).toBe(true);
    expect(Object.isFrozen(SUBSCRIPTION_CYCLE_DAYS)).toBe(true);
    expect(Object.isFrozen(SUBSCRIPTION_TIERS)).toBe(true);
    expect(Object.isFrozen(SUBSCRIPTION_CYCLES)).toBe(true);
  });
});
