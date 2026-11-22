/**
 * The day voting closes, for "Voting open until 30 June".
 *
 * A season ends at 00:00 Tunis on the next half-year's first day, and that
 * instant is not part of it (`packages/shared` season calendar). The day to
 * name is the one holding the season's last instant, read on the Tunis
 * calendar: `2027-06-30T23:00:00.000Z` (1 July, 00:00 in Tunis) is "30 June",
 * never "1 July" and never the phone's own day.
 *
 * Never throws into a render. Hermes built without time zone data throws a
 * RangeError for `timeZone`; the date is then read in the phone's own zone,
 * which is Tunis time on nearly every phone that uses the app (the same
 * fallback as `utils/tunisCalendar.ts`). A language tag Intl rejects falls back
 * to the app's fallback language, never the phone's.
 */

import { SEASON_TIME_ZONE, seasonLastInstant } from '@foodwaste/shared';

import { FALLBACK_LANGUAGE } from '@/i18n/fallbackLanguage';

const DAY_MONTH: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'long' };
const DAY_MONTH_IN_TUNIS: Intl.DateTimeFormatOptions = { ...DAY_MONTH, timeZone: SEASON_TIME_ZONE };

/**
 * English names the day first ("30 June"), as the owner writes it and as
 * Tunisia reads a date; plain `en` is American ("June 30"). French and Arabic
 * keep the app's own tags, so the month reads as on every other screen.
 */
const DATE_LOCALE: Readonly<Record<string, string>> = { en: 'en-GB' };

const dateLocale = (language: string): string => DATE_LOCALE[language] ?? language;

/** One formatter per language: building one is costly and the card re-renders often. */
const formatters = new Map<string, Intl.DateTimeFormat>();

function buildFormatter(language: string): Intl.DateTimeFormat {
  const locale = dateLocale(language);
  const fallback = dateLocale(FALLBACK_LANGUAGE);
  for (const [tag, options] of [
    [locale, DAY_MONTH_IN_TUNIS],
    [fallback, DAY_MONTH_IN_TUNIS],
    [locale, DAY_MONTH],
  ] as const) {
    try {
      return new Intl.DateTimeFormat(tag, options);
    } catch {
      // The next, plainer attempt.
    }
  }
  return new Intl.DateTimeFormat(fallback, DAY_MONTH);
}

function formatterFor(language: string): Intl.DateTimeFormat {
  let formatter = formatters.get(language);
  if (formatter === undefined) {
    formatter = buildFormatter(language);
    formatters.set(language, formatter);
  }
  return formatter;
}

/**
 * "30 June" (en), "30 juin" (fr), "30 يونيو" (ar) for a season ending at
 * `cycleEndDate`; null when the end is missing or unreadable, so the card shows
 * no date rather than "Invalid Date".
 */
export function votingOpenUntilDay(
  cycleEndDate: string | null | undefined,
  language: string,
): string | null {
  const lastInstant = seasonLastInstant(cycleEndDate);
  if (lastInstant === null) return null;
  return formatterFor(language).format(lastInstant);
}
