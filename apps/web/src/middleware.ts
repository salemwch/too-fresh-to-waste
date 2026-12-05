/*
 * This file stays `middleware.ts`. That is a deliberate compatibility decision,
 * not an oversight, and it costs one warning on every build:
 *
 *   ⚠ The "middleware" file convention is deprecated. Please use "proxy" instead.
 *
 * Next 16 renamed the convention to `proxy` and deprecated this one. Renaming is
 * a one-way move off the Edge runtime, and this file cannot survive it:
 *
 *   "Proxy defaults to using the Node.js runtime. The `runtime` config option is
 *    not available in Proxy files. Setting the `runtime` config option in Proxy
 *    will throw an error."
 *     - node_modules/next/dist/docs/01-app/03-api-reference/03-file-conventions/proxy.md
 *
 * So there is no opt-back. `npx @next/codemod middleware-to-proxy` would rename
 * the file and the function and leave no way to ask for Edge again.
 *
 * Everything below is written for Edge on purpose: `jose` rather than
 * `jsonwebtoken` because Edge has WebCrypto and no Node crypto, and the
 * __Host--prefixed HttpOnly cookies are read at the network boundary so an
 * unauthenticated request never reaches the app. Moving to Node would put JWT
 * verification back inside the application runtime and give up the CDN-adjacent
 * execution this depends on.
 *
 * The 25 contract tests in src/__tests__/middleware.test.ts pin this behaviour
 * with real signed JWTs. Revisit only when `proxy` supports the Edge runtime, or
 * when the auth model no longer needs verification before the app boots.
 *
 * Re-confirmed 2026-10-16, measured: pages answer from the Paris edge
 * (`x-vercel-id: cdg1::…`) while Node functions run in Washington
 * (`cdg1::iad1::…`). As `proxy`, every matched request, static marketing pages
 * included, would detour to iad1 and be billed as a function call. Where it
 * runs is pinned by src/__tests__/middleware-matcher.test.ts.
 */
import createMiddleware from 'next-intl/middleware';
import { type NextRequest, NextResponse } from 'next/server';
import { decodeProtectedHeader, importSPKI, jwtVerify, type KeyLike } from 'jose';
import { routing } from './i18n/routing';
import { defaultLocale, type Locale, isValidLocale } from './i18n/config';
import { apiProxyRequestHeaders } from './lib/api-proxy-headers';
import { sendsBrotliBody } from './lib/content-encoding-guard';
import { LOCALE_COOKIE } from './lib/locale-cookie';
import { PROTECTED_PATH_PATTERNS, SESSION_HINT_COOKIE } from './lib/session-hint';

// Must match COOKIE_NAMES in cookie-security.util.ts.
// __Host- prefix is enforced by the browser in production (requires HTTPS + path=/).
const ACCESS_TOKEN_COOKIE =
  process.env.NODE_ENV === 'production' ? '__Host-access_token' : 'access_token';

// In production the __Host- prefix forces path=/ - the refresh token is visible
// to every route, including /api/auth/silent-refresh. In dev the cookie is scoped
// to /api/v1/auth/refresh, so the silent-refresh route won't receive it and the
// fallback login redirect is used instead (acceptable for local dev).
const REFRESH_TOKEN_COOKIE =
  process.env.NODE_ENV === 'production' ? '__Host-refresh_token' : 'refresh_token';

/**
 * Set by /api/auth/silent-refresh for a few seconds after it refreshed the
 * session. Must match SILENT_REFRESH_MARK_COOKIE in that route.
 */
const SILENT_REFRESH_MARK_COOKIE = 'silent_refresh_tried';

/** The reader's language on a link to a path with no locale: `LINK_LANGUAGE_PARAM` in `@foodwaste/shared`, kept as a copy so the edge bundle does not pull that package in (`middleware-lang-query.test.ts` holds the two together). */
const LANG_QUERY_PARAM = 'lang';

// Routes that require authentication (checked here via JWT verification) come
// from lib/session-hint.ts, which the AuthProvider reads too.

/**
 * Keeps the readable session hint (lib/session-hint.ts) in step with the
 * HttpOnly session cookies this request carries. Either cookie counts: in
 * development the refresh cookie is scoped to the refresh endpoint, so a page
 * request only ever carries the access one. Written only when it is wrong, so
 * an anonymous visitor's page responses gain no Set-Cookie at all.
 */
