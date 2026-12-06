import { UserStatus } from '@foodwaste/shared';
import type { Types } from 'mongoose';

/** What the rule reads of the owner's account: its status and whether it is closed. */
export interface OwnerStanding {
  status?: unknown;
  /** Set when the account was closed (`UsersService.softDelete`); older closed rows may still say ACTIVE. */
  deletedAt?: unknown;
}

/** The account fields `ownerLetsShopTrade` reads, for a `select`. */
export const OWNER_STANDING_FIELDS = 'status deletedAt';

/** The account fields `ownerLetsShopTrade` reads, for a driver projection. */
export const OWNER_STANDING_PROJECTION = Object.freeze({ status: 1, deletedAt: 1 });

/**
 * Whether a shop whose owner's account is `owner` may trade (owner,
 * 2026-12-05): ACTIVE and not closed. PENDING (email never confirmed),
 * SUSPENDED, BLOCKED and the closed statuses hold the shop, and so does a row
 * closed by older code that still says ACTIVE (`deletedAt` set) and an owner
 * that cannot be found (null): a shop is never on sale for an account nobody
 * can answer for. The one rule read by order creation (`OrdersService.create`),
 * the owner hold (`OffersService.syncOwnerHold`), its catch-up
 * (`ownerTradesExpr`, the same rule in an aggregation) and the Surprise Bag
 * sweep (`DailyBagsSweepService`).
 */
export function ownerLetsShopTrade(owner: OwnerStanding | null | undefined): boolean {
  return (
    owner?.status === UserStatus.ACTIVE &&
    (owner.deletedAt === null || owner.deletedAt === undefined)
  );
}

/**
 * `ownerLetsShopTrade` as an aggregation expression over the owner looked up
 * into the array field `ownerArray` (`$lookup ... as`), so the catch-up's
 * `$match` and the rule agree on every row: no owner, a status other than
 * ACTIVE, or a `deletedAt` set, and the shop does not trade.
 */
export function ownerTradesExpr(ownerArray: string): Record<string, unknown> {
  return {
    $and: [
      { $eq: [{ $first: `$${ownerArray}.status` }, UserStatus.ACTIVE] },
      { $eq: [{ $ifNull: [{ $first: `$${ownerArray}.deletedAt` }, null] }, null] },
    ],
  };
}

/**
 * Whether the shop is held for its owner now, for the paths that put an
 * offer on sale (the publish gate, the sale claim, today's bags): the
 * owner's account read now decides (`ownerLetsShopTrade`), so a hold not
 * written yet refuses and a hold left behind by an owner ACTIVE again does
 * not. With no account on file the stored hold decides: a user row is never
 * removed (`account-anonymization.util.ts`), so that is a fixture or a
 * corrupted row, and the catch-up holds such a shop (`missing`). Order
 * creation alone refuses a missing owner outright (`OrdersService.create`).
 */
export function heldForOwner(owner: OwnerStanding | null, storedHold: unknown): boolean {
  return owner === null ? Boolean(storedHold) : !ownerLetsShopTrade(owner);
}

/**
 * The status a hold records for support (`Establishment.ownerHold.status`):
 * `missing` for an owner that cannot be found, DELETED for a closed row
 * that still says ACTIVE, else the account's status.
 */
export function heldStatusOf(owner: OwnerStanding | null | undefined): string {
  if (owner === null || owner === undefined || typeof owner.status !== 'string') {
    return 'missing';
  }
  if (
    owner.deletedAt !== null &&
    owner.deletedAt !== undefined &&
    owner.status === UserStatus.ACTIVE
  ) {
    return UserStatus.DELETED;
  }
  return owner.status;
}

/** What one shop's owner-hold sync did (`OffersService.syncOwnerHold`). */
export type OwnerHoldAction =
  /** The owner's account does not let the shop trade and the shop was not held: it is now. */
  | 'held'
  /** Held already; any offer on sale since was paused with it. */
  | 'kept'
  /** The owner lets the shop trade again: the hold is lifted. */
  | 'released'
  /** The owner lets the shop trade and the shop was not held: nothing to do. */
  | 'none';

export interface ShopHoldSync {
  _id: Types.ObjectId;
  action: OwnerHoldAction;
  /** Offers paused by the hold, or put back on sale (or handed to the shop's pause) by its release. */
  offersChanged: number;
}
