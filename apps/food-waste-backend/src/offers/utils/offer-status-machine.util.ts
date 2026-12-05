import { OfferStatus } from '../schemas/offer.schema';

import { windowOpenAt } from './orderable.util';

/**
 * The offer status machine: what a person may do to an offer, judged on the
 * status it is in. The one table both `PATCH /offers/:id/status` and
 * `PATCH /offers/:id` (and `PATCH /offers/:id/reactivate`) read.
 *
 * Who moves an offer between statuses:
 *
 * - DRAFT: where `create()` leaves it.
 * - ACTIVE: publishing (a status change), reactivation (new dates, counts
 *   reset, once no reservation is left), and the stock sync when a SOLD_OUT
 *   offer gets stock back.
 * - SOLD_OUT: the stock sync when the last bag is reserved, or the merchant.
 * - EXPIRED: the expiry job, once the window of an ACTIVE offer has passed,
 *   or of a SOLD_OUT one with bags left unsold (one that sold every bag
 *   stays SOLD_OUT).
 * - CANCELLED: the merchant, or deleting the offer (an administrator's
 *   restore undeletes it in the status this table allows: still CANCELLED).
 * - SUSPENDED: moderation; only an administrator lifts it. Past its window
 *   it is over like an expired offer (`judgedStatus`).
 * - PAUSED: the shop, through its own routes only (`OffersService.pauseOffer`,
 *   the shop pause), never through a status change, an administrator's
 *   included. It goes back on sale only by resuming (ACTIVE or SOLD_OUT as
 *   the stock says); it may still be cancelled or unpublished like an offer
 *   on sale. Past its window it is over (`judgedStatus`), and the expiry job
 *   ends it.
 *
 * The platform's own moves (expiry job, stock sync, deletion) do not go
 * through this table; it judges what a person asks for. Who may ask for
 * which target (MERCHANT_SETTABLE_STATUSES), suspension, the window and
 * reservations are checked beside it in `OffersService`.
 */
export interface OfferStatusRule {
  /** The statuses a status change may move the offer to from here. */
  readonly next: ReadonlySet<string>;
  /** Whether `PATCH /offers/:id` may move its availability window. */
  readonly windowMayMove: boolean;
  /** Whether `PATCH /offers/:id/reactivate` (new dates, counts reset) applies. */
  readonly reactivatable: boolean;
  /**
   * What a move or a window change this rule refuses answers. Null for a
   * rule that refuses nothing (and for an unknown status, which then gets
   * OFFER_STATUS_NOT_ALLOWED).
   */
  readonly refusal: 'OFFER_WINDOW_PASSED' | 'OFFER_CANCELLED' | 'OFFER_PAUSED' | null;
}

const EVERY_STATUS: ReadonlySet<string> = new Set<string>(Object.values(OfferStatus));

/**
 * An offer that is over (expired or cancelled) goes back on sale only through
 * reactivation, which sets a new window and resets the sold and reserved
 * counts and the pickup slot counters. Moving its window, or moving it to a
 * status whose window may move (DRAFT, SOLD_OUT, SUSPENDED), would put it
 * back on sale with the old counts, so neither is allowed.
 *
 * A cancelled offer may still go back on sale in the window it already has:
 * that undoes the cancel, with counts that still describe that window.
 */
export const OFFER_STATUS_RULES: Readonly<Record<OfferStatus, OfferStatusRule>> = {
  [OfferStatus.DRAFT]: {
    next: EVERY_STATUS,
    windowMayMove: true,
    reactivatable: false,
    refusal: null,
  },
  [OfferStatus.ACTIVE]: {
    next: EVERY_STATUS,
    windowMayMove: true,
    reactivatable: false,
    refusal: null,
  },
  [OfferStatus.SOLD_OUT]: {
    next: EVERY_STATUS,
    windowMayMove: true,
    reactivatable: true,
    refusal: null,
  },
  [OfferStatus.EXPIRED]: {
    next: new Set<string>([OfferStatus.EXPIRED, OfferStatus.CANCELLED]),
    windowMayMove: false,
    reactivatable: true,
    refusal: 'OFFER_WINDOW_PASSED',
  },
  [OfferStatus.CANCELLED]: {
    next: new Set<string>([OfferStatus.CANCELLED, OfferStatus.ACTIVE]),
    windowMayMove: false,
    reactivatable: true,
    refusal: 'OFFER_CANCELLED',
  },
  // Only an administrator gets past the suspension check to use this row.
  [OfferStatus.SUSPENDED]: {
    next: EVERY_STATUS,
    windowMayMove: true,
    reactivatable: false,
    refusal: null,
  },
  // Back on sale only by resuming, which judges the shop and the stock; a
  // status change may end it (cancel, unpublish) or, for an administrator,
  // suspend or expire it. PAUSED itself is an edit that sends it back unchanged.
  [OfferStatus.PAUSED]: {
    next: new Set<string>([
      OfferStatus.PAUSED,
      OfferStatus.DRAFT,
      OfferStatus.CANCELLED,
      OfferStatus.EXPIRED,
      OfferStatus.SUSPENDED,
    ]),
    windowMayMove: true,
    reactivatable: false,
    refusal: 'OFFER_PAUSED',
  },
};

