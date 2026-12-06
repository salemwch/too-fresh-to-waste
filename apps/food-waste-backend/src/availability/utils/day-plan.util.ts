import { OfferStatus } from '@foodwaste/shared';
import { DateTime } from 'luxon';

import type { ErrorCode } from '../../common/errors';
import { BUSINESS_TIMEZONE } from '../../common/utils/timezone.util';
import {
  onSaleRefusal,
  pauseRefusal,
  resumeRefusal,
  retotalRefusal,
  type OfferSaleRefs,
} from '../../offers/utils/offer-status-machine.util';
import { pickupMinutes } from '../../offers/utils/pickup-time.util';
import {
  WEEKDAYS,
  missingSetup,
  setupRefusal,
  type BagListingSetup,
  type BagListingStatus,
  type Weekday,
} from './bag-listing-setup.util';

/**
 * Where one Surprise Bag stands today (`.claude/work/merchant-daily-availability.md`,
 * One bag, one day). Derived on every read from the listing, the day's record
 * and the clock; never stored.
 */
export const DAY_STATES = [
  'planned',
  'adjusted',
  'not_scheduled',
  'paused',
  'failed',
  'published',
  'cancelled',
  'ended',
  'switched_off',
  'setup_needed',
] as const;

export type DayState = (typeof DAY_STATES)[number];

/** What the shop can do to today's bags. */
export const DAY_ACTIONS = ['publish', 'quantity', 'pause', 'resume'] as const;

export type DayAction = (typeof DAY_ACTIONS)[number];

/**
 * What the shop can do to the offer its bags went on sale as, on the offer's
 * own routes: Pause sale (`PATCH /offers/:id/pause`) and Resume sale
 * (`PATCH /offers/:id/resume`).
 */
export const DAY_OFFER_ACTIONS = ['pauseSale', 'resumeSale'] as const;

export type DayOfferAction = (typeof DAY_OFFER_ACTIONS)[number];

/** Every action today's bags list (`DailyBagDto.actions`): the day's, then its offer's. */
export const DAILY_BAG_ACTIONS = [...DAY_ACTIONS, ...DAY_OFFER_ACTIONS] as const;

export type DailyBagAction = (typeof DAILY_BAG_ACTIONS)[number];

/** A moment as a shop's day counts it: the Tunis calendar day, its weekday, and the minute of that day. */
export interface ShopMoment {
  date: string;
  weekday: Weekday;
  minute: number;
}

/** The listing fields a day's plan reads. */
export interface DayPlanListing extends BagListingSetup {
  status: BagListingStatus;
  pickupWindow?: { start: string; end: string } | null;
  weekly?: Partial<Record<Weekday, { enabled: boolean; quantity: number } | null>> | null;
}

/** The day's record fields a plan reads; null when the shop has not acted on the day. */
export interface DayRecord {
  quantity?: number | null;
  skipped?: boolean | null;
  offerId?: unknown;
  failure?: { code: string } | null;
}

/**
 * The day's live offer as read: its status (the plan), its window and counts
 * (`dayActions`). Null when the day has none, or it is gone (deleted without
 * letting go of its day): the day is then not on sale.
 */
export type DayOfferRefs = OfferSaleRefs;

export interface DayPlan {
  state: DayState;
  /** Today's quantity if set, otherwise the week's for this weekday; null with no week yet. */
  quantity: number | null;
  /** The pickup has ended today: nothing more changes, on sale or not. */
  pickupOver: boolean;
}

/** @throws RangeError for an invalid date: no day is guessed */
export function shopMoment(at: Date): ShopMoment {
  const local = DateTime.fromJSDate(at, { zone: BUSINESS_TIMEZONE });
  const weekday = WEEKDAYS[local.weekday - 1];
  if (!local.isValid || weekday === undefined) {
    throw new RangeError(`Not a date: ${String(at)}`);
  }
  return { date: local.toFormat('yyyy-MM-dd'), weekday, minute: local.hour * 60 + local.minute };
}

/**
 * When the pickup of `date` (a Tunis day) ends: the offer's `availableUntil`.
 * An end of 00:00 is that night's midnight (`pickupMinutes`).
 */
export function pickupEndsAt(date: string, pickupWindow: { start: string; end: string }): Date {
  const end = pickupMinutes(pickupWindow.start, pickupWindow.end).end;
  const day = DateTime.fromISO(date, { zone: BUSINESS_TIMEZONE });
  const ends =
    end >= 24 * 60
      ? day.plus({ days: 1 })
      : day.set({ hour: Math.floor(end / 60), minute: end % 60 });
  return ends.toJSDate();
}

/**
 * Today's plan for a bag. The first that applies wins: on sale, or
 * cancelled (the offer now speaks for the day, `offer` its live offer as
 * read); pickup over; switched off; setup missing (the value promise
 * included); paused for the day; refused; today's quantity; the week's.
 *
 * A day whose offer is gone (`offer` null with an `offerId`) is not on sale:
 * a deletion lets go of the day, and the shop may publish a replacement.
 */
export function dayPlan(
  listing: DayPlanListing,
  day: DayRecord | null,
  now: ShopMoment,
  offer: DayOfferRefs | null,
): DayPlan {
  const weekDay = listing.weekly?.[now.weekday] ?? null;
  const quantity = day?.quantity ?? weekDay?.quantity ?? null;
  const window = listing.pickupWindow;
  const pickupOver = window ? now.minute >= pickupMinutes(window.start, window.end).end : false;
  const state = dayState(listing, day, offer, weekDay?.enabled === true, pickupOver);
  return { state, quantity, pickupOver };
}

