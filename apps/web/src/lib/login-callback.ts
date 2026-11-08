import { UserRole } from '@foodwaste/shared';

/**
 * Where to send a user after sign-in, from the login page's `callbackUrl`
 * query value: the path on this site, or null when the value is absent,
 * unparseable or points anywhere else.
 *
 * Resolved against the page's own origin instead of pattern-matched. The
 * browser turns `/\evil.com` and `/<tab>/evil.com` into `//evil.com`, which a
 * leading-slash check lets through; `new URL` applies the same rules the
 * navigation will, so what it calls same-origin is where the user lands.
 */
export function safeCallbackPath(raw: string | null, origin: string): string | null {
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw, origin);
  } catch {
    return null;
  }
  if (url.origin !== origin) return null;
  return `${url.pathname}${url.search}${url.hash}`;
}

/**
 * Where a successful sign-in lands: the page's own `callbackUrl` when it names
 * a path on this site, else the role's home. Read at the moment of sign-in, so
 * the login page never reads the URL while rendering (it prerenders).
 * Password and Google sign-in both go through here.
 */
export function signedInDestination(role: string, locale: string): string {
  const callbackUrl = safeCallbackPath(
    new URLSearchParams(window.location.search).get('callbackUrl'),
    window.location.origin,
  );
  if (callbackUrl) return callbackUrl;
  if (role === UserRole.ADMIN || role === UserRole.MODERATOR) return `/${locale}/admin/dashboard`;
  if (role === UserRole.MERCHANT || role === UserRole.LOCATION_MANAGER) {
    return `/${locale}/merchant/dashboard`;
  }
  return `/${locale}`;
}
