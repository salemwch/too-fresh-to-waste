/**
 * @jest-environment node
 */

/**
 * Middleware contract tests.
 *
 * Written against Next 15 *before* the Next 16 upgrade, deliberately: a test
 * written afterwards only captures post-upgrade behaviour and proves nothing
 * about what was preserved. These have to pass on both sides.
 *
 * The JWTs here are signed with the real `jose`, not a mocked verifier. The
 * whole point of this middleware is that it does Edge-compatible crypto, and a
 * suite that mocks `jwtVerify` would still pass if the verification broke
 * entirely - which is exactly the failure the Next 16 runtime change could
 * cause. Only `next-intl/middleware` is stubbed, because its own behaviour is
 * not what is under test here.
 */
import { exportPKCS8, exportSPKI, generateKeyPair, SignJWT, type KeyLike } from 'jose';
import { NextRequest, NextResponse } from 'next/server';

const JWT_SECRET = 'test-secret-that-is-long-enough-for-hs256-signing'; // gitleaks:allow - test-only HS256 secret

// next-intl's middleware is a separate concern; stub it to a pass-through so
// the assertions below are about auth, redirects and locale only.
jest.mock('next-intl/middleware', () => ({
  __esModule: true,
  default: () => () => NextResponse.next(),
}));

/** Sign a token the way the NestJS backend does: `sub` + `role`. */
async function signToken(
  claims: Record<string, unknown>,
  { expiresIn = '1h', secret = JWT_SECRET }: { expiresIn?: string; secret?: string } = {},
): Promise<string> {
  return new SignJWT(claims)
    .setProtectedHeader({ alg: 'HS256' })
    .setIssuedAt()
    .setExpirationTime(expiresIn)
    .sign(new TextEncoder().encode(secret));
}

function requestFor(path: string, cookies: Record<string, string> = {}): NextRequest {
  const request = new NextRequest(new URL(path, 'https://example.test'));
  for (const [name, value] of Object.entries(cookies)) {
    request.cookies.set(name, value);
  }
  return request;
}

/** Import fresh so each test picks up the current process.env. */
async function runMiddleware(request: NextRequest): Promise<Response> {
  const mod = (await import('../middleware')) as {
    default: (req: NextRequest) => Promise<Response>;
  };
  return mod.default(request);
}

function locationOf(response: Response): string {
  return response.headers.get('location') ?? '';
}

