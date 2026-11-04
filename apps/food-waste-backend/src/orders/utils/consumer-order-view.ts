import { UserRole } from '@foodwaste/shared';

import { idOf } from './order-completed-event.util';

/**
 * The order's handover code, as the consumer may see it
 * (`.claude/work/order-handover-code.md`, "API contract"):
 *
 * - a delivery order: its customer holds the code and gives it to the driver
 *   at the door, so their own views carry it as top-level `deliveryCode`;
 * - a pickup order: the merchant holds the code and the customer types it at
 *   the shop, so no consumer view ever carries it;
 * - `pickupDetails.pickupCode` never reaches a consumer, whatever the mode.
 *
 * Two forms of one rule, kept side by side: `deliveryCodeFor` for an order
 * already read in full (detail views), `DELIVERY_CODE_PROJECTION` for list
 * pipelines that never load `pickupDetails.pickupCode` at all.
 */

interface CodedOrder {
  deliveryMode?: unknown;
  customerId?: unknown;
  pickupDetails?: unknown;
}

interface Viewer {
  userId: string;
  role: UserRole;
}

/** The code to show `viewer`, or undefined: only the customer of a delivery order. */
export function deliveryCodeFor(order: CodedOrder, viewer: Viewer): string | undefined {
  if (order.deliveryMode !== 'delivery' || viewer.role !== UserRole.CONSUMER) {
    return undefined;
  }
  if (idOf(order.customerId) !== viewer.userId) {
    return undefined;
  }
  const code = (order.pickupDetails as { pickupCode?: unknown } | null | undefined)?.pickupCode;
  return typeof code === 'string' ? code : undefined;
}

/**
 * An order as a consumer-side caller receives it: `pickupDetails.pickupCode`
 * and `pickupLockedAt` removed (`pickupLocked` is all the lock they see),
 * `deliveryCode` added when `deliveryCodeFor` gives one. A copy; the order
 * passed in is not changed.
 */
export function toConsumerOrderView<T extends object>(order: T, viewer: Viewer): T {
  const view = { ...(order as Record<string, unknown>) };
  delete view['deliveryCode'];
  delete view['pickupLockedAt'];
  const deliveryCode = deliveryCodeFor(view, viewer);
  const pickupDetails = view['pickupDetails'];
  if (pickupDetails !== null && typeof pickupDetails === 'object') {
    const { pickupCode: _hidden, ...rest } = pickupDetails as Record<string, unknown>;
    view['pickupDetails'] = rest;
  }
  if (deliveryCode !== undefined) {
    view['deliveryCode'] = deliveryCode;
  }
  return view as T;
}

/**
 * `$project` value for a list of the caller's OWN orders (the pipeline's match
 * is scoped to `customerId`): the code under `deliveryCode` for a delivery
 * order, the field absent otherwise. `pickupDetails.pickupCode` itself is never
 * projected.
 */
export const DELIVERY_CODE_PROJECTION = Object.freeze({
  $cond: [{ $eq: ['$deliveryMode', 'delivery'] }, '$pickupDetails.pickupCode', '$$REMOVE'],
});
