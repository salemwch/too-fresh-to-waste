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

/** An amount to the millime the pools and the ledger keep. */
export function toMillimes(amount: number): number {
  return parseFloat(amount.toFixed(3));
}
