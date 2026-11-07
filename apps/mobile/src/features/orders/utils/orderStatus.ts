/**
 * Order status → badge presentation.
 *
 * Every OrderStatus must resolve to a translated label. The map used to cover
 * ten of the thirteen, with a fallback of `labelKey: order.status` — so the
 * three delivery statuses would have rendered the raw enum value
 * ("driver_assigned") straight into the badge. Technical text must never reach
 * the user, and an exhaustiveness test now enforces that.
 *
 * This file also holds the status rules the order screens share: who is offered
 * which code, when the clock expires an order, when the screen reloads by itself.
 */

import { OrderStatus, REVIEWABLE_ORDER_STATUSES } from '@foodwaste/shared';

import { serverNowMs } from '@/services/serverClock';

import type { PickupErrorCode } from '@foodwaste/shared';

type BadgeVariant = 'warning' | 'info' | 'success' | 'error' | 'neutral';

export interface StatusBadge {
  variant: BadgeVariant;
  /** i18n key — never a raw status value. */
  labelKey: string;
}

const STATUS_BADGES: Record<OrderStatus, StatusBadge> = {
  [OrderStatus.PENDING]: { variant: 'warning', labelKey: 'orders.statusPending' },
  [OrderStatus.PENDING_PAYMENT]: { variant: 'warning', labelKey: 'orders.statusPendingPayment' },
  [OrderStatus.RESERVED]: { variant: 'info', labelKey: 'orders.statusReserved' },
  [OrderStatus.CONFIRMED]: { variant: 'info', labelKey: 'orders.statusConfirmed' },
  [OrderStatus.READY_FOR_PICKUP]: { variant: 'success', labelKey: 'orders.statusReady' },
  [OrderStatus.PICKED_UP]: { variant: 'success', labelKey: 'orders.statusPickedUp' },
  [OrderStatus.COMPLETED]: { variant: 'success', labelKey: 'orders.statusCompleted' },
  [OrderStatus.DRIVER_ASSIGNED]: { variant: 'info', labelKey: 'orders.statusDriverAssigned' },
  [OrderStatus.OUT_FOR_DELIVERY]: { variant: 'info', labelKey: 'orders.statusOutForDelivery' },
  [OrderStatus.DELIVERED]: { variant: 'success', labelKey: 'orders.statusDelivered' },
  [OrderStatus.CANCELLED]: { variant: 'error', labelKey: 'orders.statusCancelled' },
  [OrderStatus.EXPIRED]: { variant: 'error', labelKey: 'orders.statusExpired' },
  [OrderStatus.REFUNDED]: { variant: 'neutral', labelKey: 'orders.statusRefunded' },
};

/**
 * Shown for a status this build does not know — a newer backend, or a value
 * outside the enum. Deliberately a translated generic rather than the raw
 * status: an unknown value is exactly the case where echoing it leaks
 * snake_case internals into the UI.
 */
const UNKNOWN_STATUS_BADGE: StatusBadge = {
  variant: 'neutral',
  labelKey: 'orders.statusUnknown',
};

export function getStatusBadge(status: string): StatusBadge {
  return STATUS_BADGES[status as OrderStatus] ?? UNKNOWN_STATUS_BADGE;
}

/** Statuses where a pickup order offers the confirm-pickup UI. */
const CONFIRMABLE_STATUSES: ReadonlySet<string> = new Set<string>([
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
]);

/**
 * Whether the customer is offered the shop's pickup code. Never on a delivery
 * order: the driver hands it over at the door, and confirming it at the
 * counter closed it as picked up, skipping the driver's delivery. No
 * deliveryMode means an order from before delivery existed, a pickup (the
 * schema default). `deliveryMode` is positional and required so no caller can
 * leave it out.
 */
export function canConfirmPickup(
  status: string,
  deliveryMode: 'pickup' | 'delivery' | undefined,
): boolean {
  return deliveryMode !== 'delivery' && CONFIRMABLE_STATUSES.has(status);
}

/**
 * The order has been handed over; nothing further is expected of the user. The
 * success card says how: collected at the counter (picked up, or completed
 * once settled) or handed over at the door (delivered). Null for every other
 * status, the card is not shown.
 */
const RECEIVED_CONFIRMATION_KEYS: Readonly<Partial<Record<string, string>>> = Object.freeze({
  [OrderStatus.PICKED_UP]: 'orders.pickupConfirmed',
  [OrderStatus.COMPLETED]: 'orders.pickupConfirmed',
  [OrderStatus.DELIVERED]: 'orders.orderDelivered',
});

export function receivedConfirmationKey(status: string): string | null {
  return RECEIVED_CONFIRMATION_KEYS[status] ?? null;
}

/**
 * Statuses where a delivery order's consumer is shown their code: from creation
 * until the driver takes it at the door. Not while an online order waits for
 * its payment (no driver comes for an unpaid order, and PaymentStatusCard is
 * what to act on), and never once the order is delivered or closed.
 */
const DELIVERY_CODE_STATUSES: ReadonlySet<string> = new Set<string>([
  OrderStatus.PENDING,
  OrderStatus.CONFIRMED,
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
]);

/**
 * The code a delivery order's consumer gives the driver at the door, or null
 * when there is none to show. The server sends `deliveryCode` to the order's
 * own customer on a delivery order only; a pickup order never carries it, and
 * an older API response does not have the field, so a missing or empty code
 * shows no card rather than a blank one. No deliveryMode is an order from
 * before delivery existed, a pickup.
 */
