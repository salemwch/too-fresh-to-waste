import { OfferStatus } from '@foodwaste/shared';

/**
 * What "orderable now" means and which writes are a comeback: the one
 * definition the stock sync (`syncSoldOutStatus`), the offer save hook,
 * `OffersService.updateStatus` / `update` / `reactivateOffer` and the
 * favourite-back engine read (.claude/work/notification-engine-favourite-back.md,
 * "Comeback definition").
 *
 * "Orderable now" is order creation's own conditions
 * (`OrdersService.findActiveOffersForOrder` and `validateAndBuildOrderItems`)
 * plus `isActive`: order creation does not check it, but an offer the public
 * listings hide cannot be reached to order. A slot is never compared with the
 * clock, because order creation does not: the app sends
 * `pickupDate = max(now + 2 min, availableFrom)` and the slot separately.
 * `orders/__tests__/orderable-order-parity.integration.spec.ts` keeps the two in step.
 *
 * Fields are `unknown`: they come from lean reads, Mongoose documents and
 * request bodies alike, and anything unreadable answers "not orderable".
 */

/** The order DTO's booking horizon: `create-order.dto.ts` takes it for its `@IsWithinDays`, so the two cannot drift. */
export const ORDER_BOOKING_HORIZON_DAYS = 30;

const DAY_MS = 86_400_000;

const ORDERABLE_KEYS = [
  'status',
  'isActive',
  'totalQuantity',
  'reservedQuantity',
  'soldQuantity',
  'availableFrom',
  'availableUntil',
  'pickupTimeSlots',
] as const;

/**
 * The projection a read must select for `isOrderableNow` to judge it. With
 * fewer, the offer after the write reads as "not orderable" and a comeback is
 * never stamped. The offer before the write is judged on its status and its
 * `availableUntil` only: an ACTIVE or SOLD_OUT one read without a readable
 * `availableUntil` is not judged ended, so it is not stamped either.
 */
export const ORDERABLE_FIELDS = ORDERABLE_KEYS.join(' ');

export type OrderableOffer = { [K in (typeof ORDERABLE_KEYS)[number]]?: unknown };

/** Why an offer came back: it ended by stock (sold out) or by time (its window), and is orderable again. */
export const COMEBACK_REASONS = ['stock', 'time'] as const;

export type ComebackReason = (typeof COMEBACK_REASONS)[number];

/** The offer as it stood before the write. */
export type ComebackBefore = Pick<OrderableOffer, 'status' | 'availableUntil'>;

/** An instant from a Date or a date string; NaN for anything else. */
function instantOf(value: unknown): number {
  if (!(value instanceof Date) && typeof value !== 'string') {
    return Number.NaN;
  }
  return new Date(value).getTime();
}

/** Whether a window ending at `availableUntil` is still open at `now`. A missing or unreadable end is closed. */
export function windowOpenAt(availableUntil: unknown, now: Date): boolean {
  return instantOf(availableUntil) > now.getTime();
}

/** Bags left. A missing reserved or sold count is the schema default, 0; an unreadable total is NaN. */
export function availableBags(offer: OrderableOffer): number {
  return (
    Number(offer.totalQuantity) -
    Number(offer.reservedQuantity ?? 0) -
    Number(offer.soldQuantity ?? 0)
  );
}

/** Order creation's slot rule: no limit, or fewer orders than the limit. */
function slotHasRoom(slot: unknown): boolean {
  const { maxOrders, currentOrders } = (slot ?? {}) as {
    maxOrders?: unknown;
    currentOrders?: unknown;
  };
  return (
    maxOrders === null || maxOrders === undefined || Number(currentOrders ?? 0) < Number(maxOrders)
  );
}

/** Whether a customer could place an order on this offer at `now`. */
export function isOrderableNow(offer: OrderableOffer, now: Date): boolean {
  const slots = offer.pickupTimeSlots;
  return (
    offer.status === OfferStatus.ACTIVE &&
    offer.isActive === true &&
    availableBags(offer) > 0 &&
    windowOpenAt(offer.availableUntil, now) &&
    instantOf(offer.availableFrom) <= now.getTime() + ORDER_BOOKING_HORIZON_DAYS * DAY_MS &&
    Array.isArray(slots) &&
    slots.some(slotHasRoom)
  );
}

/**
 * Why a write is a comeback, or null when it is not one. The offer must be
 * orderable now after the write, and must have ended before it by time
 * (EXPIRED, or ACTIVE / SOLD_OUT past its window; an ACTIVE or SOLD_OUT one
 * whose window is unreadable has not been shown to end, so it is null) or by
 * stock (SOLD_OUT inside its window). A cancelled, suspended or draft offer put on sale, or an ACTIVE
 * one that merely became orderable (a slot freed, un-hidden), is not one
 * (the spec's open question 1).
 */
export function comebackReasonOf(
  before: ComebackBefore,
  after: OrderableOffer,
  now: Date,
): ComebackReason | null {
  if (!isOrderableNow(after, now)) {
    return null;
  }
  if (before.status === OfferStatus.EXPIRED) {
    return 'time';
  }
  if (before.status !== OfferStatus.ACTIVE && before.status !== OfferStatus.SOLD_OUT) {
    return null;
  }
  // Fail closed: a window that was never read is not one that ended.
  const endedAt = instantOf(before.availableUntil);
  if (Number.isNaN(endedAt)) {
    return null;
  }
  if (endedAt <= now.getTime()) {
    return 'time';
  }
  return before.status === OfferStatus.SOLD_OUT ? 'stock' : null;
}

/**
 * The offer as a write leaves it: each field the write sets (and does not
 * leave undefined) over the stored one. Fields are read by name, so a
 * Mongoose document, whose fields are getters a spread would miss, reads the
 * same as a lean one.
 */
export function afterWrite(offer: OrderableOffer, set: OrderableOffer): OrderableOffer {
  const after: OrderableOffer = {};
  for (const key of ORDERABLE_KEYS) {
    after[key] = set[key] !== undefined ? set[key] : offer[key];
  }
  return after;
}

/**
 * `set` as an update, with the comeback stamp when `reason` is one: the
 * sequence goes up by one and `at` / `reason` are set, in the same write that
 * makes the comeback, so it commits or aborts with it. `<offerId>:<seq>` then
 * names that comeback for good.
 */
export function withComebackStamp<T extends object>(
  set: T,
  reason: ComebackReason | null,
  now: Date,
): {
  $set: T | (T & { 'comeback.at': Date; 'comeback.reason': ComebackReason });
  $inc?: { 'comeback.seq': 1 };
} {
  if (reason === null) {
    return { $set: set };
  }
  return {
    $set: { ...set, 'comeback.at': now, 'comeback.reason': reason },
    $inc: { 'comeback.seq': 1 },
  };
}
