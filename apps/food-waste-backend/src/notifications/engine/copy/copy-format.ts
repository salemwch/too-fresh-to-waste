import { DateTime } from 'luxon';

import type { AppLocale } from '../../../common/i18n/request-locale';
import { BUSINESS_TIMEZONE } from '../../../common/utils/timezone.util';
import { DATE_LOCALES } from '../../i18n/notification-copy';

import { FSI, PDI } from './graphemes';

/** A value kept in its own direction inside the sentence (an Arabic name in French, a price in Arabic). */
export function isolate(text: string): string {
  return `${FSI}${text}${PDI}`;
}

/** "18:30" on the Tunis clock, Latin digits in every language. */
export function clockOf(instant: Date): string {
  return DateTime.fromJSDate(instant, { zone: BUSINESS_TIMEZONE }).toFormat('HH:mm');
}

/** A day further ahead than this prints its year. */
const DAY_LABEL_NO_YEAR_MS = 30 * 86_400_000;

/**
 * "30 Oct" / "30 oct." / the Tunisian Arabic month, on the Tunis calendar. The
 * year is printed ("30 Dec 2026") when the day is not in the current Tunis
 * year or is more than 30 days after `now`: an offer's window has no upper
 * bound, so its last day can be far off.
 */
export function dayLabelOf(instant: Date, locale: AppLocale, now: Date): string {
  const sameYear =
    DateTime.fromJSDate(instant, { zone: BUSINESS_TIMEZONE }).year ===
    DateTime.fromJSDate(now, { zone: BUSINESS_TIMEZONE }).year;
  const withYear = !sameYear || instant.getTime() - now.getTime() > DAY_LABEL_NO_YEAR_MS;
  return new Intl.DateTimeFormat(DATE_LOCALES[locale], {
    day: 'numeric',
    month: 'short',
    ...(withYear ? { year: 'numeric' } : {}),
    timeZone: BUSINESS_TIMEZONE,
  }).format(instant);
}

/**
 * Whole cents as `formatOfferPrice` prints the amount (`toFixed(2)`), so two
 * prices compare without float noise (899.9899999) and a discount is decided
 * on what the push shows: 1.115 prints "1.11", so it is 111, not 112.
 */
export function centsOf(amount: number): number {
  return Math.round(Number(amount.toFixed(2)) * 100);
}