function syncSessionHint(request: NextRequest, response: NextResponse): void {
  const hasSession =
    !!request.cookies.get(ACCESS_TOKEN_COOKIE)?.value ||
    !!request.cookies.get(REFRESH_TOKEN_COOKIE)?.value;
  const hinted = request.cookies.get(SESSION_HINT_COOKIE)?.value === '1';
  if (hasSession && !hinted) {
    response.cookies.set(SESSION_HINT_COOKIE, '1', {
      path: '/',
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      // Readable on purpose: the browser reads it to skip a check. It holds no
      // secret and authorises nothing.
      httpOnly: false,
    });
  } else if (!hasSession && hinted) {
    response.cookies.delete(SESSION_HINT_COOKIE);
  }
}

// Create the next-intl middleware with custom locale detection
const intlMiddleware = createMiddleware(routing);

/**
 * The keys access tokens are checked with (audit F-07).
 *
 * - `JWT_ACCESS_PUBLIC_KEY` (the backend's ES256 public key) verifies ES256
 *   tokens. It can verify but never sign.
 * - `JWT_SECRET` verifies HS256 tokens. It is the backend's signing secret, so
 *   it belongs here only during the switch to ES256 and is then deleted from
 *   Vercel (docs/runbooks/access-token-keys.md).
 *
 * With both set, either algorithm passes, so the backend can switch without a
 * window where the edge rejects the tokens it issues. Each token is checked
 * against the one key for the algorithm its header names, with only that
 * algorithm allowed: an HS256 token is never checked against the public key.
 */
let publicKeyCache: { pem: string; key: Promise<KeyLike | null> } | null = null;

function publicKeyFromEnv(): Promise<KeyLike | null> | null {
  // A one-line env value carries the PEM's newlines as literal "\n".
  const pem = process.env['JWT_ACCESS_PUBLIC_KEY']?.replace(/\\n/g, '\n').trim();
  if (!pem) {
    return null;
  }
  if (publicKeyCache?.pem !== pem) {
    publicKeyCache = {
      pem,
      key: importSPKI(pem, 'ES256').catch((error: unknown) => {
        // Every ES256 token then fails closed; say why, once per value.
        console.error(
          '[middleware] JWT_ACCESS_PUBLIC_KEY is not a valid ES256 public key:',
          error instanceof Error ? error.message : String(error),
        );
        return null;
      }),
    };
  }
  return publicKeyCache.key;
}

async function verificationKey(
  algorithm: string | undefined,
): Promise<{ algorithm: 'ES256' | 'HS256'; key: KeyLike | Uint8Array } | null> {
  if (algorithm === 'ES256') {
    const key = await publicKeyFromEnv();
    return key ? { algorithm, key } : null;
  }
  if (algorithm === 'HS256') {
    const secret = process.env['JWT_SECRET'];
    return secret ? { algorithm, key: new TextEncoder().encode(secret) } : null;
  }
  return null;
}

/**
 * Verify the access_token HttpOnly cookie using jose (Edge Runtime compatible).
 * Returns the JWT payload on success, or null if missing/invalid/expired.
 *
 * The access_token cookie is set by the NestJS backend with HttpOnly + SameSite=Lax.
 * Next.js middleware runs server-side, so it CAN read HttpOnly cookies from the
 * incoming request - no client-side JavaScript is involved.
 */
async function verifySession(
  request: NextRequest,
): Promise<{ role: string; userId: string } | null> {
  const token = request.cookies.get(ACCESS_TOKEN_COOKIE)?.value;
  if (!token) return null;

  if (!process.env['JWT_ACCESS_PUBLIC_KEY'] && !process.env['JWT_SECRET']) {
    if (process.env.NODE_ENV === 'development') {
      console.warn(
        '[middleware] Neither JWT_ACCESS_PUBLIC_KEY nor JWT_SECRET is set - falling back to ' +
          'unauthenticated. Add JWT_ACCESS_PUBLIC_KEY (or, for legacy HS256, JWT_SECRET) to ' +
          'apps/web/.env.local, matching the backend.',
      );
    }
    return null;
  }

  try {
    const verification = await verificationKey(decodeProtectedHeader(token).alg);
    if (!verification) {
      return null;
    }
    const { payload } = await jwtVerify(token, verification.key, {
      algorithms: [verification.algorithm],
    });
    // NestJS JWT uses `sub` for userId, `role` for role
    const userId = (payload.sub ?? payload['userId']) as string | undefined;
    const role = payload['role'] as string | undefined;
    if (!userId || !role) return null;
    return { role, userId };
  } catch {
    // Token expired, signature mismatch, malformed header or token - treat as
    // unauthenticated (fail closed).
    return null;
  }
}

