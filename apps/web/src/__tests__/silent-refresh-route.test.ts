/**
 * @jest-environment node
 *
 * /api/auth/silent-refresh: refreshes the session for the middleware, once.
 *
 * It forwards the page's language (the account's email language follows the
 * site, not the browser default), and marks the refresh for 30 seconds so the
 * middleware cannot send a still-rejected token round the loop again.
 */
import { NextRequest } from 'next/server';

import { GET } from '../app/api/auth/silent-refresh/route';
import { SERVER_API_BASE_URL } from '../lib/server-api-base-url';
import ar from '../messages/ar.json';
import en from '../messages/en.json';
import fr from '../messages/fr.json';

const fetchMock = jest.fn();

beforeEach(() => {
  fetchMock.mockReset();
  global.fetch = fetchMock as unknown as typeof fetch;
});

const requestTo = (redirect: string) =>
  new NextRequest(
    new URL(
      `/api/auth/silent-refresh?redirect=${encodeURIComponent(redirect)}`,
      'https://example.test',
    ),
    { headers: { cookie: 'refresh_token=abc' } },
  );

const backendSays = (ok: boolean) => {
  const headers = new Headers();
  if (ok) {
    headers.append('set-cookie', 'access_token=new; Path=/; HttpOnly');
  }
  fetchMock.mockResolvedValue(new Response('{}', { status: ok ? 200 : 401, headers }));
};

describe('silent refresh', () => {
  it('calls the API at its server address, never the relative proxy path', async () => {
    backendSays(true);

    await GET(requestTo('/fr/merchant/dashboard'));

    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(`${SERVER_API_BASE_URL}/auth/refresh`);
    expect(url).toMatch(/^https?:\/\//);
  });

  it('sends the page locale to the backend, with the cookies', async () => {
    backendSays(true);

    await GET(requestTo('/fr/merchant/dashboard'));

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({ 'Accept-Language': 'fr', Cookie: 'refresh_token=abc' }),
    );
  });

  it('returns to the page with the new cookies and a 30-second refresh mark', async () => {
    backendSays(true);

    const response = await GET(requestTo('/ar/merchant/dashboard'));
    const cookies = response.headers.getSetCookie().join('\n');

    expect(response.headers.get('location')).toBe('https://example.test/ar/merchant/dashboard');
    expect(cookies).toContain('access_token=new');
    expect(cookies).toMatch(/silent_refresh_tried=1;[^\n]*Max-Age=30/);
    expect(cookies).toMatch(/silent_refresh_tried=1;[^\n]*HttpOnly/);
  });

  it('sends a refused refresh to login, without marking it', async () => {
    backendSays(false);

    const response = await GET(requestTo('/en/admin/dashboard'));

    expect(response.headers.get('location')).toContain('/en/login?callbackUrl=');
    expect(response.headers.getSetCookie().join('\n')).not.toContain('silent_refresh_tried');
  });

  // The same set the login page refuses (lib/__tests__/login-callback.test.ts):
  // the browser and `new URL` read a backslash as a slash and drop tabs and
  // newlines, so `/\evil` and `/<tab>/evil` are `//evil` by the time they
  // redirect. The old leading-slash check let both through.
  it.each([
    ['protocol-relative', '//evil.example/steal'],
    ['backslash', '/\\evil.example/steal'],
    ['tab', '/\t/evil.example/steal'],
    ['newline', '/\n/evil.example/steal'],
    ['another origin', 'https://evil.example/steal'],
    ['javascript: scheme', 'javascript:alert(1)'],
  ])('never redirects off the site (%s)', async (_label, redirect) => {
    backendSays(true);

    const response = await GET(requestTo(redirect));

    expect(response.headers.get('location')).toBe('https://example.test/en');
  });

  it('never sends a refused refresh to login with a callback off the site', async () => {
    backendSays(false);

    const response = await GET(requestTo('/\t/evil.example/steal'));

    expect(response.headers.get('location')).toBe(
      `https://example.test/en/login?callbackUrl=${encodeURIComponent('/en')}`,
    );
  });

  it('keeps the query of the page it returns to', async () => {
    backendSays(true);

    const response = await GET(requestTo('/fr/merchant/orders?status=pending'));

    expect(response.headers.get('location')).toBe(
      'https://example.test/fr/merchant/orders?status=pending',
    );
  });

  it('answers a malformed escape with the default page instead of an error', async () => {
    backendSays(true);
    // `%E0%A4%A` is not valid UTF-8; the old code decoded it a second time and
    // threw a URIError, which made the route a 500.
    const request = new NextRequest(
      new URL('/api/auth/silent-refresh?redirect=%2Ffr%2F%25E0%25A4%25A', 'https://example.test'),
      { headers: { cookie: 'refresh_token=abc' } },
    );

    const response = await GET(request);

    expect(response.status).toBe(307);
    expect(response.headers.get('location')).toBe('https://example.test/fr/%E0%A4%A');
  });
});

/**
 * The API out of reach: a page that waits and tries again in 3 seconds,
 * instead of the login form. It was English for every reader; it now speaks
 * the language of the page being returned to, and runs right to left in Arabic.
 */
describe('the reconnecting page', () => {
  const MESSAGES = { en, fr, ar } as const;

  it.each([
    ['en', '/en/merchant/dashboard', 'ltr'],
    ['fr', '/fr/merchant/dashboard', 'ltr'],
    ['ar', '/ar/merchant/dashboard', 'rtl'],
  ] as const)('in %s, says it is reconnecting in that language', async (locale, path, dir) => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const response = await GET(requestTo(path));
    const html = await response.text();

    expect(response.status).toBe(503);
    expect(response.headers.get('retry-after')).toBe('3');
    const copy = MESSAGES[locale].silentRefresh;
    expect(html).toContain(`<title>${copy.title}</title>`);
    expect(html).toContain(`<p>${copy.body}</p>`);
    expect(html).toContain(`<html lang="${locale}" dir="${dir}">`);
  });

  it('a page outside the site languages reads in the default one', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const html = await (await GET(requestTo('/de/merchant'))).text();

    expect(html).toContain(`<p>${en.silentRefresh.body}</p>`);
  });

  it('the French page is not the English one', async () => {
    fetchMock.mockRejectedValue(new TypeError('fetch failed'));

    const html = await (await GET(requestTo('/fr/merchant'))).text();

    expect(html).not.toContain('Reconnecting');
  });
});