export function visibleDeliveryCode(order: {
  status: string;
  deliveryMode?: 'pickup' | 'delivery' | undefined;
  deliveryCode?: string | undefined;
  pickupLocked?: boolean | undefined;
}): string | null {
  if (order.deliveryMode !== 'delivery') return null;
  if (!DELIVERY_CODE_STATUSES.has(order.status)) return null;
  // Five wrong codes at the door: this code no longer closes the order.
  if (order.pickupLocked === true) return null;
  const code = order.deliveryCode;
  return code !== undefined && code !== '' ? code : null;
}

/**
 * A delivery order whose customer would be shown their code, but five wrong
 * codes locked it: the same statuses, a "locked, contact support" card instead.
 */
export function isDeliveryCodeLocked(order: {
  status: string;
  deliveryMode?: 'pickup' | 'delivery' | undefined;
  pickupLocked?: boolean | undefined;
}): boolean {
  return (
    order.pickupLocked === true &&
    order.deliveryMode === 'delivery' &&
    DELIVERY_CODE_STATUSES.has(order.status)
  );
}

/** How often the order screen reloads while a driver has the order. */
const DRIVER_LEG_REFETCH_MS = 30_000;

const DRIVER_LEG_STATUSES: ReadonlySet<string> = new Set<string>([
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
]);

/**
 * The order screen's reload interval: 30 seconds while a driver has the order,
 * so the code card turns into the received card with the customer at the door.
 * Nothing moves by itself in any other status, so nothing polls.
 */
export function orderRefetchIntervalMs(status: string | undefined): number | false {
  return status !== undefined && DRIVER_LEG_STATUSES.has(status) ? DRIVER_LEG_REFETCH_MS : false;
}

/**
 * The order reached the customer, so it can be reviewed: picked up (or
 * completed) on the pickup chain, delivered on the delivery chain. The list is
 * the shared `REVIEWABLE_ORDER_STATUSES`, the one the backend checks
 * (ReviewsService.create, which answers REVIEW_ORDER_NOT_COMPLETED otherwise),
 * so the app never offers a review the server refuses. Every other status,
 * terminal or not, has nothing to review yet or never will.
 */
const REVIEWABLE_STATUSES: ReadonlySet<string> = new Set<string>(REVIEWABLE_ORDER_STATUSES);

export function canReviewOrder(status: string): boolean {
  return REVIEWABLE_STATUSES.has(status);
}

/**
 * Whether the pickup window has closed.
 *
 * Two independent signals: the backend may have already marked the order
 * EXPIRED, or `expiresAt` may simply have passed while the screen is open. The
 * second is what disables the code input client-side without waiting for a
 * refetch. "Passed" is by the server's clock: a phone set an hour ahead must
 * not lock a valid pickup out of its own code.
 */
/**
 * Statuses the clock never expires: the order was handed over (picked up,
 * completed, delivered) or closed (cancelled, refunded), it is out with the
 * driver, or it waits for its online payment, which only the payment check closes.
 *
 * The same list as `OrdersService.NOT_EXPIRABLE` in
 * apps/food-waste-backend/src/orders/order.service.ts, which is private to that
 * service and out of reach from here or from packages/shared, so no test can hold
 * the two together: change them together. (EXPIRED, also on the backend's list, is
 * answered first below.)
 */
const NOT_EXPIRED_BY_TIME: ReadonlySet<string> = new Set<string>([
  OrderStatus.PENDING_PAYMENT,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.PICKED_UP,
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
  OrderStatus.CANCELLED,
  OrderStatus.REFUNDED,
]);

export function isOrderExpired(order: {
  status: string;
  expiresAt?: string | Date | null | undefined;
}): boolean {
  if (order.status === OrderStatus.EXPIRED) return true;
  if (NOT_EXPIRED_BY_TIME.has(order.status)) return false;
  if (order.expiresAt == null) return false;

  const expiresAt = new Date(order.expiresAt).getTime();
  // An unparseable date must not read as expired — that would lock a valid
  // pickup out of its own code.
  if (!Number.isFinite(expiresAt)) return false;

  return serverNowMs() > expiresAt;
}

/**
 * Pickup-confirmation failures → user-facing message.
 *
 * Was written out identically in OrderDetailsScreen and OrderSuccessModal. Both
 * show the same errors for the same action, so a new code added to one and not
 * the other would surface as a raw error string in whichever was missed.
 */

/** Backend pickup errors, plus the client-side "wrong code" case. */
export type InlinePickupError = PickupErrorCode | 'INVALID_CODE';

const PICKUP_ERROR_KEYS: Record<InlinePickupError, string> = {
  CODE_EXPIRED: 'orders.codeExpired',
  INVALID_CODE: 'orders.invalidCode',
  PICKUP_ALREADY_DONE: 'orders.alreadyPickedUp',
  PICKUP_LOCKED: 'orders.pickupLocked',
  ORDER_NOT_READY: 'orders.orderNotReady',
};

/** Generic fallback — never the raw error code, same reasoning as the badge. */
const UNKNOWN_PICKUP_ERROR_KEY = 'orders.pickupFailed';

export function getPickupErrorKey(error: InlinePickupError | null | undefined): string {
  if (error == null) return UNKNOWN_PICKUP_ERROR_KEY;
  return PICKUP_ERROR_KEYS[error] ?? UNKNOWN_PICKUP_ERROR_KEY;
}

/**
 * The establishment id, which arrives either as a raw id or as a populated
 * document depending on the endpoint.
 */
export function getEstablishmentId(
  establishmentId:
    { _id?: string | undefined; id?: string | undefined } | string | null | undefined,
): string {
  if (typeof establishmentId === 'string') return establishmentId;
  return establishmentId?._id ?? establishmentId?.id ?? '';
}
