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
 *
 * What the merchant pays is a round 100 millimes (owner, 2026-12-06: "we never
 * work with 1 or 10 millimes"), nearest, half up; the HT stays the owner's
 * figure and the VAT is the rest.
 */

const GRID: Array<[SubscriptionTier, SubscriptionCycle, number, number, number, number]> = [
  // tier, cycle, HT, VAT, TTC charged, per-day HT
  ['standard', 'monthly', 19_900, 3_800, 23_700, 663],
  ['standard', 'yearly', 238_000, 45_200, 283_200, 652],
  ['pro', 'monthly', 29_900, 5_700, 35_600, 997],
  ['pro', 'yearly', 358_000, 68_000, 426_000, 981],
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
      expect(price.ttcMillimes % 100).toBe(0);
    },
  );
});

describe('withSubscriptionVat', () => {
  // HT x 1.19, then to the nearest 100 millimes, half up. The edges are
  // amounts whose exact TTC sits on or next to a 50.
  it.each([
    [5_000, 6_000, '5.950 is exactly half: up'],
    [7_100, 8_400, '8.449 is just below half: down'],
    [19_900, 23_700, '23.681: up to 23.700'],
    [29_900, 35_600, '35.581: up to 35.600'],
    [238_000, 283_200, '283.220: down to 283.200'],
    [358_000, 426_000, '426.020: down to 426.000'],
    [100_000, 119_000, 'already round stays as it is'],
    [0, 0, 'nothing stays nothing'],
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
