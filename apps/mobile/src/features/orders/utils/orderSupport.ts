/**
 * What the consumer can do about an order on the OrderDetails screen: cancel
 * it (online payments, first 30 minutes) and report a problem (24-hour window).
 *
 * Every rule comes from `@foodwaste/shared` - the same functions the backend
 * enforces with - so the buttons can never offer something the API refuses.
 * This file only packages their answers for the screen and its clock.
 */

import {
  availableOrderIssueReasons,
  canCancelPaidOrder,
  checkOrderIssueEligibility,
  OrderIssueReason,
  OrderStatus,
  paidCancelDeadline,
} from '@foodwaste/shared';

import type { Order } from '../types/order.types';

const MINUTE_MS = 60 * 1000;

const NO_REASONS: readonly OrderIssueReason[] = Object.freeze([]);

export interface OrderSupportState {
  /** When the cancel window closes; null when the consumer cannot cancel now. */
  cancelDeadline: Date | null;
  /** Reasons that can be reported right now, in display order. */
  issueReasons: readonly OrderIssueReason[];
  /** When the report window closes; null when nothing is reportable now. */
  reportDeadline: Date | null;
  /**
   * True when a report can exist for this order: some reason is reportable
   * now, or was until its window closed. Drives the report lookup on
   * OrderDetails, so a report sent yesterday still shows after the window.
   */
  issueMayExist: boolean;
}

const ALL_REASONS: readonly OrderIssueReason[] = Object.freeze(Object.values(OrderIssueReason));

/** No order yet (still loading): nothing to offer, nothing to look up. */
export const NO_SUPPORT: OrderSupportState = Object.freeze({
  cancelDeadline: null,
  issueReasons: NO_REASONS,
  reportDeadline: null,
  issueMayExist: false,
});

/**
 * Whether the shared rule ever accepted a report on this order. Eligible now,
 * or refused only because the 24 hours ran out: either way the status and the
 * anchor time were right, so the server may hold a report. A refusal with
 * ORDER_ISSUE_NOT_ELIGIBLE means the server would have refused it too.
 *
 * A cancelled or refunded order is looked up whatever the rule says now: a
 * report sent before the change (shop closed, then the order was cancelled;
 * a bag refunded after support accepted the report) is still on the server,
 * and the rule no longer sees it. One request, on this screen only.
 */
const ENDED_AFTER_A_POSSIBLE_REPORT: readonly string[] = Object.freeze([
  OrderStatus.CANCELLED,
  OrderStatus.REFUNDED,
]);

function orderIssueMayExist(order: Order, now: Date): boolean {
  if (ENDED_AFTER_A_POSSIBLE_REPORT.includes(order.status)) return true;
  return ALL_REASONS.some(reason => {
    const result = checkOrderIssueEligibility(order, reason, now);
    return result.eligible || result.code === 'ORDER_ISSUE_WINDOW_CLOSED';
  });
}

export function getOrderSupportState(order: Order | undefined, now: Date): OrderSupportState {
  if (order === undefined) return NO_SUPPORT;
  const cancelDeadline = canCancelPaidOrder(order, now) ? paidCancelDeadline(order) : null;

  const reasons = availableOrderIssueReasons(order, now);
  const first = reasons[0];
  // Every reason open on one order shares one anchor (pickup or expiry), so
  // the first reason's deadline is the window's.
  const eligibility = first === undefined ? null : checkOrderIssueEligibility(order, first, now);

  return {
    cancelDeadline,
    issueReasons: reasons.length > 0 ? reasons : NO_REASONS,
    reportDeadline: eligibility?.eligible === true ? eligibility.deadline : null,
    issueMayExist: reasons.length > 0 || orderIssueMayExist(order, now),
  };
}

/**
 * Whole minutes left before `deadline`, rounded up and never below 1 while the
 * window is open: "0 minutes left" next to a working button reads as broken.
 */
export function minutesLeft(deadline: Date, now: Date): number {
  return Math.max(1, Math.ceil((deadline.getTime() - now.getTime()) / MINUTE_MS));
}

/** The next moment the state changes by itself (a window closing), or null. */
export function nextSupportChange(state: OrderSupportState): number | null {
  const times = [state.cancelDeadline, state.reportDeadline]
    .filter((d): d is Date => d !== null)
    .map(d => d.getTime());
  return times.length > 0 ? Math.min(...times) : null;
}
