import { PUBLISH_GATE_ERROR_CODES, type PublishGateErrorCode } from '@foodwaste/shared';

import type { TunisNow } from '@/lib/tunis-clock';
import type { DailyBag } from '@/services/availability.service';

import { minutesOf } from './bag-listing-form-state';

/** Where one Surprise Bag stands today (`DAY_STATES` in the backend's `day-plan.util.ts`). */
export type DayState = DailyBag['state'];

/** The most bags a day may hold (`DailyBagQuantityDto`, `BagDayDto`). */
export const MAX_DAY_QUANTITY = 1000;

/** How the Publish button reads: first time, after a refusal, or a cancelled day back on sale. */
export type PublishKind = 'publish' | 'retry' | 'reopen';

/**
 * What the shop can do to a bag today, decided from its state the way the API
 * decides (`dayRefusal` in `day-plan.util.ts`): a button shown here is one the
 * server accepts, and one it refuses is not shown.
 */
export interface DayActions {
  /** Put today's bags on sale now (`POST .../today/publish`); null when it cannot. */
  publish: PublishKind | null;
  /** The large button: a bag waiting for the shop's Yes (it asks every day). */
  prominent: boolean;
  /** Change today's number (`PATCH .../today`). */
  quantity: boolean;
  /** Pause the day before it is on sale (`PATCH .../today/pause`). */
  pauseDay: boolean;
  /** Take back today's pause (`PATCH .../today/resume`). */
  resumeDay: boolean;
  /** Pause the day's offer once on sale (`PATCH /offers/:id/pause`). */
  pauseOffer: boolean;
  /** Put the day's paused offer back on sale (`PATCH /offers/:id/resume`). */
  resumeOffer: boolean;
}

const NONE: DayActions = Object.freeze({
  publish: null,
  prominent: false,
  quantity: false,
  pauseDay: false,
  resumeDay: false,
  pauseOffer: false,
  resumeOffer: false,
});

/** Before the bags go on sale: publish, change the number, pause the day. */
const BEFORE_SALE: DayActions = Object.freeze({
  ...NONE,
  publish: 'publish',
  quantity: true,
  pauseDay: true,
});

/**
 * Every state's actions before the offer is read. A `Record` over the state
 * union, so a state the API adds does not compile until it has its row.
 */
const BY_STATE: Readonly<Record<DayState, DayActions>> = Object.freeze({
  planned: BEFORE_SALE,
  adjusted: BEFORE_SALE,
  // Not on the week today: the shop's answer for today still beats the week,
  // so it can publish and set a number. Nothing goes on sale unless it does,
  // so there is nothing to pause.
  not_scheduled: { ...BEFORE_SALE, pauseDay: false },
  // A paused day takes a number and a resume, nothing else.
  paused: { ...NONE, quantity: true, resumeDay: true },
  // Refused: Retry is the same publication, and the day can still change.
  failed: { ...BEFORE_SALE, publish: 'retry' },
  // On sale: only the offer's total changes here; the offer pauses on its own
  // routes (see `dayActions`).
  published: { ...NONE, quantity: true },
  // The shop cancelled the day's offer: the same offer goes back on sale, and
  // its number can change. It has nothing on sale to pause.
  cancelled: { ...NONE, publish: 'reopen', quantity: true },
  ended: NONE,
  switched_off: NONE,
  setup_needed: NONE,
});

/** The offer statuses `PATCH /offers/:id/pause` accepts (`assertMayPause`). */
const PAUSABLE_OFFER = new Set<string>(['active', 'sold_out']);

/** What the shop can do to `bag` today. */
export function dayActions(bag: Pick<DailyBag, 'state' | 'autoPublish' | 'offer'>): DayActions {
  const actions = BY_STATE[bag.state];
  if (bag.state === 'published') {
    // The offer was deleted: the day lets go of it on the next read, and
    // nothing here can act on an offer that is gone.
    if (!bag.offer) return NONE;
    return {
      ...actions,
      pauseOffer: PAUSABLE_OFFER.has(bag.offer.status),
      resumeOffer: bag.offer.status === 'paused',
    };
  }
  // An automatic bag goes on sale by itself: Publish now stays, but small.
  const waiting = (bag.state === 'planned' || bag.state === 'adjusted') && !bag.autoPublish;
  return waiting ? { ...actions, prominent: true } : actions;
}

/**
 * An automatic bag whose sale time has passed today (Tunis): the sweep, every
 * minute, puts its day on sale as soon as it is `planned` or `adjusted`
 * (`sweepStepAt` in the backend's `daily-bag-sweep.util.ts`, from the sale
 * time until the pickup ends, when the day reads `ended`). So a + on a day off
 * the week, or a resume of a paused day, puts it on sale within a minute, with
 * no notice before. A day that is not today's (read before midnight) is not
 * due, nor a sale time that does not parse.
 */
export function saleDue(
  bag: Pick<DailyBag, 'autoPublish' | 'saleTime' | 'date'>,
  now: TunisNow,
): boolean {
  if (!bag.autoPublish || !bag.saleTime || bag.date !== now.day) return false;
  return now.minutes >= minutesOf(bag.saleTime);
}

/**
 * The fewest bags today may hold: once on sale, the bags already booked or
 * collected (the API refuses less, `OFFER_QUANTITY_BELOW_COMMITTED`); never
 * below one.
 */
export function minDayQuantity(bag: Pick<DailyBag, 'offer'>): number {
  const booked = bag.offer ? bag.offer.reservedQuantity + bag.offer.soldQuantity : 0;
  return Math.max(1, booked);
}

/**
 * The refusal codes the dashboard words itself, for a day the API recorded as
 * refused (`failure.code`): the publish gate's shared list, which the backend
 * holds to what the gate throws. Any other code reads as the general line.
 */
export type DayFailureCode = PublishGateErrorCode | 'other';

/** The key of the line that says why a day was refused. */
export function dayFailureKey(code: string | undefined): DayFailureCode {
  return PUBLISH_GATE_ERROR_CODES.find(known => known === code) ?? 'other';
}

/**
 * Each state's badge colours, the merchant offer card's palette
 * (`offer-status.ts`): on sale reads as an active offer, a paused day as a
 * paused one, a refusal as sold out.
 */
export const DAY_STATE_BADGE: Readonly<Record<DayState, string>> = Object.freeze({
  planned: 'bg-slate-100 text-slate-600 border-slate-200',
  adjusted: 'bg-slate-100 text-slate-600 border-slate-200',
  not_scheduled: 'bg-slate-100 text-slate-500 border-slate-200',
  paused: 'bg-primary/10 text-primary-500 border-primary-500/20',
  failed: 'bg-red-50 text-red-600 border-red-200',
  published: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  cancelled: 'bg-slate-100 text-slate-500 border-slate-200',
  ended: 'bg-amber-50 text-amber-700 border-amber-200',
  switched_off: 'bg-slate-100 text-slate-500 border-slate-200',
  setup_needed: 'bg-amber-50 text-amber-700 border-amber-200',
});