/**
 * Whether an offer's availability window has not ended yet. A missing or
 * unreadable end counts as ended: an offer cannot be on sale with no window.
 */
export function windowStillOpen(availableUntil: unknown): boolean {
  return windowOpenAt(availableUntil, new Date());
}

/**
 * The filter that matches an offer no customer holds a reservation on: the
 * guard a write that must not strand a reservation carries (deleting,
 * hiding, unpublishing, reactivating, a merchant's edit), so a customer who
 * reserves after the check is still seen. `$not: { $gt: 0 }` rather than
 * `$lte: 0`, so a document missing the field (it defaults to 0) is not
 * refused forever.
 */
export const NO_RESERVATIONS = { reservedQuantity: { $not: { $gt: 0 } } } as const;

/**
 * Whether an offer in each status can hold a reservation, whose bags may then
 * still be sold (`confirmSale`): on sale, sold out, paused, suspended by a
 * stop that kept its orders, or ended while orders are in their grace period
 * (`ORDER_GRACE_PERIOD_MS`). A draft was never on sale, and cancelling is
 * refused while bags are reserved. Typed over every status: a status added
 * to the enum does not compile until it says.
 */
const HOLDS_RESERVATIONS_BY_STATUS: Readonly<Record<OfferStatus, boolean>> = {
  [OfferStatus.ACTIVE]: true,
  [OfferStatus.SOLD_OUT]: true,
  [OfferStatus.PAUSED]: true,
  [OfferStatus.SUSPENDED]: true,
  [OfferStatus.EXPIRED]: true,
  [OfferStatus.DRAFT]: false,
  [OfferStatus.CANCELLED]: false,
};

/** The statuses that can hold a reservation (`HOLDS_RESERVATIONS_BY_STATUS`), for a `$in`. */
export const HOLDS_RESERVATIONS: readonly OfferStatus[] = Object.values(OfferStatus).filter(
  status => HOLDS_RESERVATIONS_BY_STATUS[status],
);

/**
 * The statuses an offer may be shown or hidden in, judged (`judgedStatus`):
 * `PATCH /offers/:id/enable` and `/disable` (`OFFER_CANNOT_TOGGLE`
 * otherwise), and the admin bulk `enable` and `disable`.
 */
export const TOGGLABLE_STATUSES: ReadonlySet<unknown> = new Set([
  OfferStatus.ACTIVE,
  OfferStatus.DRAFT,
]);

/**
 * Statuses that end with their window: an offer in one of them whose window
 * has passed is over. ACTIVE, SOLD_OUT and PAUSED, which the expiry job turns
 * into EXPIRED (or would; a pause never stops the window), and SUSPENDED,
 * which it leaves alone: a suspension does not stop the window, and lifting
 * one past it puts the offer back on sale with the counts of a window that
 * has ended.
 */
const ENDS_WITH_ITS_WINDOW: ReadonlySet<string> = new Set([
  OfferStatus.ACTIVE,
  OfferStatus.SOLD_OUT,
  OfferStatus.SUSPENDED,
  OfferStatus.PAUSED,
]);

/**
 * The status an offer is judged in. An ACTIVE, SOLD_OUT, PAUSED or SUSPENDED offer
 * whose window has passed is over, whether or not the expiry job has run yet
 * (it runs every few minutes, leaves a SOLD_OUT offer that sold every bag as
 * it is, and never touches a SUSPENDED one), so it is judged as EXPIRED: it
 * may only be ended (cancelled, expired), and goes back on sale only through
 * reactivation, where only an administrator lifts a suspension.
 * A status this table does not know is judged as itself, and `ruleFor`
 * allows it nothing.
 */
export function judgedStatus(status: unknown, windowOpen: boolean): unknown {
  if (!windowOpen && ENDS_WITH_ITS_WINDOW.has(String(status))) {
    return OfferStatus.EXPIRED;
  }
  return status;
}

/**
 * For a stored status outside the enum (a legacy or hand-edited document;
 * the schema refuses one on write): nothing is allowed, rather than
 * whatever a guessed row would allow.
 */
const UNKNOWN_STATUS_RULE: OfferStatusRule = {
  next: new Set<string>(),
  windowMayMove: false,
  reactivatable: false,
  refusal: null,
};

/** The rule for `status`; see `UNKNOWN_STATUS_RULE` for one outside the enum. */
export function ruleFor(status: unknown): OfferStatusRule {
  const known = Object.values(OfferStatus).find(value => value === status);
  return known === undefined ? UNKNOWN_STATUS_RULE : OFFER_STATUS_RULES[known];
}

/**
 * Where an offer stands for `PATCH /offers/:id/reactivate` (new window,
 * counts reset) at `now`, the one judgement that route's guard
 * (`OffersService.assertMayReactivate`) and the merchant's shortcut lists
 * (`repeatableOf`) both read, so the two cannot drift:
 *
 * - `not_reactivatable`: the status machine refuses it, judged
 *   (`judgedStatus`): a draft, or an offer still on sale in its window;
 * - `reserved`: reactivatable, but a customer still holds a reservation on
 *   it (its orders have not ended yet);
 * - `ready`: reactivatable now.
 *
 * Who may reactivate (only an administrator lifts a suspension) is the
 * route's own check, beside this one.
 */
