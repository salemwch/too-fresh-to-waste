/**
 * The product's three languages, and how a request names one.
 *
 * One parser for every place that answers in the user's language: API error
 * messages (common/errors/app-error.ts) and transactional email. The mobile app
 * sends its current language as `Accept-Language` on every request; the web
 * app sends its route locale.
 */
export const APP_LOCALES = ['en', 'fr', 'ar'] as const;

export type AppLocale = (typeof APP_LOCALES)[number];

export const DEFAULT_APP_LOCALE: AppLocale = 'en';

/**
 * The client's most preferred supported language, or undefined when it names
 * none we support. Follows RFC 9110 `Accept-Language`: tags are ranked by their
 * `q` weight (default 1; ties keep the client's order), `q=0` means "not this
 * one", and a tag matches on its primary subtag (`fr-TN` is French, `arn` is
 * not Arabic). Undefined is different from English: "no preference" must never
 * overwrite a stored one.
 */
export function supportedLocaleFromHeader(
  header: string | string[] | undefined,
): AppLocale | undefined {
  const raw = Array.isArray(header) ? header.join(',') : (header ?? '');
  const ranked = raw
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.split(';');
      const weight = params.map(param => param.trim()).find(param => param.startsWith('q='));
      const q = weight === undefined ? 1 : Number(weight.slice(2));
      return {
        language: tag.trim().toLowerCase().split('-')[0] ?? '',
        q: Number.isFinite(q) ? q : 0,
        index,
      };
    })
    .filter(entry => entry.q > 0 && (APP_LOCALES as readonly string[]).includes(entry.language))
    .sort((left, right) => right.q - left.q || left.index - right.index);
  return ranked[0]?.language as AppLocale | undefined;
}

/** The language to answer this request in: its supported language, else English. */
export function resolveRequestLocale(header: string | string[] | undefined): AppLocale {
  return supportedLocaleFromHeader(header) ?? DEFAULT_APP_LOCALE;
}