describe('middleware', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv, JWT_SECRET, NODE_ENV: 'test' } as NodeJS.ProcessEnv;
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  // ── Unauthenticated access to protected routes ────────────────────────────
  describe('unauthenticated access', () => {
    it.each([
      ['/en/merchant/dashboard', 'en'],
      ['/fr/merchant/offers', 'fr'],
      ['/ar/admin/users', 'ar'],
    ])('redirects %s to the login page for that locale', async (path, locale) => {
      const response = await runMiddleware(requestFor(path));

      expect(response.status).toBe(307);
      expect(locationOf(response)).toContain(`/${locale}/login`);
    });

    it('preserves the attempted path as callbackUrl so login can return there', async () => {
      const response = await runMiddleware(requestFor('/en/merchant/offers'));

      expect(locationOf(response)).toContain(
        `callbackUrl=${encodeURIComponent('/en/merchant/offers')}`,
      );
    });

    it('tries a silent refresh instead of login when a refresh token is present', async () => {
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { refresh_token: 'opaque-refresh-token' }),
      );

      expect(locationOf(response)).toContain('/api/auth/silent-refresh');
      expect(locationOf(response)).toContain(
        `redirect=${encodeURIComponent('/en/merchant/dashboard')}`,
      );
    });

    it('leaves public marketing routes alone', async () => {
      const response = await runMiddleware(requestFor('/en/consumer'));

      // Passes through to next-intl rather than redirecting to login.
      expect(response.headers.get('location')).toBeNull();
    });
  });

  // ── Authenticated access and role-based routing ───────────────────────────
  describe('authenticated access', () => {
    it('lets a merchant reach a merchant route', async () => {
      const token = await signToken({ sub: 'user-1', role: 'merchant' });
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(response.headers.get('location')).toBeNull();
    });

    it.each([
      ['merchant', '/en/merchant/dashboard'],
      ['location_manager', '/en/merchant/dashboard'],
      ['admin', '/en/admin/dashboard'],
      ['moderator', '/en/admin/dashboard'],
    ])('sends a signed-in %s from the root to their dashboard', async (role, expected) => {
      const token = await signToken({ sub: 'user-1', role });
      const response = await runMiddleware(requestFor('/en', { access_token: token }));

      expect(locationOf(response)).toContain(expected);
    });

    it('leaves a consumer on the root - only staff roles are redirected', async () => {
      const token = await signToken({ sub: 'user-1', role: 'consumer' });
      const response = await runMiddleware(requestFor('/en', { access_token: token }));

      expect(response.headers.get('location')).toBeNull();
    });

    it('redirects a signed-in merchant away from the login page', async () => {
      const token = await signToken({ sub: 'user-1', role: 'merchant' });
      const response = await runMiddleware(requestFor('/en/login', { access_token: token }));

      expect(locationOf(response)).toContain('/en/merchant/dashboard');
    });
  });

  // ── Token validity: every one of these must fail closed ───────────────────
  describe('invalid sessions are treated as unauthenticated', () => {
    it('rejects an expired token', async () => {
      const token = await signToken({ sub: 'user-1', role: 'merchant' }, { expiresIn: '-1h' });
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });

    it('rejects a token signed with the wrong secret', async () => {
      const token = await signToken(
        { sub: 'user-1', role: 'merchant' },
        { secret: 'a-completely-different-secret-value-here' },
      );
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });

    it('rejects a malformed token', async () => {
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: 'not-a-jwt' }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });

    it('rejects a token carrying no role', async () => {
      const token = await signToken({ sub: 'user-1' });
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });

    it('rejects a token carrying no subject', async () => {
      const token = await signToken({ role: 'merchant' });
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });

    /*
     * Security: a missing JWT_SECRET must deny, never allow. If this ever
     * inverts, a misconfigured deploy would hand every protected route to
     * anonymous traffic - the worst possible direction for this bug.
     */
    it('denies access when JWT_SECRET is not configured', async () => {
      delete process.env.JWT_SECRET;

      const token = await signToken({ sub: 'user-1', role: 'merchant' });
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );

      expect(locationOf(response)).toContain('/en/login');
    });
  });

  // ── ES256 with the backend's public key (audit F-07) ─────────────────────
  // With JWT_ACCESS_PUBLIC_KEY set, Vercel needs no secret that can sign a
  // token, and only ES256 tokens from the backend's private key pass.
  describe('ES256 with the public key configured', () => {
    let privateKey: KeyLike;
    let publicPem: string;
    let otherPrivateKey: KeyLike;

    const signEs256 = async (
      claims: Record<string, unknown>,
      key: KeyLike = privateKey,
      expiresIn = '1h',
    ): Promise<string> => {
      const token = await new SignJWT(claims)
        .setProtectedHeader({ alg: 'ES256' })
        .setIssuedAt()
        .setExpirationTime(expiresIn)
        .sign(key);
      return token;
    };

    beforeAll(async () => {
      const pair = await generateKeyPair('ES256', { extractable: true });
      privateKey = pair.privateKey;
      publicPem = await exportSPKI(pair.publicKey);
      otherPrivateKey = (await generateKeyPair('ES256', { extractable: true })).privateKey;
      // Keeps the PKCS8 export path compiled; the backend holds this half.
      await exportPKCS8(privateKey);
    });

    beforeEach(() => {
      process.env = {
        ...process.env,
        JWT_ACCESS_PUBLIC_KEY: publicPem,
      } as NodeJS.ProcessEnv;
      delete process.env.JWT_SECRET;
    });

    const merchantRoute = async (token: string) => {
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', { access_token: token }),
      );
      return response;
    };

    it('lets an ES256 token from the backend through, with no JWT_SECRET set', async () => {
      const response = await merchantRoute(await signEs256({ sub: 'user-1', role: 'merchant' }));

      expect(response.headers.get('location')).toBeNull();
    });

    it('accepts the public key pasted on one line with \\n escapes', async () => {
      process.env.JWT_ACCESS_PUBLIC_KEY = publicPem.trim().replace(/\n/g, '\\n');

      const response = await merchantRoute(await signEs256({ sub: 'user-1', role: 'merchant' }));

      expect(response.headers.get('location')).toBeNull();
    });

    it('refuses an HS256 token once JWT_SECRET is gone from the edge', async () => {
      const response = await merchantRoute(await signToken({ sub: 'user-1', role: 'merchant' }));

      expect(locationOf(response)).toContain('/en/login');
    });

    it('accepts both algorithms during the switch, while JWT_SECRET is still set', async () => {
      process.env.JWT_SECRET = JWT_SECRET;

      const hs = await merchantRoute(await signToken({ sub: 'user-1', role: 'merchant' }));
      const es = await merchantRoute(await signEs256({ sub: 'user-1', role: 'merchant' }));

      expect(hs.headers.get('location')).toBeNull();
      expect(es.headers.get('location')).toBeNull();
    });

    it.each([
      ['with JWT_SECRET set', true],
      ['without JWT_SECRET', false],
    ])(
      'refuses an HS256 token signed with the public key as its secret (%s)',
      async (_label, withSecret) => {
        if (withSecret) {
          process.env.JWT_SECRET = JWT_SECRET;
        }
        const forged = await signToken({ sub: 'user-1', role: 'admin' }, { secret: publicPem });

        expect(locationOf(await merchantRoute(forged))).toContain('/en/login');
      },
    );

    it('sends to login, not into another refresh, when a just-refreshed token is still refused', async () => {
      // e.g. the API signs with a key the edge does not have.
      const foreign = await signEs256({ sub: 'user-1', role: 'merchant' }, otherPrivateKey);
      const response = await runMiddleware(
        requestFor('/en/merchant/dashboard', {
          access_token: foreign,
          refresh_token: 'a-refresh-token',
          silent_refresh_tried: '1',
        }),
      );

      expect(locationOf(response)).toContain('/en/login');
      expect(locationOf(response)).not.toContain('silent-refresh');
    });

    it('refuses an ES256 token from another key pair', async () => {
      const foreign = await signEs256({ sub: 'user-1', role: 'merchant' }, otherPrivateKey);

      expect(locationOf(await merchantRoute(foreign))).toContain('/en/login');
    });

    it('refuses an expired ES256 token', async () => {
      const expired = await signEs256({ sub: 'user-1', role: 'merchant' }, privateKey, '-1h');

      expect(locationOf(await merchantRoute(expired))).toContain('/en/login');
    });

    it('fails closed when the configured public key does not parse', async () => {
      process.env.JWT_ACCESS_PUBLIC_KEY = 'not-a-public-key';

      const response = await merchantRoute(await signEs256({ sub: 'user-1', role: 'merchant' }));

      expect(locationOf(response)).toContain('/en/login');
    });
  });

  // ── Locale handling ───────────────────────────────────────────────────────
  describe('locale handling', () => {
    it.each(['en', 'fr', 'ar'])(
      'redirects an unprefixed path to the %s locale cookie preference',
      async locale => {
        const response = await runMiddleware(requestFor('/consumer', { NEXT_LOCALE: locale }));

        expect(response.status).toBe(307);
        expect(locationOf(response)).toContain(`/${locale}/consumer`);
      },
    );

    it('ignores an unrecognised locale cookie rather than redirecting to it', async () => {
      const response = await runMiddleware(requestFor('/consumer', { NEXT_LOCALE: 'zz' }));

      expect(locationOf(response)).not.toContain('/zz/');
    });

    it('preserves query parameters when redirecting to the cookie locale', async () => {
      const response = await runMiddleware(
        requestFor('/consumer?ref=newsletter', { NEXT_LOCALE: 'fr' }),
      );

      expect(locationOf(response)).toContain('ref=newsletter');
    });

    it('writes the locale cookie back with Lax same-site and a one-year max-age', async () => {
      const response = await runMiddleware(requestFor('/fr/consumer'));

      const setCookie = response.headers.get('set-cookie') ?? '';
      expect(setCookie).toContain('NEXT_LOCALE=fr');
      expect(setCookie.toLowerCase()).toContain('samesite=lax');
      expect(setCookie).toContain('Max-Age=31536000');
      expect(setCookie).toContain('Path=/');
    });
  });

  // ── Brotli request bodies (CVE-2026-111497) ───────────────────────────────
  describe('Brotli request bodies', () => {
    const sentAs = (path: string, encoding: string, cookies: Record<string, string> = {}) => {
      const request = new NextRequest(new URL(path, 'https://example.test'), {
        method: 'POST',
        headers: { 'content-encoding': encoding },
      });
      for (const [name, value] of Object.entries(cookies)) request.cookies.set(name, value);
      return request;
    };

    it.each([
      ['/en/merchant/offers', 'br'],
      ['/fr', 'gzip, BR'],
      ['/api/v1/orders', 'Br'],
      ['/consumer', 'br'],
    ])('refuses %s sent as "%s" with 415, before anything else runs', async (path, encoding) => {
      const token = await signToken({ sub: 'merchant-1', role: 'merchant' });

      const response = await runMiddleware(sentAs(path, encoding, { access_token: token }));

      expect(response.status).toBe(415);
      expect(locationOf(response)).toBe('');
      expect(response.headers.get('set-cookie')).toBeNull();
    });

    it('lets a gzip body through to the API proxy as before', async () => {
      const response = await runMiddleware(sentAs('/api/v1/orders', 'gzip'));

      expect(response.status).toBe(200);
      expect(response.headers.get('x-middleware-next')).toBe('1');
    });
  });
});
