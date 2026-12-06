/**
 * Merchant subscription prices - the SINGLE source for the backend charge, the
 * webhook amount check and the web plan dialog.
 *
 * The backend charged from its own `PRICES_MILLIMES` and the dashboard showed
 * its own `PRICES`, two hand-typed copies of 15.500 / 30.500 TND. When the
 * owner set a new grid (2026-11-05), both had to move together and nothing
 * checked that they did. One module is the mechanism.
 *
 * ## The grid (owner, 2026-11-05; yearly confirmed 2026-11-17)
 *
 * ```
 *              monthly HT    yearly HT
 *   standard      19.900      238.000
 *   pro           29.900      358.000
 * ```
 *
 * Prices are before tax (HT). TVA 19% is added at checkout and the total is
 * rounded to the nearest 100 millimes, half up (owner, 2026-12-06: prices are
 * never in 1 or 10 millimes): 23.700 / 283.200 / 35.600 / 426.000. The HT stays
 * the owner's figure and the VAT is the rest (owner's choice, 2026-12-06), so
 * the VAT on a receipt can be a few millimes over 19%. The yearly price is the owner's
 * figure, a little under twelve months (238 < 12 x 19.900 = 238.800); it is a
 * table entry, not a formula over the monthly one.
 *
 * Everything is in millimes (1 TND = 1000), the unit Konnect charges in, so no
 * amount here is ever a float.
 */

export type SubscriptionTier = 'standard' | 'pro';
export type SubscriptionCycle = 'monthly' | 'yearly';

export const SUBSCRIPTION_TIERS: readonly SubscriptionTier[] = Object.freeze(['standard', 'pro']);
export const SUBSCRIPTION_CYCLES: readonly SubscriptionCycle[] = Object.freeze([
  'monthly',
  'yearly',
]);

/** Price before tax, in millimes, per tier and billing cycle. */
export const SUBSCRIPTION_PRICES_HT_MILLIMES: Readonly<
  Record<SubscriptionTier, Readonly<Record<SubscriptionCycle, number>>>
> = Object.freeze({
  standard: Object.freeze({ monthly: 19_900, yearly: 238_000 }),
  pro: Object.freeze({ monthly: 29_900, yearly: 358_000 }),
});

/** Tunisian standard VAT rate (TVA), in percent, added on top of the HT price. */
export const SUBSCRIPTION_VAT_PERCENT = 19;

/**
 * Days one payment buys. The backend's expiry (`subscription-period.ts`) and
 * the per-day price both read this, so "a month" means the same 30 days in the
 * grant and in the price the merchant reads.
 */
export const SUBSCRIPTION_CYCLE_DAYS: Readonly<Record<SubscriptionCycle, number>> = Object.freeze({
  monthly: 30,
  yearly: 365,
});

export interface SubscriptionPrice {
  /** Price before tax. */
  readonly htMillimes: number;
  /**
   * The VAT on it: `ttcMillimes - htMillimes`, so the three always add up. It
   * carries the rounding of the total, so it can be a few millimes over 19%.
   */
  readonly vatMillimes: number;
  /** What the merchant is charged: a whole 100 millimes. */
  readonly ttcMillimes: number;
  /** HT price spread over the days the cycle buys, rounded to the millime. */
  readonly perDayHtMillimes: number;
}

/** What a charged total is rounded to: 100 millimes (0.100 TND). */
const SUBSCRIPTION_PRICE_STEP_MILLIMES = 100;

/**
 * An HT amount with the VAT added, rounded to the nearest 100 millimes, half
 * up (23.681 -> 23.700, 5.950 -> 6.000, 8.449 -> 8.400).
 *
 * All in integers: `HT x 119` is exact, where `HT x 1.19` is not (10 x 1.19 is
 * 11.899999999999999), and adding half the step before dividing rounds half up
 * without a float deciding which side of .5 a price falls.
 */
export const withSubscriptionVat = (htMillimes: number): number => {
  const scale = 100 * SUBSCRIPTION_PRICE_STEP_MILLIMES;
  const exactTimesHundred = htMillimes * (100 + SUBSCRIPTION_VAT_PERCENT);
  return Math.floor((exactTimesHundred + scale / 2) / scale) * SUBSCRIPTION_PRICE_STEP_MILLIMES;
};

/**
 * The price of one payment for `tier` and `cycle`.
 *
 * The VAT is the difference between TTC and HT, so a receipt showing HT, VAT
 * and TTC always adds up to the amount charged.
 */
export const subscriptionPrice = (
  tier: SubscriptionTier,
  cycle: SubscriptionCycle,
): SubscriptionPrice => {
  const htMillimes = SUBSCRIPTION_PRICES_HT_MILLIMES[tier][cycle];
  const ttcMillimes = withSubscriptionVat(htMillimes);
  return {
    htMillimes,
    vatMillimes: ttcMillimes - htMillimes,
    ttcMillimes,
    perDayHtMillimes: Math.round(htMillimes / SUBSCRIPTION_CYCLE_DAYS[cycle]),
  };
};
