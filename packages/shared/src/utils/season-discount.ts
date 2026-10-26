/**
 * The discount a season pays every ranked player who does not win its grand
 * prize, in percent.
 *
 * An admin sets it per season (`VotingCycle.discountPercent`). Before that it
 * was "10%" written into the apps' copy, so 10 is the value of every season
 * stored before the field existed, and the value the apps show when the API
 * does not send one (an API older than the field, during a deploy).
 */
export const DEFAULT_SEASON_DISCOUNT_PERCENT = 10;

/**
 * Bags an account must have saved to claim the season discount. One: the
 * entry price is taking part. Below it the server answers NOT_LISTED and
 * refuses the discount (`LEADERBOARD_NOT_LISTED`); the app marks no prize
 * tier. The grand prize has its own, higher bar: the season's `minimumBags`,
 * counted in that season (`DEFAULT_SEASON_MINIMUM_BAGS`).
 */
export const MIN_BAGS_FOR_DISCOUNT = 1;

/**
 * Bags a player must save during a season to vote in it and to win its grand
 * prize, unless the admin sets another number on the season
 * (`VotingCycle.minimumBags`). Owner, 2026-10-26: 18. The server stores it on
 * a season created without one; the admin form starts from it.
 */
export const DEFAULT_SEASON_MINIMUM_BAGS = 18;

/**
 * A whole percent from 10 to 100. The floor is the owner's (2026-10-25): the
 * public site promises "a discount of 10% or more", so no season may pay less.
 */
export const MIN_SEASON_DISCOUNT_PERCENT = 10;
export const MAX_SEASON_DISCOUNT_PERCENT = 100;

/** Is this a percent the server could have stored? */
export function isSeasonDiscountPercent(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= MIN_SEASON_DISCOUNT_PERCENT &&
    value <= MAX_SEASON_DISCOUNT_PERCENT
  );
}

/**
 * The percent to show: the first candidate that is a valid percent, in the
 * order given, or 10.
 *
 * Callers pass the most specific source first: a claimed voucher's own
 * percent, then its season's. Anything else (absent, null, a string, NaN, 0,
 * a fraction, over 100) is skipped rather than printed, so a malformed
 * response can never put "NaN%" or "0%" on a prize screen.
 */
export function resolveSeasonDiscountPercent(...candidates: readonly unknown[]): number {
  const found = candidates.find(isSeasonDiscountPercent);
  return found ?? DEFAULT_SEASON_DISCOUNT_PERCENT;
}
