/**
 * Which day an offer's collection falls on, Tunis time.
 *
 * One rule for every place that names the day - the offer card, the offer
 * details and checkout - so a card can never say "today" on an offer that Home
 * files under Pickup Tomorrow. It matches the backend's split
 * (`OffersService.getPickupTodayOffers` / `getPickupTomorrowOffers`): an offer
 * whose window starts after today ends, and by tomorrow's end, is tomorrow's;
 * one whose window is open today is today's.
 *
 * The day is the Tunis day of the moment the window is nearest to now: its
 * start while it has not opened, now while it is open, its end once it has
 * closed (an expired favourite shows the day it ended, not "today"). Anything
 * that is neither today nor tomorrow is a date: a merchant can schedule an
 * offer any day ahead (create-offer.dto.ts bounds only the past).
 */

export const TUNIS_TIME_ZONE = 'Africa/Tunis';

const DAY_MS = 86_400_000;

export type PickupDay = { kind: 'today' } | { kind: 'tomorrow' } | { kind: 'date'; date: Date };

const TODAY: PickupDay = Object.freeze({ kind: 'today' });
const TOMORROW: PickupDay = Object.freeze({ kind: 'tomorrow' });

const parse = (iso: string | null | undefined): Date | null => {
  if (iso == null || iso === '') return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** "2026-10-29" for the Tunis day the instant falls on, or null when Intl cannot say. */
function tunisDay(date: Date): string | null {
  try {
    return date.toLocaleDateString('en-CA', { timeZone: TUNIS_TIME_ZONE });
  } catch {
    // Hermes without time zone data throws a RangeError for `timeZone`.
    return null;
  }
}

/**
 * The pickup day of a window. A missing or unparseable start reads as today,
 * as every label did before this helper: the window is still shown, and
 * "today" is the day the lists are built around.
 */
export function pickupDay(
  availableFrom: string | null | undefined,
  availableUntil: string | null | undefined,
  now: Date = new Date(),
): PickupDay {
  const from = parse(availableFrom);
  if (from === null) return TODAY;
  const until = parse(availableUntil);

  let anchor = now;
  if (from.getTime() > now.getTime()) anchor = from;
  else if (until !== null && until.getTime() < now.getTime()) anchor = until;

  const day = tunisDay(anchor);
  if (day === null) return TODAY;
  if (day === tunisDay(now)) return TODAY;
  if (day === tunisDay(new Date(now.getTime() + DAY_MS))) return TOMORROW;
  return { kind: 'date', date: anchor };
}

/**
 * "31 Oct" in the reader's language, on the Tunis calendar. Falls back to the
 * phone's own zone when Intl has no time zone data, which can only be off by a
 * day around midnight.
 */
export function pickupDateLabel(date: Date, language: string): string {
  const options: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
  try {
    return date.toLocaleDateString(language, { ...options, timeZone: TUNIS_TIME_ZONE });
  } catch {
    return date.toLocaleDateString(language, options);
  }
}
