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

/** "30 Oct" / "30 oct." / the Tunisian Arabic month, on the Tunis calendar, no year (within 30 days). */
export function dayLabelOf(instant: Date, locale: AppLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALES[locale], {
    day: 'numeric',
    month: 'short',
    timeZone: BUSINESS_TIMEZONE,
  }).format(instant);
}

/** Whole cents, so two prices compare without float noise (899.9899999). */
export function centsOf(amount: number): number {
  return Math.round(amount * 100);
}
