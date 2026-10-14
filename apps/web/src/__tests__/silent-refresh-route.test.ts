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

  it('never redirects off the site', async () => {
    backendSays(true);

    const response = await GET(requestTo('//evil.example/steal'));

    expect(response.headers.get('location')).toBe('https://example.test/en');
  });
});
