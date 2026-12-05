import { LINK_LANGUAGE_PARAM } from '@foodwaste/shared';
import type { ConfigService } from '@nestjs/config';

import type { AppLocale } from '../i18n/request-locale';

/**
 * The website paths the Android app opens itself: App Links in
 * `apps/mobile/android/app/src/main/AndroidManifest.xml` (`pathPrefix`) and
 * `apps/mobile/src/navigation/linking.ts`. A link to one of them must stay at
 * the root: under `/{locale}/` every installed app would hand it to the
 * browser, and no installed version can learn a new path without an update.
 * `website-link.spec.ts` fails when this list and the manifest disagree.
 */
export const APP_LINK_PATHS = ['/verify-email', '/reset-password', '/login'] as const;

/** Android's `pathPrefix` matches every path that starts with it, so this does too. */
function isAppLinkPath(path: string): boolean {
  return APP_LINK_PATHS.some(prefix => path.startsWith(prefix));
}

/**
 * A link to a page of the website, in the reader's language. Every email link
 * whose reader's language is known goes through here. One deliberately does
 * not: the organization invitation (`/accept-invitation`, written in
 * `organizations-invitation.service.ts`) is English-only HTML sent to someone
 * whose language is unknown, so it stays unprefixed and the web's cookie
 * detection picks the language (spec Decisions, T4).
 *
 * - An App Link path stays at the root and names the language in `?lang=`
 *   (after the other parameters); the web middleware sends the browser on to
 *   `/{lang}{path}`, ahead of the locale cookie, and drops `lang`.
 * - Any other page is written `/{locale}{path}` (every web route sits under
 *   its locale); `''` is the locale's home page.
 *
 * `base` is the website's origin (`WEB_FRONTEND_URL`); a trailing slash is
 * ignored. `query` values are encoded here.
 */
export function websiteLink(
  base: string,
  locale: AppLocale,
  path: string,
  query: Readonly<Record<string, string>> = {},
): string {
  const origin = base.replace(/\/+$/u, '');
  const params = new URLSearchParams(query);
  if (isAppLinkPath(path)) {
    params.set(LINK_LANGUAGE_PARAM, locale);
    return `${origin}${path}?${params.toString()}`;
  }
  const search = params.toString();
  return `${origin}/${locale}${path}${search ? `?${search}` : ''}`;
}

/**
 * `websiteLink` on the configured website (`WEB_FRONTEND_URL`): an absolute
 * URL, as a web push link and an email button need. `undefined` when the
 * address is unset or blank, so the caller sends no link rather than one to
 * localhost.
 */
export function configuredWebsiteLink(
  config: ConfigService,
  locale: AppLocale,
  path: string,
  query: Readonly<Record<string, string>> = {},
): string | undefined {
  const base = config.get<string>('WEB_FRONTEND_URL')?.trim();
  return base ? websiteLink(base, locale, path, query) : undefined;
}
