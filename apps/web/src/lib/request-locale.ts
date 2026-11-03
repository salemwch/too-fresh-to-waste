import { defaultLocale, isValidLocale, type Locale } from '@/i18n/config';

/**
 * The language to answer in when the URL does not say: the reader's saved
 * choice (the `NEXT_LOCALE` cookie the language switcher writes), then the
 * language their browser prefers most that the site has, then English.
 *
 * For the root 404, which Next.js renders outside `[locale]` for a path the
 * middleware does not run on (such as `/wp-login.php`). global-error does not
 * use it: it takes the locale from the path it failed on (`localeOfPath`)
 * only, neither the cookie nor the header.
 */
export function negotiateLocale(
  cookieLocale: string | null | undefined,
  acceptLanguage: string | null | undefined,
): Locale {
  if (cookieLocale && isValidLocale(cookieLocale)) return cookieLocale;
  for (const language of preferredLanguages(acceptLanguage)) {
    if (isValidLocale(language)) return language;
  }
  return defaultLocale;
}

/** A qvalue (RFC 9110 §12.4.2): 0 to 1, at most three decimals. */
const QVALUE = /^(?:0(?:\.\d{0,3})?|1(?:\.0{0,3})?)$/;

/**
 * The primary language subtags of an `Accept-Language` header, most wanted
 * first (RFC 9110 §12.5.4): sorted by `q` (no `q` is 1), equal weights in the
 * order sent. `q=0` means "not acceptable" and is dropped, as are the
 * wildcard and an entry whose `q` is malformed.
 */
function preferredLanguages(header: string | null | undefined): string[] {
  const ranked: { language: string; q: number; index: number }[] = [];
  (header ?? '').split(',').forEach((entry, index) => {
    const [range = '', ...params] = entry.split(';').map(part => part.trim());
    const language = range.split('-')[0]?.toLowerCase() ?? '';
    if (!language || language === '*') return;
    let q = 1;
    for (const param of params) {
      const [name, value = ''] = param.split('=').map(part => part.trim());
      if (name?.toLowerCase() !== 'q') continue;
      if (!QVALUE.test(value)) return;
      q = Number(value);
    }
    if (q > 0) ranked.push({ language, q, index });
  });
  return ranked.sort((a, b) => b.q - a.q || a.index - b.index).map(entry => entry.language);
}

/** The locale prefix of a path (`/fr/login` -> `fr`), when it is one of ours. */
export function localeOfPath(pathname: string | null | undefined): Locale | null {
  const first = (pathname ?? '').split('/')[1] ?? '';
  return isValidLocale(first) ? first : null;
}
