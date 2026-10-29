/**
 * The Tunis calendar: the day, and the time of day, at the shops.
 *
 * Every shop is in Tunisia, and the backend reads pickup slots and splits
 * Pickup Today from Pickup Tomorrow on this calendar (`PICKUP_TIMEZONE` in
 * `orders/utils/pickup-time.util.ts`), whatever zone the phone is set to.
 *
 * Hermes built without time zone data throws a RangeError for `timeZone`; the
 * readings then fall back to the phone's own zone, which is Tunis time on
 * nearly every phone that uses the app.
 */

export const TUNIS_TIME_ZONE = 'Africa/Tunis';

export const DAY_MS = 86_400_000;

const TUNIS_PARTS: Intl.DateTimeFormatOptions = {
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
  second: 'numeric',
  hourCycle: 'h23',
};

/** Built once: a formatter is costly to make, and this runs for every card. */
const PARTS_FORMAT = ((): Intl.DateTimeFormat | null => {
  try {
    return new Intl.DateTimeFormat('en-GB', { ...TUNIS_PARTS, timeZone: TUNIS_TIME_ZONE });
  } catch {
    return null;
  }
})();

interface WallClock {
  year: number;
  month: number;
  day: number;
  /** Milliseconds since midnight, 0 to DAY_MS - 1. */
  msIntoDay: number;
}

/**
 * The Tunis wall clock at an instant, read as numbers so nothing depends on how
 * a locale lays out a date. The phone's own clock without Tunis time zone data.
 */
function wallClock(date: Date): WallClock | null {
  const ms = date.getTime();
  if (!Number.isFinite(ms)) return null;
  const subSecond = ((ms % 1000) + 1000) % 1000;
  if (PARTS_FORMAT !== null) {
    const parts: Partial<Record<Intl.DateTimeFormatPartTypes, number>> = {};
    try {
      for (const part of PARTS_FORMAT.formatToParts(date)) parts[part.type] = Number(part.value);
    } catch {
      // An engine without formatToParts: the phone's clock below.
    }
    const { year, month, day, hour, minute, second } = parts;
    if (
      year !== undefined &&
      month !== undefined &&
      day !== undefined &&
      hour !== undefined &&
      minute !== undefined &&
      second !== undefined
    ) {
      // An engine that ignores hourCycle writes midnight as 24.
      const msIntoDay = (((hour % 24) * 60 + minute) * 60 + second) * 1000 + subSecond;
      return { year, month, day, msIntoDay };
    }
  }
  return {
    year: date.getFullYear(),
    month: date.getMonth() + 1,
    day: date.getDate(),
    msIntoDay:
      ((date.getHours() * 60 + date.getMinutes()) * 60 + date.getSeconds()) * 1000 + subSecond,
  };
}

const pad = (value: number, width: number): string => String(value).padStart(width, '0');

/**
 * "2026-10-29" for the Tunis day the instant falls on, or null for an invalid
 * date. Day keys compare in calendar order as plain strings.
 */
export function tunisDay(date: Date): string | null {
  const clock = wallClock(date);
  if (clock === null) return null;
  return `${pad(clock.year, 4)}-${pad(clock.month, 2)}-${pad(clock.day, 2)}`;
}

/** Milliseconds since midnight in Tunis at the instant, or null for an invalid date. */
export function tunisMsIntoDay(date: Date): number | null {
  return wallClock(date)?.msIntoDay ?? null;
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** The day key `days` after `day` ("2026-10-31" + 1 = "2026-11-01"); a malformed key comes back unchanged. */
export function addDays(day: string, days: number): string {
  const match = DAY_KEY.exec(day);
  if (match === null) return day;
  const [, year, month, date] = match;
  return new Date(Date.UTC(Number(year), Number(month) - 1, Number(date) + days))
    .toISOString()
    .slice(0, 10);
}
