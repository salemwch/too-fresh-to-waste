/**
 * A day of a big prize season, named on the Tunis calendar.
 *
 * A season runs from 00:00 Tunis on 1 January or 1 July up to, not including,
 * 00:00 Tunis on the next half-year's first day (`packages/shared` season
 * calendar). Its days are Tunis days whatever zone the phone is set to: a
 * season ending `2027-06-30T23:00:00.000Z` ends on 30 June, never "1 July"
 * (the end itself, read in Tunis) and never the phone's own day.
 *
 * Never throws into a render. Hermes built without time zone data throws a
 * RangeError for `timeZone`; the day is then read at a fixed UTC+1 (Tunis has
 * kept no summer time since 2009), by shifting the instant one hour and
 * formatting it in UTC. A language tag Intl rejects falls back to the app's
 * fallback language, never the phone's.
 */

import { SEASON_TIME_ZONE, seasonLastInstant } from '@foodwaste/shared';

import { FALLBACK_LANGUAGE } from '@/i18n/fallbackLanguage';

export type SeasonMonth = 'long' | 'short';

/** Tunis is UTC+1 all year; used only without time zone data. */
const TUNIS_OFFSET_MS = 3_600_000;
const MS_PER_MINUTE = 60_000;

/**
 * English names the day first ("30 June"), as the owner writes it and as
 * Tunisia reads a date; plain `en` is American ("June 30"). French and Arabic
 * keep the app's own tags, so the month reads as on every other screen.
 */
const DATE_LOCALE: Readonly<Record<string, string>> = { en: 'en-GB' };

const dateLocale = (language: string): string => DATE_LOCALE[language] ?? language;

interface DayFormatter {
  format: (at: Date) => string;
}

/** One formatter per language and month width: building one is costly and the screens re-render often. */
const formatters = new Map<string, DayFormatter>();

function buildFormatter(language: string, month: SeasonMonth): DayFormatter {
  const dayMonth: Intl.DateTimeFormatOptions = { day: 'numeric', month };
  const locale = dateLocale(language);
  const fallback = dateLocale(FALLBACK_LANGUAGE);
  const attempts: ReadonlyArray<readonly [string, Intl.DateTimeFormatOptions, (at: Date) => Date]> =
    [
      // Tunis time from the zone database.
      [locale, { ...dayMonth, timeZone: SEASON_TIME_ZONE }, at => at],
      [fallback, { ...dayMonth, timeZone: SEASON_TIME_ZONE }, at => at],
      // No time zone data: a fixed UTC+1, written in UTC.
      [locale, { ...dayMonth, timeZone: 'UTC' }, at => new Date(at.getTime() + TUNIS_OFFSET_MS)],
      [fallback, { ...dayMonth, timeZone: 'UTC' }, at => new Date(at.getTime() + TUNIS_OFFSET_MS)],
    ];
  for (const [tag, options, shift] of attempts) {
    try {
      const format = new Intl.DateTimeFormat(tag, options);
      return { format: at => format.format(shift(at)) };
    } catch {
      // The next, plainer attempt.
    }
  }
  /*
   * Not even UTC: the phone's own zone, with the instant moved so its wall
   * clock reads UTC+1 (off by an hour only across the phone's own summer time
   * change).
   */
  const plain = new Intl.DateTimeFormat(fallback, dayMonth);
  return {
    format: at =>
      plain.format(
        new Date(at.getTime() + TUNIS_OFFSET_MS + at.getTimezoneOffset() * MS_PER_MINUTE),
      ),
  };
}

function formatterFor(language: string, month: SeasonMonth): DayFormatter {
  const key = `${language}|${month}`;
  let formatter = formatters.get(key);
  if (formatter === undefined) {
    formatter = buildFormatter(language, month);
    formatters.set(key, formatter);
  }
  return formatter;
}

const readable = (iso: string | null | undefined): Date | null => {
  if (!iso) return null;
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? null : date;
};

/** The Tunis day holding an instant: "30 June" (long) or "30 Jun" (short). */
export function formatSeasonDay(at: Date, language: string, month: SeasonMonth): string {
  return formatterFor(language, month).format(at);
}

/**
 * The day a season ending at `end` (excluded) closes on: the Tunis day of its
 * last instant. Null when the end is missing or unreadable, so a screen shows
 * no date rather than "Invalid Date".
 */
export function seasonLastDay(
  end: string | null | undefined,
  language: string,
  month: SeasonMonth,
): string | null {
  const last = seasonLastInstant(end || null);
  return last === null ? null : formatSeasonDay(last, language, month);
}

/**
 * A season's first and last day, short ("1 Jan" to "30 Jun"), for "this season
 * ({{start}} to {{end}})". `endsAt` is the season's end, excluded; the last
 * day is the one before it on the Tunis calendar. Null when either date is
 * missing or unreadable.
 */
export function seasonDayRange(
  startsAt: string | null | undefined,
  endsAt: string | null | undefined,
  language: string,
): { start: string; end: string } | null {
  const start = readable(startsAt);
  const end = seasonLastDay(endsAt, language, 'short');
  if (start === null || end === null) return null;
  return { start: formatSeasonDay(start, language, 'short'), end };
}
