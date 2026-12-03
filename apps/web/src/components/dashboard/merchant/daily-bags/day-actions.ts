import { DAY_FAILURE_CODES, type DayFailureCode } from '@foodwaste/shared';

import type { TunisNow } from '@/lib/tunis-clock';
import type { DailyBag } from '@/services/availability.service';
import type { ShopOrdersState } from '@/types/dashboard';

import { minutesOf } from './bag-listing-form-state';

/** Where one Surprise Bag stands today (`DAY_STATES` in the backend's `day-plan.util.ts`). */
export type DayState = DailyBag['state'];

/** The most bags a day may hold (`DailyBagQuantityDto`, `BagDayDto`). */
export const MAX_DAY_QUANTITY = 1000;

/** How the Publish button reads: first time, after a refusal, or a cancelled day back on sale. */
export type PublishKind = 'publish' | 'retry' | 'reopen';

/** One action the server accepts on a bag today (`DailyBagDto.actions`, `DAILY_BAG_ACTIONS`). */
export type DayAction = DailyBag['actions'][number];

/**
 * The buttons a bag shows today: the server's `actions`, worked out by the
 * rules it applies to each request (`dayActions` in the backend's
 * `day-plan.util.ts`), the day's own and its offer's (Pause and Resume sale,
 * by the offer routes' own rule). The card never guesses them from the state;
 * what is left to it is how a button reads, and the shop's own check on
 * Resume sale, which the bag's `actions` leave to `ordersState`.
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

/** How Publish reads: Retry after a refusal, Put back on sale for a cancelled day. */
function publishKind(state: DayState): PublishKind {
  if (state === 'failed') return 'retry';
  if (state === 'cancelled') return 'reopen';
  return 'publish';
}

/**
 * Whether the shop's own check lets a paused sale resume
 * (`PATCH /offers/:id/resume` asks `assertCanPublish`: the platform lets the
 * shop trade, and the shop has not paused its orders). Not `canResume`, which
 * is about the shop's own pause and is false for a shop taking orders. A shop
 * read without its `ordersState` (an API older than the dashboard) leaves it
 * to the route, which still refuses with its reason.
 */
export function shopMayResumeSale(state: ShopOrdersState | undefined): boolean {
  return state === undefined || (state.block === null && !state.paused);
}

/** What `bag` shows today, in a shop whose own check allows a resumed sale or not. */
export function dayActions(
  bag: Pick<DailyBag, 'state' | 'actions' | 'autoPublish'>,
  shopAllowsResume: boolean,
): DayActions {
  const allows = (action: DayAction) => bag.actions.includes(action);
  const publish = allows('publish') ? publishKind(bag.state) : null;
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
    pauseOffer: allows('pauseSale'),
    resumeOffer: allows('resumeSale') && shopAllowsResume,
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
 * The line for each code a day records on its `failure` (the shared
 * `DAY_FAILURE_CODES`), and `other` for a code this build does not know. A
 * `Record` over the codes, so a code added to the shared list does not
 * compile until it has its copy.
 */
export const DAY_FAILURE_COPY = Object.freeze({
  ESTABLISHMENT_PENDING_APPROVAL: 'failure.ESTABLISHMENT_PENDING_APPROVAL',
  ESTABLISHMENT_SUSPENDED: 'failure.ESTABLISHMENT_SUSPENDED',
  ESTABLISHMENT_REJECTED: 'failure.ESTABLISHMENT_REJECTED',
  ESTABLISHMENT_INACTIVE: 'failure.ESTABLISHMENT_INACTIVE',
  TRIAL_EXPIRED: 'failure.TRIAL_EXPIRED',
  SHOP_PAUSED: 'failure.SHOP_PAUSED',
  SHOP_PUBLISHING_STOPPED: 'failure.SHOP_PUBLISHING_STOPPED',
  DAILY_BAG_WINDOW_OVER: 'failure.DAILY_BAG_WINDOW_OVER',
  DAILY_BAG_OWNER_INACTIVE: 'failure.DAILY_BAG_OWNER_INACTIVE',
  DAILY_BAG_PUBLISH_FAILED: 'failure.DAILY_BAG_PUBLISH_FAILED',
  other: 'failure.other',
} as const satisfies Record<DayFailureCode | 'other', `failure.${string}`>);

/** The code whose line says why a day was refused. */
export function dayFailureKey(code: string | undefined): DayFailureCode | 'other' {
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
