import { apiErrorCode } from '@foodwaste/shared';

import {
  deriveUntilFromOffer,
  untilTooSoon,
} from '@/components/dashboard/merchant/reactivate-window';
import { responseStatus } from '@/lib/http-failure';
import type { FailureCopy } from '@/lib/use-failure-copy';
import {
  TUNIS_TIME_ZONE,
  clockTime,
  tunisNow,
  tunisWallTime,
  tunisWallTimeOf,
} from '@/lib/tunis-clock';
import type { OfferShortcut, OfferWindowReadback, ReactivateOfferPayload } from '@/types/dashboard';

/**
 * "Repeat yesterday": the rows of the dialog, and how one row is published.
 *
 * Each selected offer goes to the existing `PATCH /offers/:id/reactivate`, one
 * call at a time, from the browser (no batch endpoint: one write path). Each
 * row keeps its own quantity and window. A call whose answer was lost is never
 * sent again blindly: the offer is read back, and it counts as published only
 * when it is on sale with the window that was asked for.
 */

/** The bounds `ReactivateOfferDto.totalQuantity` takes. */
export const REPEAT_MIN_QUANTITY = 1;
export const REPEAT_MAX_QUANTITY = 1000;

/**
 * Why a row was not sent at all: its closing time is too close (or passed) at
 * the moment it would have left, or its quantity is empty. The row says so
 * next to the field to change.
 */
type NotSentReason = 'untilTooSoon' | 'quantity';

export type RowState =
  | { kind: 'idle' }
  | { kind: 'publishing' }
  | { kind: 'published' }
  /**
   * `failure` is the refusal as the page shows it (the server's words and
   * reference, `useFailureCopy`); null for a row never sent (`notSent`).
   */
  | { kind: 'failed'; failure: FailureCopy | null; notSent?: NotSentReason };

export interface RepeatRow {
  offer: OfferShortcut;
  /** Only a `yes` row can be ticked. */
  selectable: boolean;
  selected: boolean;
  /** null while the field is empty (being retyped): that row cannot be sent. */
  quantity: number | null;
  /** The closing time today, `HH:MM` on the picker's grid ('00:00' = midnight). */
  until: string;
  state: RowState;
  /** Its window from yesterday is still open now (sold out early, say): not ticked. */
  windowOpen: boolean;
  /** Published through its Edit (the single dialog), with that dialog's own window. */
  editedElsewhere?: boolean;
}

export function clampQuantity(value: number): number {
  if (!Number.isFinite(value)) return REPEAT_MIN_QUANTITY;
  return Math.min(REPEAT_MAX_QUANTITY, Math.max(REPEAT_MIN_QUANTITY, Math.trunc(value)));
}

/** The field's text as a quantity: null while it is empty or not a number. */
export function parseQuantity(text: string): number | null {
  const value = parseInt(text, 10);
  return Number.isFinite(value) ? value : null;
}

/**
 * The rows as the dialog opens on them. Every `yes` row is ticked except a
 * cancelled one, which stays selectable: the merchant may have stopped making
 * it (Decisions 2026-11-08), and one whose window is still open now (sold out
 * inside a window that started yesterday), which stays selectable too. A row
 * on sale or still being collected cannot be ticked at all.
 */
export function initialRows(yesterday: readonly OfferShortcut[], now: Date): RepeatRow[] {
  return yesterday.map(offer => {
    const selectable = offer.repeatable === 'yes';
    const windowOpen = Date.parse(offer.availableUntil) > now.getTime();
    return {
      offer,
      selectable,
      selected: selectable && offer.status !== 'cancelled' && !windowOpen,
      windowOpen,
      quantity: clampQuantity(offer.totalQuantity),
      until: deriveUntilFromOffer(offer, now),
      state: { kind: 'idle' },
    };
  });
}

/**
 * The request for one row at `instant`, the moment it is sent: on sale from
 * that instant (sent as the instant itself), its slot starting at the Tunisia
 * time of it, closing at the row's Tunisia wall time today. No price: the
 * offer keeps its own.
 */
function repeatPayload(
  row: Pick<RepeatRow, 'until'> & { quantity: number },
  instant: Date,
): ReactivateOfferPayload {
  return {
    availableFrom: instant.toISOString(),
    availableUntil: tunisWallTime('today', row.until, row.until === '00:00', instant),
    pickupTimeSlots: [{ startTime: clockTime(tunisNow(instant).minutes), endTime: row.until }],
    totalQuantity: clampQuantity(row.quantity),
    timezone: TUNIS_TIME_ZONE,
    isPickupToday: true,
  };
}

export interface PublishDeps {
  reactivate: (offerId: string, payload: ReactivateOfferPayload) => Promise<unknown>;
  /** `GET /offers/:id`, the offer as stored now. */
  readBack: (offerId: string) => Promise<OfferWindowReadback>;
  /** Ask for the shortcuts again (the dialog shows its own snapshot meanwhile). */
  refreshShortcuts: () => void;
  /** The refusal as the page shows it: `useFailureCopy` with the page's fallback. */
  describeFailure: (error: unknown) => FailureCopy;
  now?: () => Date;
}

/**
 * Whether the request may have gone through although the answer says nothing
 * certain: no answer at all (a timeout, a dropped connection), or the server
 * refusing because the offer is no longer one it can reactivate, which is
 * what a first call that did land would cause.
 */
function mayHaveLanded(error: unknown): boolean {
  return responseStatus(error) === undefined || apiErrorCode(error) === 'OFFER_CANNOT_REACTIVATE';
}

/**
 * What a read-back must hold for a lost answer to count as published: the
 * window that was asked for, and on sale, or already sold out (the answer was
 * lost, then the last bag went).
 */
const PUBLISHED_STATUSES: ReadonlySet<string> = new Set(['active', 'sold_out']);

/** Publishes one row, and settles what happened to it. Never throws. */
export async function publishRow(row: RepeatRow, deps: PublishDeps): Promise<RowState> {
  const instant = (deps.now ?? (() => new Date()))();
  if (row.quantity === null) return { kind: 'failed', failure: null, notSent: 'quantity' };
  // The dialog may have stayed open until the row's closing time is too close.
  if (untilTooSoon(row.until, instant)) {
    return { kind: 'failed', failure: null, notSent: 'untilTooSoon' };
  }
  const payload = repeatPayload({ until: row.until, quantity: row.quantity }, instant);
  try {
    await deps.reactivate(row.offer.id, payload);
    return { kind: 'published' };
  } catch (error) {
    if (!mayHaveLanded(error)) {
      return { kind: 'failed', failure: deps.describeFailure(error) };
    }
    deps.refreshShortcuts();
    try {
      const stored = await deps.readBack(row.offer.id);
      if (
        PUBLISHED_STATUSES.has(stored.status) &&
        tunisWallTimeOf(stored.availableUntil) === payload.availableUntil
      ) {
        return { kind: 'published' };
      }
    } catch {
      // Nothing read back: unknown, so it stays failed and can be retried.
    }
    return { kind: 'failed', failure: deps.describeFailure(error) };
  }
}

/**
 * The rows a click publishes: every ticked row not on sale yet, the failed
 * ones (Retry) and any ticked since, never one already published.
 */
export function rowsToPublish(rows: readonly RepeatRow[]): RepeatRow[] {
  return rows.filter(r => r.selected && (r.state.kind === 'idle' || r.state.kind === 'failed'));
}

/** Whether a row cannot be sent as it stands: no quantity, or a closing time too close. */
export function rowBlocked(row: RepeatRow, now: Date): boolean {
  return row.quantity === null || untilTooSoon(row.until, now);
}
