/**
 * @jest-environment node
 */

/**
 * The session hint (lib/session-hint.ts): the middleware keeps a readable
 * `fw_has_session` cookie in step with the HttpOnly session cookies, so the
 * AuthProvider can skip GET /auth/me for a visitor who has no session.
 *
 * Outside production the cookies carry no __Host- prefix: `access_token`,
 * `refresh_token`.
 */
import { NextRequest, NextResponse } from 'next/server';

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

/** The Set-Cookie line for the hint, if the response writes one. */
function hintSetCookie(response: Response): string | undefined {
  return response.headers.getSetCookie().find(line => line.startsWith('fw_has_session='));
}

describe('middleware session hint', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it.each([
    ['a refresh cookie', { refresh_token: 'opaque' }],
    // Development scopes the refresh cookie to its endpoint, so a page request
    // only ever carries the access one.
    ['only an access cookie', { access_token: 'opaque' }],
  ])('sets the hint for a browser holding %s', async (_label, cookies) => {
    const line = hintSetCookie(await runMiddleware(requestFor('/fr/consumer', cookies)));

    expect(line).toMatch(/^fw_has_session=1;/);
    expect(line).toContain('Path=/');
    expect(line?.toLowerCase()).toContain('samesite=lax');
    // Readable by the page: that is its only use.
    expect(line?.toLowerCase()).not.toContain('httponly');
  });

  it('clears a hint left behind once the session cookies are gone', async () => {
    const line = hintSetCookie(
      await runMiddleware(requestFor('/fr/consumer', { fw_has_session: '1' })),
    );

    expect(line).toMatch(/^fw_has_session=;/);
    expect(line).toMatch(/Expires=Thu, 01 Jan 1970|Max-Age=0/);
  });

  it('writes nothing for an anonymous visitor: no hint, no session', async () => {
    const response = await runMiddleware(requestFor('/fr/consumer'));

    expect(hintSetCookie(response)).toBeUndefined();
  });

  it('writes nothing when the hint already matches the session', async () => {
    const response = await runMiddleware(
      requestFor('/fr/consumer', { refresh_token: 'opaque', fw_has_session: '1' }),
    );

    expect(hintSetCookie(response)).toBeUndefined();
  });

  it('marks a secure cookie in production', async () => {
    process.env = { ...originalEnv, NODE_ENV: 'production' } as NodeJS.ProcessEnv;
    const line = hintSetCookie(
      await runMiddleware(requestFor('/fr/consumer', { '__Host-refresh_token': 'opaque' })),
    );

    expect(line).toMatch(/^fw_has_session=1;/);
    expect(line).toContain('Secure');
  });
});
