import { isValidLocale, type Locale } from '@/i18n/config';

/** The locale prefix of a path (`/fr/login` -> `fr`), when it is one of ours. */
export function localeOfPath(pathname: string | null | undefined): Locale | null {
  const first = (pathname ?? '').split('/')[1] ?? '';
  return isValidLocale(first) ? first : null;
}