function dayState(
  listing: DayPlanListing,
  day: DayRecord | null,
  offer: DayOfferRefs | null,
  scheduled: boolean,
  pickupOver: boolean,
): DayState {
  if (day?.offerId && offer) {
    return offer.status === OfferStatus.CANCELLED ? 'cancelled' : 'published';
  }
  if (pickupOver) {
    return 'ended';
  }
  if (listing.status === 'inactive') {
    return 'switched_off';
  }
  if (listing.status !== 'active' || missingSetup(listing).length > 0) {
    return 'setup_needed';
  }
  if (day?.skipped) {
    return 'paused';
  }
  if (day?.failure) {
    return 'failed';
  }
  if (day?.quantity !== undefined && day.quantity !== null) {
    return 'adjusted';
  }
  return scheduled ? 'planned' : 'not_scheduled';
}

/**
 * Why `action` cannot be done to today's bags, as the code the shop is told;
 * null when it can. Nothing changes once the pickup has ended. Before the
 * bags go on sale the shop may publish them, change today's quantity and
 * pause the day; a paused day takes a quantity and a resume, nothing else.
 * A day not scheduled can still be published: the shop's answer for today
 * beats its week. On sale, only today's quantity changes here (the offer's
 * total); the offer pauses and resumes on its own routes. Cancelled, the
 * shop may put the same offer back on sale and change its number; it has
 * nothing on sale to pause or resume.
 */
export function dayRefusal(
  action: DayAction,
  plan: DayPlan,
  listing: BagListingSetup,
): ErrorCode | null {
  if (plan.pickupOver) {
    return 'DAILY_BAG_WINDOW_OVER';
  }
  if (plan.state === 'published') {
    return action === 'quantity' ? null : 'DAILY_BAG_ALREADY_PUBLISHED';
  }
  if (plan.state === 'cancelled') {
    return action === 'pause' || action === 'resume' ? 'DAILY_BAG_CANCELLED' : null;
  }
  if (plan.state === 'setup_needed') {
    return setupRefusal(listing) ?? 'DAILY_BAG_SETUP_NEEDED';
  }
  if (plan.state === 'switched_off') {
    return 'DAILY_BAG_SWITCHED_OFF';
  }
  if (action === 'resume') {
    return plan.state === 'paused' ? null : 'DAILY_BAG_STATE_UNCHANGED';
  }
  if (plan.state !== 'paused' || action === 'quantity') {
    return null;
  }
  return action === 'pause' ? 'DAILY_BAG_STATE_UNCHANGED' : 'DAILY_BAG_PAUSED_TODAY';
}

/**
 * Why the day's offer refuses `action` itself, as the offer's own routes
 * answer it; null when it does not, or when the day has no live offer. Today's
 * number of an offer under moderation or over never changes
 * (`retotalRefusal`); a cancelled offer goes back on sale only in its window
 * with a bag left (`onSaleRefusal`).
 */
export function dayOfferRefusal(action: DayAction, offer: DayOfferRefs | null): ErrorCode | null {
  if (offer === null) {
    return null;
  }
  if (action === 'quantity') {
    return retotalRefusal(offer, false);
  }
  if (action === 'publish' && offer.status === OfferStatus.CANCELLED) {
    return onSaleRefusal(offer);
  }
  return null;
}

/**
 * Why the offer's own route refuses `action` on the day's offer now, by the
 * rule that route refuses by (`pauseRefusal`, `resumeRefusal`); with no live
 * offer there is nothing to pause or resume (OFFER_NOT_FOUND).
 */
export function saleRefusal(action: DayOfferAction, offer: DayOfferRefs | null): ErrorCode | null {
  if (offer === null) {
    return 'OFFER_NOT_FOUND';
  }
  return action === 'pauseSale' ? pauseRefusal(offer) : resumeRefusal(offer);
}

/**
 * What the shop may do to today's bags now, in `DAILY_BAG_ACTIONS` order:
 * each day action neither the day (`dayRefusal`) nor its offer
 * (`dayOfferRefusal`) refuses, then each action on the offer its route
 * accepts (`saleRefusal`). Read at the time of the answer; the shop's own
 * state (approval, pause, a stop) is judged when it publishes or resumes
 * (`GET /establishments/my-establishment` says it, `ordersState`), and a
 * publication's refusal then is recorded on the day (`failed`).
 *
 * One exception: while the shop is held for its owner's account (`held`,
 * `Establishment.ownerHold`) nothing it does puts its bags on sale, so the
 * actions that would (`ON_SALE_ACTIONS`: Publish, or Retry on a failed day,
 * and resuming the offer) are not offered; they come back once the hold
 * lifts.
 */
export function dayActions(
  plan: DayPlan,
  listing: BagListingSetup,
  offer: DayOfferRefs | null,
  held = false,
): DailyBagAction[] {
  return [
    ...DAY_ACTIONS.filter(
      action =>
        dayRefusal(action, plan, listing) === null && dayOfferRefusal(action, offer) === null,
    ),
    ...DAY_OFFER_ACTIONS.filter(action => saleRefusal(action, offer) === null),
  ].filter(action => !held || !ON_SALE_ACTIONS.has(action));
}

/** The actions that put today's bags on sale, none offered while the shop is held for its owner. */
const ON_SALE_ACTIONS: ReadonlySet<DailyBagAction> = new Set<DailyBagAction>([
  'publish',
  'resumeSale',
]);
