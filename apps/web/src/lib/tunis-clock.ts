/**
 * The Tunis clock: the calendar day and the time of day at the shops.
 *
 * Every shop is in Tunisia, and the backend reads the windows a merchant sends
 * as Tunisia wall time (`TimezoneUtil.toUTC(value, 'Africa/Tunis')`, Luxon), so
 * the dashboard reads "today" and "now" on that calendar, whatever zone the
 * browser is set to. A merchant whose laptop is on Paris or New York time
 * still publishes for today in Tunis.
 *
 * Nothing here holds a UTC offset: the zone database does (Tunisia has had
 * none of its own changes since 2009, but that is the database's business).
 * Every reading comes from `Intl.DateTimeFormat` parts, never from the
 * formatted string, whose order and separators depend on the runtime's ICU
 * data, and never from `Date`'s local getters, which read the browser's zone.
 *
 * `apps/mobile/src/utils/tunisCalendar.ts` is the same clock on the phone.
 * Every function takes `now` so it can be tested at a fixed instant.
 */

export const TUNIS_TIME_ZONE = 'Africa/Tunis';

const MINUTES_PER_DAY = 24 * 60;

/** Built once: a formatter is costly to make, and this runs per row. */
const PARTS = new Intl.DateTimeFormat('en-US', {
  timeZone: TUNIS_TIME_ZONE,
  calendar: 'gregory',
  numberingSystem: 'latn',
  hourCycle: 'h23',
  year: 'numeric',
  month: 'numeric',
  day: 'numeric',
  hour: 'numeric',
  minute: 'numeric',
});

interface WallClock {
  year: number;
  month: number;
  day: number;
  /** Minutes since midnight, 0 to 1439. */
  minutes: number;
}

function wallClock(instant: Date): WallClock {
  const parts = PARTS.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find(p => p.type === type)?.value);
  // An engine that ignores hourCycle writes midnight as 24.
  const minutes = (part('hour') % 24) * 60 + part('minute');
  return { year: part('year'), month: part('month'), day: part('day'), minutes };
}

const pad = (value: number, width = 2): string => String(value).padStart(width, '0');

/** `YYYY-MM-DD` of a calendar date; `Date.UTC` carries an out-of-range day into the next or previous month. */
function isoDay(year: number, month: number, day: number): string {
  return new Date(Date.UTC(year, month - 1, day)).toISOString().slice(0, 10);
}

const DAY_KEY = /^(\d{4})-(\d{2})-(\d{2})$/u;

/** The calendar day `days` after `day` ("2026-12-31" + 1 = "2027-01-01"); a malformed day comes back unchanged. */
export function addDays(day: string, days: number): string {
  const match = DAY_KEY.exec(day);
  if (match === null) return day;
  return isoDay(Number(match[1]), Number(match[2]), Number(match[3]) + days);
}

/** `HH:MM` for a minute of the day (0 to 1439). */
export function clockTime(minutes: number): string {
  const within = ((Math.trunc(minutes) % MINUTES_PER_DAY) + MINUTES_PER_DAY) % MINUTES_PER_DAY;
  return `${pad(Math.floor(within / 60))}:${pad(within % 60)}`;
}

export interface TunisNow {
  /** The Tunisia calendar date, `YYYY-MM-DD`. */
  day: string;
  /** Minutes since midnight in Tunisia, 0 to 1439. */
  minutes: number;
}

/** The Tunisia calendar date and minute of day at `now`. */
export function tunisNow(now: Date = new Date()): TunisNow {
  const clock = wallClock(now);
  return { day: isoDay(clock.year, clock.month, clock.day), minutes: clock.minutes };
}

/**
 * A Tunisia wall time to send to the API, `YYYY-MM-DDTHH:MM:00` with no offset
 * (the request carries `timezone: 'Africa/Tunis'`, and the server converts).
 *
 * `day` is today or tomorrow on the Tunisia calendar at `now`; `overflow` moves
 * it one more day, for a window that closes at midnight ('00:00' ends the day
 * after the one it starts on). The arithmetic is on the Tunisia date, so a
 * browser already on tomorrow (Tokyo) or still on yesterday (New York) sends
 * the same day.
 */
export function tunisWallTime(
  day: 'today' | 'tomorrow',
  time: string,
  overflow = false,
  now: Date = new Date(),
): string {
  const offset = (day === 'tomorrow' ? 1 : 0) + (overflow ? 1 : 0);
  return `${addDays(tunisNow(now).day, offset)}T${time}:00`;
}

/**
 * The Tunisia wall time of an instant, in the format `tunisWallTime` sends,
 * or null for a missing or unparseable value. Used to compare what the server
 * stored with what was asked for.
 */
export function tunisWallTimeOf(instant: Date | string | null | undefined): string | null {
  if (instant === null || instant === undefined || instant === '') return null;
  const date = instant instanceof Date ? instant : new Date(instant);
  if (!Number.isFinite(date.getTime())) return null;
  const { day, minutes } = tunisNow(date);
  return `${day}T${clockTime(minutes)}:00`;
}
