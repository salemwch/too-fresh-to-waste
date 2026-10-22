import {
  ONLINE_CANCEL_WINDOW_MS,
  ORDER_ISSUE_PHOTO_REQUIRED_REASONS,
  ORDER_ISSUE_REPORT_WINDOW_MS,
  type OrderIssueErrorCode,
} from '../constants/order-issue.constants';
import { OrderIssueReason } from '../enums/order-issue.enum';
import { OrderStatus, PaymentStatus } from '../enums/order.enum';

/**
 * The cancellation and issue-report rules (`.claude/work/order-issue-reports.md`)
 * as pure functions. The backend enforces them; the mobile app calls the same
 * functions only to decide which buttons to show, so the two cannot drift.
 *
 * They take the few fields they read, typed loosely enough for both a Mongoose
 * document (dates as `Date`) and an API response (dates as ISO strings).
 */

type DateLike = Date | string | null | undefined;

export interface OrderRuleFacts {
  status: OrderStatus | `${OrderStatus}`;
  paymentStatus?: PaymentStatus | `${PaymentStatus}` | undefined;
  paymentProvider?: string | undefined;
  deliveryMode?: 'pickup' | 'delivery' | undefined;
  paidAt?: DateLike;
  pickedUpAt?: DateLike;
  deliveredAt?: DateLike;
  completedAt?: DateLike;
  expiresAt?: DateLike;
  pickupDetails?: { actualPickupTime?: DateLike } | undefined;
}

/** A valid time, or null: an unparseable date must close a window, never open it. */
function toMs(value: DateLike): number | null {
  if (value === null || value === undefined || value === '') return null;
  const ms = value instanceof Date ? value.getTime() : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function firstMs(...values: DateLike[]): number | null {
  for (const value of values) {
    const ms = toMs(value);
    if (ms !== null) return ms;
  }
  return null;
}

/** Before the shop starts preparing it (pickup) or a driver takes it (delivery). */
const CANCELLABLE_PAID_STATUSES: Readonly<Record<'pickup' | 'delivery', readonly string[]>> = {
  pickup: [OrderStatus.RESERVED, OrderStatus.CONFIRMED],
  delivery: [OrderStatus.CONFIRMED],
};

/** True for an order whose money was captured online. */
export function isPaidOnline(order: OrderRuleFacts): boolean {
  return order.paymentProvider === 'konnect' && order.paymentStatus === PaymentStatus.PAID;
}

/**
 * When the consumer's right to cancel an order paid online ends, or null when
 * the order is not one they can cancel that way at all: not paid online, no
 * recorded payment time (orders paid before `paidAt` existed), or already past
 * the states a cancellation can stop.
 */
export function paidCancelDeadline(order: OrderRuleFacts): Date | null {
  if (!isPaidOnline(order)) return null;
  const mode = order.deliveryMode === 'delivery' ? 'delivery' : 'pickup';
  if (!CANCELLABLE_PAID_STATUSES[mode].includes(order.status)) return null;
  const paidAt = toMs(order.paidAt);
  return paidAt === null ? null : new Date(paidAt + ONLINE_CANCEL_WINDOW_MS);
}

/** The window is closed at its deadline exactly. */
export function canCancelPaidOrder(order: OrderRuleFacts, now: Date = new Date()): boolean {
  const deadline = paidCancelDeadline(order);
  return deadline !== null && now.getTime() < deadline.getTime();
}

/** The consumer has the bag: these reasons are about what was in it. */
const RECEIVED_STATUSES: readonly string[] = [
  OrderStatus.PICKED_UP,
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
];
const RECEIVED_REASONS: readonly OrderIssueReason[] = [
  OrderIssueReason.NOT_AS_DESCRIBED,
  OrderIssueReason.WRONG_OR_MISSING_ITEMS,
  OrderIssueReason.FOOD_SAFETY,
  OrderIssueReason.OTHER,
];

/**
 * A pickup order the consumer never collected. EXPIRED is included on
 * purpose: a shop that was closed is exactly how an order ends up expired.
 * Delivery orders are not here - a delivery that never arrives is handled by
 * the driver flow and the stale-delivery release.
 */
const NOT_COLLECTED_STATUSES: readonly string[] = [
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.EXPIRED,
];
const NOT_COLLECTED_REASONS: readonly OrderIssueReason[] = [
  OrderIssueReason.SHOP_CLOSED,
  OrderIssueReason.OTHER,
];

export type OrderIssueEligibility =
  | { eligible: true; deadline: Date }
  | {
      eligible: false;
      // Drawn from the shared code list, so renaming a code there stops this compiling.
      code: Extract<OrderIssueErrorCode, 'ORDER_ISSUE_NOT_ELIGIBLE' | 'ORDER_ISSUE_WINDOW_CLOSED'>;
    };

/**
 * Whether `reason` can be reported on this order now. The 24-hour window runs
 * from the pickup or delivery for a received bag, and from the order's expiry
 * for one never collected. A missing or unparseable anchor makes the order not
 * eligible rather than open-ended.
 */
export function checkOrderIssueEligibility(
  order: OrderRuleFacts,
  reason: OrderIssueReason,
  now: Date = new Date(),
): OrderIssueEligibility {
  let anchor: number | null = null;

  if (RECEIVED_STATUSES.includes(order.status) && RECEIVED_REASONS.includes(reason)) {
    anchor = firstMs(
      order.pickedUpAt,
      order.deliveredAt,
      order.pickupDetails?.actualPickupTime,
      order.completedAt,
    );
  } else if (
    order.deliveryMode !== 'delivery' &&
    NOT_COLLECTED_STATUSES.includes(order.status) &&
    NOT_COLLECTED_REASONS.includes(reason)
  ) {
    anchor = toMs(order.expiresAt);
  }

  if (anchor === null) return { eligible: false, code: 'ORDER_ISSUE_NOT_ELIGIBLE' };
  const deadline = new Date(anchor + ORDER_ISSUE_REPORT_WINDOW_MS);
  return now.getTime() < deadline.getTime()
    ? { eligible: true, deadline }
    : { eligible: false, code: 'ORDER_ISSUE_WINDOW_CLOSED' };
}

/** The reasons the consumer can pick for this order right now, in display order. */
export function availableOrderIssueReasons(
  order: OrderRuleFacts,
  now: Date = new Date(),
): OrderIssueReason[] {
  return Object.values(OrderIssueReason).filter(
    reason => checkOrderIssueEligibility(order, reason, now).eligible,
  );
}

export function isOrderIssuePhotoRequired(reason: OrderIssueReason): boolean {
  return ORDER_ISSUE_PHOTO_REQUIRED_REASONS.includes(reason);
}
