import type { EmailLocale } from './locale';

/** The product's business time zone: every time in an email is read in Tunis. */
const EMAIL_TIME_ZONE = 'Africa/Tunis';

/** Arabic keeps Latin digits, as the apps write them. */
const DATE_LOCALE: Readonly<Record<EmailLocale, string>> = {
  en: 'en-GB',
  fr: 'fr-FR',
  ar: 'ar-TN-u-nu-latn',
};

/** `at` as a reader of `locale` writes a date and time, in Tunis, on a 24-hour clock. */
export function formatEmailDateTime(at: Date, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    timeZone: EMAIL_TIME_ZONE,
    dateStyle: 'long',
    timeStyle: 'short',
    hourCycle: 'h23',
  }).format(at);
}

/** The day of `at` in Tunis, as a reader of `locale` writes a date. */
export function formatEmailDate(at: Date, locale: EmailLocale): string {
  return new Intl.DateTimeFormat(DATE_LOCALE[locale], {
    timeZone: EMAIL_TIME_ZONE,
    dateStyle: 'long',
  }).format(at);
}
