/**
 * @jest-environment node
 */

/**
 * The visitor address the middleware forwards with /api calls.
 *
 * Production calls the API through the next.config rewrite, so the API sees
 * Vercel's address for every visitor unless this hop passes the real one on,
 * with the secret the API checks (ClientIpMiddleware). Driven through the real
 * middleware: the override headers asserted here are what Next forwards to the
 * rewrite destination.
 */
import { NextRequest, NextResponse } from 'next/server';

import {
  CLIENT_IP_HEADER,
  PROXY_AUTH_HEADER,
  apiProxyRequestHeaders,
} from '@/lib/api-proxy-headers';

jest.mock('next-intl/middleware', () => ({
  __esModule: true,
  default: () => () => NextResponse.next(),
}));

const SECRET = 's'.repeat(64);

async function runMiddleware(request: NextRequest): Promise<Response> {
  const mod = (await import('../middleware')) as {
    default: (req: NextRequest) => Promise<Response>;
  };
  return mod.default(request);
}

/** What Next will send downstream for `name`, or null when it is not forwarded. */
const forwarded = (response: Response, name: string): string | null =>
  response.headers.get(`x-middleware-request-${name}`);

function apiRequest(headers: Record<string, string>, cookies: Record<string, string> = {}) {
  const request = new NextRequest(
    new URL('/api/v1/careers/applications', 'https://toofreshtowaste.com'),
    { method: 'POST', headers },
  );
  for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
  return request;
}

describe('apiProxyRequestHeaders', () => {
  it('forwards the address Vercel observed, preferring x-real-ip', () => {
    const headers = apiProxyRequestHeaders(
      new Headers({ 'x-real-ip': '41.226.11.5', 'x-forwarded-for': '9.9.9.9' }),
      SECRET,
    );

    expect(headers.get(CLIENT_IP_HEADER)).toBe('41.226.11.5');
    expect(headers.get(PROXY_AUTH_HEADER)).toBe(SECRET);
  });

  it('falls back to the first x-forwarded-for entry', () => {
    const headers = apiProxyRequestHeaders(
      new Headers({ 'x-forwarded-for': '197.15.2.9, 10.0.0.1' }),
      SECRET,
    );

    expect(headers.get(CLIENT_IP_HEADER)).toBe('197.15.2.9');
  });

  it.each([
    ['no secret configured', { 'x-real-ip': '41.226.11.5' }, undefined],
    ['an empty secret', { 'x-real-ip': '41.226.11.5' }, ''],
    ['no observed address', {}, SECRET],
  ])('adds nothing with %s', (_case, incoming, secret) => {
    const headers = apiProxyRequestHeaders(new Headers(incoming), secret);

    expect(headers.get(CLIENT_IP_HEADER)).toBeNull();
    expect(headers.get(PROXY_AUTH_HEADER)).toBeNull();
  });

  it.each([
    ['with a secret', SECRET],
    ['without one', undefined],
  ])('never passes on values a client sent under these names (%s)', (_case, secret) => {
    const headers = apiProxyRequestHeaders(
      new Headers({
        [CLIENT_IP_HEADER]: '1.1.1.1',
        [PROXY_AUTH_HEADER]: 'guess',
        'x-real-ip': '41.226.11.5',
      }),
      secret,
    );

    expect(headers.get(PROXY_AUTH_HEADER)).not.toBe('guess');
    expect(headers.get(CLIENT_IP_HEADER)).not.toBe('1.1.1.1');
  });
});

describe('middleware on /api calls', () => {
  const original = process.env['API_PROXY_SECRET'];

  afterEach(() => {
    if (original === undefined) delete process.env['API_PROXY_SECRET'];
    else process.env['API_PROXY_SECRET'] = original;
  });

  it('forwards the visitor address and the secret to the rewrite destination', async () => {
    process.env['API_PROXY_SECRET'] = SECRET;

    const response = await runMiddleware(apiRequest({ 'x-real-ip': '41.226.11.5' }));

    expect(forwarded(response, CLIENT_IP_HEADER)).toBe('41.226.11.5');
    expect(forwarded(response, PROXY_AUTH_HEADER)).toBe(SECRET);
  });

  it('drops a forged secret header when none is configured', async () => {
    delete process.env['API_PROXY_SECRET'];

    const response = await runMiddleware(
      apiRequest({ 'x-real-ip': '41.226.11.5', [PROXY_AUTH_HEADER]: 'guess' }),
    );

    expect(forwarded(response, PROXY_AUTH_HEADER)).toBeNull();
    expect(response.headers.get('x-middleware-override-headers')).not.toContain(PROXY_AUTH_HEADER);
  });

  it('never locale-redirects an API call, even with a locale cookie', async () => {
    process.env['API_PROXY_SECRET'] = SECRET;

    const response = await runMiddleware(apiRequest({}, { NEXT_LOCALE: 'fr' }));

    expect(response.status).toBe(200);
    expect(response.headers.get('location')).toBeNull();
  });
});