export default async function middleware(request: NextRequest) {
  // A Brotli request body never reaches a Node function (CVE-2026-111497,
  // lib/content-encoding-guard.ts). 415 is RFC 9110's answer to a content
  // coding the server does not accept.
  if (sendsBrotliBody(request.headers)) {
    return new NextResponse(null, { status: 415 });
  }

  // Get the pathname
  const { pathname } = request.nextUrl;

  // Calls the next.config rewrite forwards to the API: pass on the visitor's
  // address (lib/api-proxy-headers.ts). Nothing else here applies to them.
  if (pathname.startsWith('/api/')) {
    return NextResponse.next({
      request: {
        headers: apiProxyRequestHeaders(request.headers, process.env['API_PROXY_SECRET']),
      },
    });
  }

  // Check if pathname already has a locale prefix
  const pathnameHasLocale = routing.locales.some(
    locale => pathname.startsWith(`/${locale}/`) || pathname === `/${locale}`,
  );

  if (!pathnameHasLocale) {
    // A link written for one reader (an email) names their language in `lang`:
    // the paths the app opens itself (/verify-email, /reset-password, /login)
    // must stay at the root, so the language cannot be in the path. It goes
    // there now, ahead of the cookie, and `lang` is dropped; the rest of the
    // query is kept. Repeated, the first valid value wins and every `lang` is
    // dropped; with no valid one, nothing changes. The backend writes these
    // links with `websiteLink` (common/utils/website-link.ts).
    const linkLocale = request.nextUrl.searchParams.getAll(LANG_QUERY_PARAM).find(isValidLocale);
    if (linkLocale !== undefined) {
      const newUrl = request.nextUrl.clone();
      newUrl.pathname = `/${linkLocale}${pathname}`;
      newUrl.searchParams.delete(LANG_QUERY_PARAM);
      return NextResponse.redirect(newUrl);
    }

    // Otherwise the cookie holds the user's preference.
    const cookieLocale = request.cookies.get(LOCALE_COOKIE)?.value;

    // If cookie exists and is valid, redirect to that locale (preserving query params)
    if (cookieLocale && isValidLocale(cookieLocale)) {
      const newUrl = request.nextUrl.clone();
      newUrl.pathname = `/${cookieLocale}${pathname}`;
      return NextResponse.redirect(newUrl);
    }
  }

  // Strip locale prefix for route matching
  const pathWithoutLocale = pathnameHasLocale ? pathname.replace(/^\/[a-z]{2}/, '') : pathname;

  const isRootPath = pathWithoutLocale === '/' || pathWithoutLocale === '';
  const isAuthPage =
    pathWithoutLocale.startsWith('/login') || pathWithoutLocale.startsWith('/register');
  const isProtectedRoute = PROTECTED_PATH_PATTERNS.some(pattern =>
    pathWithoutLocale.startsWith(pattern),
  );

  // ── Verify JWT from HttpOnly cookie (server-side, jose) ──────────────────
  // Only run the crypto work when the result can actually change routing:
  //   • root path  - authenticated users are redirected to their dashboard
  //   • auth pages - authenticated users are redirected away from login/register
  //   • protected routes - unauthenticated users are redirected to login
  // All other pages (marketing, reset-password, etc.) skip verification entirely,
  // removing unnecessary Edge crypto latency from every public page request.
  const needsAuthCheck = isRootPath || isAuthPage || isProtectedRoute;
  const session = needsAuthCheck ? await verifySession(request) : null;
  const isAuthenticated = !!session;
  const role = session?.role ?? null;

  // Auto-redirect authenticated users from public root to their dashboard.
  if (isRootPath && isAuthenticated && role) {
    const locale = pathnameHasLocale ? (pathname.split('/')[1] ?? defaultLocale) : defaultLocale;
    if (role === 'merchant' || role === 'location_manager') {
      return NextResponse.redirect(new URL(`/${locale}/merchant/dashboard`, request.url));
    }
    if (role === 'admin' || role === 'moderator') {
      return NextResponse.redirect(new URL(`/${locale}/admin/dashboard`, request.url));
    }
  }

  // Redirect authenticated users away from login/register pages
  if (isAuthPage && isAuthenticated && role) {
    const locale = pathnameHasLocale ? (pathname.split('/')[1] ?? defaultLocale) : defaultLocale;
    if (role === 'merchant' || role === 'location_manager') {
      return NextResponse.redirect(new URL(`/${locale}/merchant/dashboard`, request.url));
    }
    if (role === 'admin' || role === 'moderator') {
      return NextResponse.redirect(new URL(`/${locale}/admin/dashboard`, request.url));
    }
  }

  if (isProtectedRoute && !isAuthenticated) {
    let currentLocale: Locale = defaultLocale;
    if (pathnameHasLocale) {
      const localePrefix = pathname.split('/')[1];
      if (localePrefix && isValidLocale(localePrefix)) {
        currentLocale = localePrefix as Locale;
      }
    }

    // If a refresh token cookie exists, attempt a transparent token refresh before
    // forcing the user to re-enter credentials. The Route Handler at
    // /api/auth/silent-refresh forwards the cookie to the backend, gets new tokens,
    // and redirects back to the original destination - the user never sees /login.
    // Falls back to the login redirect if the refresh token is absent or rejected.
    //
    // Once only: if a silent refresh just ran and the new token still fails
    // here (the edge and the API disagree on keys, or the public key is
    // broken), refreshing again would loop until the browser gives up and
    // rotate the refresh token on every hop. Send the user to log in instead.
    const hasRefreshToken = !!request.cookies.get(REFRESH_TOKEN_COOKIE)?.value;
    const refreshJustTried = !!request.cookies.get(SILENT_REFRESH_MARK_COOKIE)?.value;
    if (hasRefreshToken && !refreshJustTried) {
      return NextResponse.redirect(
        new URL(`/api/auth/silent-refresh?redirect=${encodeURIComponent(pathname)}`, request.url),
      );
    }
    if (refreshJustTried) {
      console.error(
        '[middleware] A freshly refreshed access token was rejected; check that the edge ' +
          'and the API share keys (docs/runbooks/access-token-keys.md).',
      );
    }

    const callbackUrl = encodeURIComponent(pathname);
    const loginRedirect = NextResponse.redirect(
      new URL(`/${currentLocale}/login?callbackUrl=${callbackUrl}`, request.url),
    );
    loginRedirect.cookies.delete(SILENT_REFRESH_MARK_COOKIE);
    return loginRedirect;
  }

  // Run the next-intl middleware
  const response = intlMiddleware(request);

  // Extract locale from the response or pathname
  let currentLocale: Locale = defaultLocale;

  if (pathnameHasLocale) {
    const localePrefix = pathname.split('/')[1];
    if (localePrefix && isValidLocale(localePrefix)) {
      currentLocale = localePrefix as Locale;
    }
  }

  // Ensure cookie is set to current locale
  if (response) {
    response.cookies.set(LOCALE_COOKIE, currentLocale, {
      path: '/',
      maxAge: 365 * 24 * 60 * 60, // 1 year
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
    });
    syncSessionHint(request, response);
  }

  return response;
}

export const config = {
  // Match all pathnames except for:
  // - API routes (matched separately below, for the proxy headers only)
  // - Static files (anything with a file extension, including favicon.svg)
  // - Internal Next.js paths
  // The dashboards are matched again on their own: the static-file exclusion
  // skips any path with a dot, and a dynamic dashboard route
  // (/merchant/orders/<orderId>) given a dotted value must still be checked
  // here. No file is served under these paths. The locales are written out
  // because Next reads the matcher statically.
  matcher: [
    '/((?!api|_next|_vercel|monitoring|favicon\\.ico|favicon\\.svg|favicon\\.png|apple-touch-icon\\.png|site\\.webmanifest|robots\\.txt|.*\\..*).*)',
    '/',
    '/:locale(en|fr|ar)/:area(admin|merchant)/:path*',
    '/:area(admin|merchant)/:path*',
    '/api/:path*',
  ],
};
