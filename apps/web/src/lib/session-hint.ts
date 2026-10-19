/**
 * "This browser holds a session cookie": a readable flag the edge middleware
 * keeps in step with the HttpOnly session cookies, so the browser can tell
 * that it has nothing to check.
 *
 * Without it, every anonymous page view asked GET /auth/me (401), then tried
 * POST /auth/refresh (400), through the Vercel proxy to the API, to learn that
 * a visitor who never signed in is not signed in (2026-10-19,
 * .claude/work/web-performance.md). The session cookies are HttpOnly, so the
 * page cannot look for them itself; the middleware, which receives them on
 * every page request, can.
 *
 * It only ever lets a check be skipped. It grants nothing and is never read
 * for authorisation: the API decides on the real cookies. A hint left behind
 * after a session ended costs one check (what every visit did before); a hint
 * that should be there and is not would make a public page look signed out,
 * which nothing on a public page reads, and protected pages always check.
 *
 * Edge-safe: imported by the middleware.
 */

export const SESSION_HINT_COOKIE = 'fw_has_session';

/** Route prefixes that require a session, after the locale segment. */
export const PROTECTED_PATH_PATTERNS = ['/merchant/', '/admin/'] as const;

/** `/fr/merchant/orders` -> true. The locale segment is optional. */
export function isProtectedPathname(pathname: string): boolean {
  const withoutLocale = pathname.replace(/^\/[a-z]{2}(?=\/|$)/, '');
  return PROTECTED_PATH_PATTERNS.some(pattern => withoutLocale.startsWith(pattern));
}

/** Whether a `document.cookie` string carries the hint. */
export function hasSessionHint(cookieString: string): boolean {
  return cookieString.split(';').some(pair => pair.trim() === `${SESSION_HINT_COOKIE}=1`);
}
