/**
 * Which day an offer's collection falls on, Tunis time.
 *
 * One rule for every place that names the day - the offer card, the offer
 * details and checkout - so a card can never say "today" on an offer that Home
 * files under Pickup Tomorrow. It is the backend's split
 * (`OffersService.getPickupTodayOffers` / `getPickupTomorrowOffers`), in days:
 *
 * - a window that starts after today is tomorrow's, or a later date's;
 * - a window that ended before today is dated by its end (an expired
 *   favourite shows the day it ended, not "today");
 * - anything else touches today.
 *
 * The answer depends only on the day, never on the hour, so it takes today's
 * key (`useTunisToday`) rather than a clock: a screen open across midnight
 * re-renders with the new key, and the card that said "Tomorrow" says "Today".
 * A merchant can schedule an offer any day ahead (create-offer.dto.ts bounds
 * only the past), so anything beyond tomorrow is a date.
 */

import { FALLBACK_LANGUAGE } from '@/i18n/fallbackLanguage';

import { TUNIS_TIME_ZONE, addDays, tunisDay } from './tunisCalendar';

export type PickupDay = { kind: 'today' } | { kind: 'tomorrow' } | { kind: 'date'; date: Date };

const TODAY: PickupDay = Object.freeze({ kind: 'today' });
const TOMORROW: PickupDay = Object.freeze({ kind: 'tomorrow' });

const parse = (iso: string | null | undefined): Date | null => {
  if (iso == null || iso === '') return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** Today, tomorrow or the date of one instant, against today's key ("2026-10-29"). */
export function relativeDay(instant: Date, today: string): PickupDay {
  const day = tunisDay(instant);
  if (day === null || day === today) return TODAY;
  if (day === addDays(today, 1)) return TOMORROW;
  return { kind: 'date', date: instant };
}

/**
 * The pickup day of a window, against today's key. A missing or unparseable
 * start reads as today, as every label did before this helper: the window is
 * still shown, and "today" is the day the lists are built around.
 */
export function pickupDay(
  availableFrom: string | null | undefined,
  availableUntil: string | null | undefined,
  today: string,
): PickupDay {
  const from = parse(availableFrom);
  if (from === null) return TODAY;
  const fromDay = tunisDay(from);
  if (fromDay !== null && fromDay > today) return relativeDay(from, today);

  const until = parse(availableUntil);
  const untilDay = until === null ? null : tunisDay(until);
  if (until !== null && untilDay !== null && untilDay < today) return { kind: 'date', date: until };
  return TODAY;
}

/**
 * "31 Oct" in the reader's language, on the Tunis calendar, with the year when
 * it is not this year's ("12 Aug 2025" in an order from last year).
 *
 * Never throws into a render: Intl without time zone data falls back to the
 * phone's own zone (off by a day at most, around midnight), and a language tag
 * Intl rejects falls back to the app's fallback language - never the phone's.
 */
export function pickupDateLabel(date: Date, language: string, today: string): string {
  const options: Intl.DateTimeFormatOptions = {
    day: 'numeric',
    month: 'short',
    ...(tunisDay(date)?.slice(0, 4) === today.slice(0, 4) ? {} : { year: 'numeric' }),
  };
  const inTunis: Intl.DateTimeFormatOptions = { ...options, timeZone: TUNIS_TIME_ZONE };
  for (const [locale, format] of [
    [language, inTunis],
    [FALLBACK_LANGUAGE, inTunis],
    [language, options],
  ] as const) {
    try {
      return date.toLocaleDateString(locale, format);
    } catch {
      // The next, plainer attempt.
    }
  }
  return date.toLocaleDateString(FALLBACK_LANGUAGE, options);
}
