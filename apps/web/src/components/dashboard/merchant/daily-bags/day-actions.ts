import { PUBLISH_GATE_ERROR_CODES } from '@foodwaste/shared';

import type { TunisNow } from '@/lib/tunis-clock';
import type { DailyBag } from '@/services/availability.service';

import { minutesOf } from './bag-listing-form-state';

/** Where one Surprise Bag stands today (`DAY_STATES` in the backend's `day-plan.util.ts`). */
export type DayState = DailyBag['state'];

/** The most bags a day may hold (`DailyBagQuantityDto`, `BagDayDto`). */
export const MAX_DAY_QUANTITY = 1000;

/** How the Publish button reads: first time, after a refusal, or a cancelled day back on sale. */
export type PublishKind = 'publish' | 'retry' | 'reopen';

/** One action the server accepts on a bag today (`DailyBagDto.actions`, `DAY_ACTIONS`). */
export type DayAction = DailyBag['actions'][number];

/**
 * The buttons a bag shows today. The day's own decisions (publish, the number,
 * pause and resume) are the server's `actions`, worked out by the rules it
 * applies to each request (`dayActions` in the backend's `day-plan.util.ts`):
 * the card never guesses them from the state. What is left to the card is
 * how a button reads, and the offer's own routes once the day is on sale.
 */
export interface DayActions {
  /** Put today's bags on sale now (`POST .../today/publish`); null when the server refuses it. */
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

/** The offer statuses `PATCH /offers/:id/pause` accepts (`assertMayPause`). */
const PAUSABLE_OFFER = new Set<string>(['active', 'sold_out']);

/** How Publish reads: Retry after a refusal, Put back on sale for a cancelled day. */
function publishKind(state: DayState): PublishKind {
  if (state === 'failed') return 'retry';
  if (state === 'cancelled') return 'reopen';
  return 'publish';
}

/** What `bag` shows today: the server's `actions`, and the offer's routes once on sale. */
export function dayActions(
  bag: Pick<DailyBag, 'state' | 'actions' | 'autoPublish' | 'offer'>,
): DayActions {
  const allows = (action: DayAction) => bag.actions.includes(action);
  const publish = allows('publish') ? publishKind(bag.state) : null;
  // On sale, the offer pauses and resumes on its own routes, by its status.
  const offerStatus = bag.state === 'published' ? bag.offer?.status : undefined;
  return {
    publish,
    // An automatic bag goes on sale by itself: Publish now stays, but small.
    prominent:
      publish === 'publish' &&
      !bag.autoPublish &&
      (bag.state === 'planned' || bag.state === 'adjusted'),
    quantity: allows('quantity'),
    pauseDay: allows('pause'),
    resumeDay: allows('resume'),
    pauseOffer: offerStatus !== undefined && PAUSABLE_OFFER.has(offerStatus),
    resumeOffer: offerStatus === 'paused',
  };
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
 * The refusal codes a day records that the dashboard words itself
 * (`failure.code`): the publish gate's shared list, which the backend holds to
 * what the gate throws, and the two the Surprise Bag publication adds (the
 * owner's account not active, the pickup over before the sale went through;
 * `DailyBagsService`). Any other code reads as the general line.
 */
export const DAY_FAILURE_CODES = Object.freeze([
  ...PUBLISH_GATE_ERROR_CODES,
  'DAILY_BAG_OWNER_INACTIVE',
  'DAILY_BAG_WINDOW_OVER',
] as const);

export type DayFailureCode = (typeof DAY_FAILURE_CODES)[number] | 'other';

/**
 * The line for each refusal. A `Record` over the codes, so a code added to
 * `PUBLISH_GATE_ERROR_CODES` does not compile until it has its copy.
 */
export const DAY_FAILURE_COPY = Object.freeze({
  ESTABLISHMENT_PENDING_APPROVAL: 'failure.ESTABLISHMENT_PENDING_APPROVAL',
  ESTABLISHMENT_SUSPENDED: 'failure.ESTABLISHMENT_SUSPENDED',
  ESTABLISHMENT_REJECTED: 'failure.ESTABLISHMENT_REJECTED',
  ESTABLISHMENT_INACTIVE: 'failure.ESTABLISHMENT_INACTIVE',
  TRIAL_EXPIRED: 'failure.TRIAL_EXPIRED',
  SHOP_PAUSED: 'failure.SHOP_PAUSED',
  SHOP_PUBLISHING_STOPPED: 'failure.SHOP_PUBLISHING_STOPPED',
  DAILY_BAG_OWNER_INACTIVE: 'failure.DAILY_BAG_OWNER_INACTIVE',
  DAILY_BAG_WINDOW_OVER: 'failure.DAILY_BAG_WINDOW_OVER',
  other: 'failure.other',
} as const satisfies Record<DayFailureCode, `failure.${string}`>);

/** The code whose line says why a day was refused. */
export function dayFailureKey(code: string | undefined): DayFailureCode {
  return DAY_FAILURE_CODES.find(known => known === code) ?? 'other';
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
