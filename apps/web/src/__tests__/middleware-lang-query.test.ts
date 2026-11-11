/**
 * @jest-environment node
 */

/**
 * `?lang=` on a path with no locale.
 *
 * `/verify-email`, `/reset-password` and `/login` are Android App Links at the
 * root path, so the emails that link to them cannot put the reader's language
 * in the path (`/{locale}/...` would make every installed app hand the link to
 * the browser). They carry `?lang=<locale>` instead, and the middleware sends
 * the browser to `/{lang}{path}`, ahead of the locale cookie: the link was
 * written for this reader, the cookie may be someone else's on a shared
 * machine or from an old visit. The backend's side is `websiteLink`
 * (apps/food-waste-backend/src/common/utils/website-link.ts).
 */
import { LINK_LANGUAGE_PARAM } from '@foodwaste/shared';
import { NextRequest, NextResponse } from 'next/server';

// next-intl's middleware is a separate concern: a pass-through, so a response
// with no Location header means "not redirected here".
jest.mock('next-intl/middleware', () => ({
  __esModule: true,
  default: () => () => NextResponse.next(),
}));

function requestFor(path: string, cookies: Record<string, string> = {}): NextRequest {
  const request = new NextRequest(new URL(path, 'https://example.test'));
  for (const [name, value] of Object.entries(cookies)) {
    request.cookies.set(name, value);
  }
  return request;
}

async function runMiddleware(request: NextRequest): Promise<Response> {
  const mod = (await import('../middleware')) as {
    default: (req: NextRequest) => Promise<Response>;
  };
  return mod.default(request);
}

/** Where the response sends the browser, as path + query; '' when it does not redirect. */
function target(response: Response): string {
  const location = response.headers.get('location');
  if (!location) return '';
  const url = new URL(location);
  return `${url.pathname}${url.search}`;
}

describe('middleware: ?lang= on a path with no locale', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('reads the parameter the backend writes (LINK_LANGUAGE_PARAM, the shared name)', async () => {
    const response = await runMiddleware(
      requestFor(`/verify-email?token=t1&${LINK_LANGUAGE_PARAM}=ar`, { NEXT_LOCALE: 'fr' }),
    );
    expect(target(response)).toBe('/ar/verify-email?token=t1');
  });

  it.each([
    ['/verify-email?token=abc123&lang=fr', '/fr/verify-email?token=abc123'],
    ['/reset-password?token=abc123&lang=ar', '/ar/reset-password?token=abc123'],
    ['/login?lang=en', '/en/login'],
    // `lang` first, and a token with the characters a token can carry.
    ['/reset-password?lang=fr&token=a.b-c_d%2Be', '/fr/reset-password?token=a.b-c_d%2Be'],
  ])('%s goes to %s: the language in the path, lang dropped, the rest kept', async (from, to) => {
    const response = await runMiddleware(requestFor(from));

    expect(response.status).toBe(307);
    expect(target(response)).toBe(to);
  });

  it('keeps every other query parameter, in order', async () => {
    const response = await runMiddleware(
      requestFor('/verify-email?token=t1&lang=ar&utm_source=email&ref=x'),
    );
    expect(target(response)).toBe('/ar/verify-email?token=t1&utm_source=email&ref=x');
  });

  it('wins over the locale cookie: the link was written for this reader', async () => {
    const response = await runMiddleware(
      requestFor('/verify-email?token=t1&lang=fr', { NEXT_LOCALE: 'ar' }),
    );
    expect(target(response)).toBe('/fr/verify-email?token=t1');
  });

  it('sends the bare root to the locale home', async () => {
    const response = await runMiddleware(requestFor('/?lang=ar'));
    expect(target(response)).toBe('/ar');
  });

  it.each(['zz', 'FR', '', 'fr-TN', '../en'])(
    'an invalid lang (%j) changes nothing: no redirect without a cookie',
    async lang => {
      const response = await runMiddleware(
        requestFor(`/verify-email?token=t1&lang=${encodeURIComponent(lang)}`),
      );
      expect(target(response)).toBe('');
    },
  );

  it('an invalid lang changes nothing: the cookie redirect runs as before', async () => {
    const response = await runMiddleware(
      requestFor('/verify-email?token=t1&lang=zz', { NEXT_LOCALE: 'ar' }),
    );
    expect(target(response)).toBe('/ar/verify-email?token=t1&lang=zz');
  });

  it.each([
    ['/verify-email?lang=zz&token=t1&lang=fr', '/fr/verify-email?token=t1'],
    ['/verify-email?lang=&lang=ar&token=t1', '/ar/verify-email?token=t1'],
    // The first valid one wins, and every lang goes.
    ['/login?lang=fr&lang=ar', '/fr/login'],
    ['/reset-password?token=t1&lang=fr&lang=zz', '/fr/reset-password?token=t1'],
  ])('repeated lang: %s goes to %s', async (from, to) => {
    const response = await runMiddleware(requestFor(from));
    expect(target(response)).toBe(to);
  });

  it('a path that already has its locale is left alone, lang and all', async () => {
    const response = await runMiddleware(requestFor('/en/verify-email?token=t1&lang=fr'));
    expect(target(response)).toBe('');
  });
});
