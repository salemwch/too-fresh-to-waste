import { type NextRequest, NextResponse } from 'next/server';
import { createTranslator } from 'next-intl';

import { defaultLocale, getLocaleConfig, isValidLocale, type Locale } from '@/i18n/config';
import { BRAND_PRIMARY_HEX, STANDALONE_TOKEN_COLORS as TOKENS } from '@/lib/brand-colors';
import { safeCallbackPath } from '@/lib/login-callback';
import { SERVER_API_BASE_URL } from '@/lib/server-api-base-url';

/** Must match SILENT_REFRESH_MARK_COOKIE in src/middleware.ts. */
const SILENT_REFRESH_MARK_COOKIE = 'silent_refresh_tried';

/**
 * GET /api/auth/silent-refresh?redirect=<encoded-path>
 *
 * Called by the middleware when the access token is expired but a refresh
 * token cookie is present. Transparently refreshes the session and redirects
 * the user to their original destination — they never see the login page.
 *
 * Security notes:
 * - The redirect param is validated to prevent open-redirect attacks.
 * - The browser's Cookie header (which includes __Host-refresh_token in prod)
 *   is forwarded verbatim to the backend refresh endpoint.
 * - New Set-Cookie headers from the backend are forwarded to the browser so
 *   the fresh access_token is available for the next middleware check.
 * - Any failure (expired refresh, network error) falls back to a login redirect
 *   with the original destination preserved as callbackUrl.
 */
/** Text for an HTML page: the copy is ours, escaped all the same. */
const escapeHtml = (text: string): string =>
  text.replace(/[&<>"']/gu, char => `&#${char.charCodeAt(0)};`);

/**
 * The reconnecting page's words, from the message files: this page is served
 * by a route, outside every intl provider, so it reads them itself.
 */
async function reconnectingCopy(locale: Locale) {
  const messages = (await import(`../../../../messages/${locale}.json`)).default;
  const t = createTranslator({ locale, messages, namespace: 'silentRefresh' });
  return { title: escapeHtml(t('title')), body: escapeHtml(t('body')) };
}

export async function GET(request: NextRequest) {
  const { searchParams, origin } = request.nextUrl;

  // Same-origin paths only, resolved the way the redirect will be: a
  // leading-slash check let `/\evil` and `/<tab>/evil` through as `//evil`
  // (2026-10-27). `get` has already decoded the value once; decoding it again
  // threw on a malformed escape.
  const redirectPath =
    safeCallbackPath(searchParams.get('redirect'), origin) ?? `/${defaultLocale}`;

  // Extract locale from the redirect path for the fallback login URL.
  const firstSegment = redirectPath.split('/')[1] ?? '';
  const locale = isValidLocale(firstSegment) ? firstSegment : defaultLocale;

  // Forward ALL browser cookies to the backend. In production the
  // __Host-refresh_token cookie has path=/ so it IS present here.
  const cookieHeader = request.headers.get('cookie') ?? '';

  try {
    const refreshRes = await fetch(`${SERVER_API_BASE_URL}/auth/refresh`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Cookie: cookieHeader,
        // The page's language, so the account's email language follows the
        // site, not the browser's default.
        'Accept-Language': locale,
      },
    });

    if (!refreshRes.ok) {
      // Refresh token was rejected (expired or revoked) — require full login.
      const callbackUrl = encodeURIComponent(redirectPath);
      return NextResponse.redirect(
        new URL(`/${locale}/login?callbackUrl=${callbackUrl}`, request.url),
      );
    }

    // Refresh succeeded — redirect the browser to its original destination.
    // The redirect triggers a fresh middleware check, which will now see the
    // valid access_token cookie and allow access.
    const response = NextResponse.redirect(new URL(redirectPath, request.url));

    // Tells the middleware a refresh was just tried, so a token it still
    // rejects goes to login instead of refreshing again in a loop.
    response.cookies.set(SILENT_REFRESH_MARK_COOKIE, '1', {
      httpOnly: true,
      sameSite: 'lax',
      secure: process.env.NODE_ENV === 'production',
      path: '/',
      maxAge: 30,
    });

    // Forward the new Set-Cookie headers (fresh access_token + refresh_token)
    // from the backend response to the browser.
    for (const cookie of refreshRes.headers.getSetCookie()) {
      response.headers.append('Set-Cookie', cookie);
    }

    return response;
  } catch {
    // Network or server error — backend unreachable but the refresh token
    // cookie is still valid. Instead of sending the user to /login (which
    // implies their session is dead), serve a minimal retry page that
    // auto-reloads after 3 seconds. Once the backend recovers, the redirect
    // will succeed transparently — the user never sees a login form.
    const copy = await reconnectingCopy(locale);
    return new NextResponse(
      `<!DOCTYPE html>
<html lang="${locale}" dir="${getLocaleConfig(locale).direction}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${copy.title}</title>
<style>body{font-family:system-ui,sans-serif;display:flex;align-items:center;justify-content:center;height:100vh;margin:0;background:${TOKENS.background};color:${TOKENS.foreground}}
.c{text-align:center}.sp{width:28px;height:28px;border:3px solid ${TOKENS.border};border-top-color:${BRAND_PRIMARY_HEX};border-radius:50%;animation:s .8s linear infinite;margin:0 auto 16px}
@keyframes s{to{transform:rotate(360deg)}}</style>
<meta http-equiv="refresh" content="3;url=${encodeURI(request.url)}">
</head><body><div class="c"><div class="sp"></div><p>${copy.body}</p></div></body></html>`,
      {
        status: 503,
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Retry-After': '3',
          'Cache-Control': 'no-store',
        },
      },
    );
  }
}
