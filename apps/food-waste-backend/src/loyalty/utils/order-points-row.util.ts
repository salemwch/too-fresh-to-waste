/**
 * The rows an order leaves in `pointsHistory`, and the work its
 * `order.completed` still owes.
 *
 * One order can hold three rows that all carry its `orderId`: the order's own
 * points (pickup or delivery) and, later, the points for its review and for
 * an approved social post about it. They are different awards, so the
 * duplicate guard in `addPoints` keys on the order AND the kind of row, and
 * the counts of orders and bags read only the order's own row.
 */

import { PointReasonCode } from '@foodwaste/shared';
import type { ClientSession } from 'mongoose';

/** The codes of the row an order's completion writes. */
export const ORDER_COMPLETION_CODES: readonly PointReasonCode[] = [
  PointReasonCode.ORDER_PICKUP,
  PointReasonCode.ORDER_DELIVERY,
];

/**
 * The text of a review row. Unchanged since the initial commit (9336a782);
 * rows stored before reason codes (13252cf7) carry only this.
 */
export const LEGACY_REVIEW_REASON = 'Review submitted for order';

/** The codes of an approved social post about an order: one award per order, either kind. */
export const SOCIAL_POST_CODES: readonly PointReasonCode[] = [
  PointReasonCode.SOCIAL_VIDEO,
  PointReasonCode.SOCIAL_PHOTO,
];

export const isOrderCompletionCode = (code: PointReasonCode): boolean =>
  ORDER_COMPLETION_CODES.includes(code);

/**
 * Inside a `pointsHistory` element: the rows of the same kind as a new row
 * with `code`. A row stored before reason codes has none, and is told apart by
 * its text: the review text is a review, anything else on an order is the
 * order's own row.
 */
export function sameKindAs(code: PointReasonCode): Array<Record<string, unknown>> {
  if (isOrderCompletionCode(code)) {
    return [
      { reasonCode: { $in: ORDER_COMPLETION_CODES } },
      { reasonCode: null, reason: { $ne: LEGACY_REVIEW_REASON } },
    ];
  }
  if (code === PointReasonCode.REVIEW_SUBMITTED) {
    return [{ reasonCode: code }, { reasonCode: null, reason: LEGACY_REVIEW_REASON }];
  }
  // A video and a photo about one order are the same award: one per order.
  if (SOCIAL_POST_CODES.includes(code)) {
    return [{ reasonCode: { $in: SOCIAL_POST_CODES } }];
  }
  return [{ reasonCode: code }];
}

/**
 * For a `$match` after `$unwind: '$pointsHistory'`: the order's own rows,
 * whose `bagCount` is bags saved. A review row carries the order's id too and
 * must not count as a second order.
 */
export const ORDER_COMPLETION_ROW_MATCH: Record<string, unknown> = {
  'pointsHistory.orderId': { $exists: true, $ne: null },
  $or: [
    { 'pointsHistory.reasonCode': { $in: ORDER_COMPLETION_CODES } },
    { 'pointsHistory.reasonCode': null, 'pointsHistory.reason': { $ne: LEGACY_REVIEW_REASON } },
  ],
};

/**
 * The aggregation twin of `ORDER_COMPLETION_ROW_MATCH`, over one
 * `pointsHistory` element (`row`, e.g. `'$row'`): whether it is an order's
 * own points row. A row before reason codes is told apart by its text.
 */
export function orderCompletionRowExpr(row: string): Record<string, unknown> {
  return {
    $or: [
      { $in: [`${row}.reasonCode`, ORDER_COMPLETION_CODES] },
      {
        $and: [
          { $eq: [{ $ifNull: [`${row}.reasonCode`, null] }, null] },
          { $ne: [`${row}.reason`, LEGACY_REVIEW_REASON] },
        ],
      },
    ],
  };
}

/**
 * Work an `order.completed` owes once per order, listed on the order's row
 * (`orderEffectsPending`) when its points are written, and taken off by the
 * one transaction that does it.
 */
export const ORDER_EFFECTS = {
  COMMUNITY_GOAL: 'communityGoal',
  SEASON_BAGS: 'seasonBags',
} as const;

export type OrderEffect = (typeof ORDER_EFFECTS)[keyof typeof ORDER_EFFECTS];

/**
 * Takes one order's effect off its row inside `session`; true only for the
 * one caller that took it. The effect's own write joins the same transaction,
 * so the two commit together or not at all.
 */
export type OrderEffectClaim = (session: ClientSession) => Promise<boolean>;

// =============================================================================
// RETRYING AN ORDER'S WORK
// =============================================================================

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

/**
 * When an order's work is tried again after a step failed: the first entry is
 * the wait after the in-process delivery, each next one the wait after the
 * retry before it. After the last retry the order is parked for a person.
 *
 * Everything fits inside `REFERRAL_EVENT_GRACE_MS` (one day, the wait before a
 * referral past its deadline is expired): the last retry runs about 10h20m
 * after the order completed, so a late retry still finds its referral PENDING.
 */
export const ORDER_COMPLETION_RETRY_DELAYS_MS: readonly number[] = [
  5 * MINUTE_MS,
  15 * MINUTE_MS,
  HOUR_MS,
  3 * HOUR_MS,
  6 * HOUR_MS,
];

/** What an order's `order.completed` work needs, kept on its points row until done. */
export interface OrderCompletionWork {
  /** The merchant's user id, as the event carried it. */
  merchantId: string;
  completedAt: Date;
  bags: number;
}

/** A completed order whose work is to be run, by the event or by the sweep. */
export interface CompletedOrderWork extends OrderCompletionWork {
  userId: string;
  orderId: string;
}

/** A due order the sweep took: `lastAttempt` when a failure now parks it. */
export interface LeasedOrderWork extends CompletedOrderWork {
  attempt: number;
  lastAttempt: boolean;
}
