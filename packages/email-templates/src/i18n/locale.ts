/**
 * Locales for transactional email. The same three the web and mobile apps
 * ship, and the same set the backend error catalog uses
 * (apps/food-waste-backend/src/common/errors/app-error.ts).
 */
export const EMAIL_LOCALES = ['en', 'fr', 'ar'] as const;

export type EmailLocale = (typeof EMAIL_LOCALES)[number];

/** English is the default everywhere in the product (web `defaultLocale`). */
export const DEFAULT_EMAIL_LOCALE: EmailLocale = 'en';

export function isEmailLocale(value: unknown): value is EmailLocale {
  return typeof value === 'string' && (EMAIL_LOCALES as readonly string[]).includes(value);
}

/** A stored or requested language, or the default when it is not one we send. */
export function toEmailLocale(value: unknown): EmailLocale {
  return isEmailLocale(value) ? value : DEFAULT_EMAIL_LOCALE;
}

export function emailDirection(locale: EmailLocale): 'ltr' | 'rtl' {
  return locale === 'ar' ? 'rtl' : 'ltr';
}

/** `{name}` placeholders. A placeholder with no value is left visible, so a gap shows in tests. */
export function formatEmailText(
  template: string,
  params: Readonly<Record<string, string>>,
): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) => params[key] ?? match);
}