export type ReactivationState = 'not_reactivatable' | 'reserved' | 'ready';

export interface ReactivationRefs {
  status?: unknown;
  availableUntil?: unknown;
  reservedQuantity?: unknown;
}

export function reactivationStateOf(offer: ReactivationRefs, now: Date): ReactivationState {
  if (!ruleFor(judgedStatus(offer.status, windowOpenAt(offer.availableUntil, now))).reactivatable) {
    return 'not_reactivatable';
  }
  if (Number(offer.reservedQuantity ?? 0) > 0) {
    return 'reserved';
  }
  return 'ready';
}

/** The offer fields `onSaleRefusal` and `retotalRefusal` read. */
export interface OfferSaleRefs {
  status?: unknown;
  availableUntil?: unknown;
  totalQuantity?: unknown;
  reservedQuantity?: unknown;
  soldQuantity?: unknown;
}

/**
 * Why an offer cannot be put (back) on sale with its window and a total of
 * `totalQuantity` bags, once the status machine allows the move: its window
 * has passed, or no bag is left for a new customer (the bags reserved or
 * sold take them all). Null when it can. The one rule a status change to
 * ACTIVE judges (`OffersService.assertMayChangeStatus`) and today's bags list
 * Publish by on a cancelled day (`dayActions`).
 */
export function onSaleRefusal(
  offer: OfferSaleRefs,
  availableUntil: unknown = offer.availableUntil,
  totalQuantity: unknown = offer.totalQuantity,
): 'OFFER_WINDOW_PASSED' | 'OFFER_NO_BAGS_LEFT' | null {
  if (!windowStillOpen(availableUntil)) {
    return 'OFFER_WINDOW_PASSED';
  }
  const committed = Number(offer.reservedQuantity ?? 0) + Number(offer.soldQuantity ?? 0);
  return Number(totalQuantity ?? 0) > committed ? null : 'OFFER_NO_BAGS_LEFT';
}

/**
 * Why the total of a listing's offer may not change at all
 * (`OffersService.setListingOfferTotal`), whatever the number: suspended by
 * moderation (only an administrator acts on it), or over (expired, or its
 * window passed: `judgedStatus`). Null when it may; the number itself is
 * judged there (never below the bags reserved or sold).
 */
export function retotalRefusal(
  offer: OfferSaleRefs,
  isAdmin: boolean,
): 'OFFER_SUSPENDED' | 'OFFER_WINDOW_PASSED' | null {
  if (!isAdmin && offer.status === OfferStatus.SUSPENDED) {
    return 'OFFER_SUSPENDED';
  }
  if (judgedStatus(offer.status, windowStillOpen(offer.availableUntil)) === OfferStatus.EXPIRED) {
    return 'OFFER_WINDOW_PASSED';
  }
  return null;
}

/**
 * Why the shop may not pause the offer now (`PATCH /offers/:id/pause`,
 * `OffersService.assertMayPause`): suspended by moderation, over (judged:
 * `judgedStatus`), already paused, or not on sale (only an ACTIVE or
 * SOLD_OUT offer is paused). Null when it may. The one rule that route
 * refuses by and today's bags list Pause sale by (`dayActions`).
 */
export function pauseRefusal(
  offer: OfferSaleRefs,
):
  | 'OFFER_SUSPENDED'
  | 'OFFER_WINDOW_PASSED'
  | 'OFFER_STATE_UNCHANGED'
  | 'OFFER_PAUSE_NOT_ALLOWED'
  | null {
  if (offer.status === OfferStatus.SUSPENDED) {
    return 'OFFER_SUSPENDED';
  }
  const judged = judgedStatus(offer.status, windowStillOpen(offer.availableUntil));
  if (judged === OfferStatus.EXPIRED) {
    return 'OFFER_WINDOW_PASSED';
  }
  if (judged === OfferStatus.PAUSED) {
    return 'OFFER_STATE_UNCHANGED';
  }
  return judged === OfferStatus.ACTIVE || judged === OfferStatus.SOLD_OUT
    ? null
    : 'OFFER_PAUSE_NOT_ALLOWED';
}

/**
 * Why the shop may not resume the offer now, judged on the offer alone
 * (`PATCH /offers/:id/resume`, `OffersService.assertMayResume`): not paused,
 * or paused past its window. Null when it may; the route then judges the
 * shop (approved, trading, not paused). The one rule that route refuses the
 * offer by and today's bags list Resume sale by (`dayActions`).
 */
export function resumeRefusal(
  offer: OfferSaleRefs,
): 'OFFER_NOT_PAUSED' | 'OFFER_WINDOW_PASSED' | null {
  if (offer.status !== OfferStatus.PAUSED) {
    return 'OFFER_NOT_PAUSED';
  }
  return judgedStatus(offer.status, windowStillOpen(offer.availableUntil)) === OfferStatus.PAUSED
    ? null
    : 'OFFER_WINDOW_PASSED';
}
