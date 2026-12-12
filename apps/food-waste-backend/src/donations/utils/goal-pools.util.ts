import type { DonationGoalCategory } from '@foodwaste/shared';

import { DEFAULT_CATEGORY_PRICES } from '../interfaces/donation.interface';

/**
 * The round a goal opens when it has no ACTIVE pool: the one after its newest
 * stored pool (funded, archived, or a legacy SEASON_COMPLETE), or 1 when the
 * goal never had one. A pool stored with no round number is round 1. The
 * service's opener and the release migration both open pools through this.
 */
export function openingRound(newest: { season?: number | null } | null | undefined): number {
  return newest ? (newest.season ?? 1) + 1 : 1;
}

/**
 * A goal's target: the price the admin set for it (its category snapshot),
 * each field falling back to its default when the snapshot lacks it (a
 * `.lean()` read applies no schema defaults). Null when the result is not a
 * positive number: a goal opened at 0 would be funded the moment it opens.
 */
export function goalTarget(
  category: DonationGoalCategory,
  stored: { itemPrice?: number | null; targetCount?: number | null } | null | undefined,
): number | null {
  const defaults = DEFAULT_CATEGORY_PRICES[category];
  const itemPrice = stored?.itemPrice ?? defaults.itemPrice;
  const targetCount = stored?.targetCount ?? defaults.targetCount;
  const target = parseFloat((itemPrice * targetCount).toFixed(3));
  return Number.isFinite(target) && target > 0 ? target : null;
}

/**
 * A goal's item price: the one the admin set (its category snapshot), the
 * default for a goal with none stored. Every reader that counts items uses
 * it, so a shop's "items funded" and the goal's own count agree.
 */
export function goalItemPrice(
  category: DonationGoalCategory,
  stored: { itemPrice?: number | null } | null | undefined,
): number {
  return stored?.itemPrice ?? DEFAULT_CATEGORY_PRICES[category].itemPrice;
}

/**
 * Whole items `amount` buys at `itemPrice`, in whole millimes: 0.3 / 0.1 is
 * 2.9999999999999996 in floating point, and 0.3 TND at 0.1 is 3 items. Always
 * floors (9.99 TND toward a 10 TND item is none); 0 for a price that is not
 * positive.
 */
export function itemsAt(amount: number, itemPrice: number): number {
  const price = Math.round(itemPrice * 1000);
  return price > 0 ? Math.floor(Math.round(amount * 1000) / price) : 0;
}

/**
 * How far `amount` is toward its next item at `itemPrice`, 0-99 (never 100:
 * a whole item is counted as one), in whole millimes as {@link itemsAt}.
 */
export function nextItemPercent(amount: number, itemPrice: number): number {
  const price = Math.round(itemPrice * 1000);
  if (price <= 0) {
    return 0;
  }
  const rest = Math.round(amount * 1000) % price;
  return Math.min(99, Math.floor((rest / price) * 100));
}

/** Each goal's round, read from its ACTIVE pool (a pool stored with no round is round 1). */
export function activeRounds(
  active: ReadonlyArray<{ activeGoalCategory: DonationGoalCategory; season?: number | null }>,
): Map<DonationGoalCategory, number> {
  return new Map(active.map(pool => [pool.activeGoalCategory, pool.season ?? 1]));
}

/** An amount to the millime the pools and the ledger keep. */
export function toMillimes(amount: number): number {
  return parseFloat(amount.toFixed(3));
}
