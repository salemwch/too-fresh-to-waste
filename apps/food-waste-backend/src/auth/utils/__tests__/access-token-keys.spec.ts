/**
 * Access-token keys (audit F-07), with real keys and the real JwtService.
 *
 * The cases that matter most are the forgeries: an HS256 token signed with the
 * public key as its HMAC secret (algorithm confusion), `alg: none`, a token
 * from another key pair, and a legacy token once legacy is switched off.
 */
import { generateKeyPairSync } from 'node:crypto';

import { JwtService } from '@nestjs/jwt';

import {
  acceptedAccessTokenAlgorithms,
  accessTokenKeyProvider,
  accessTokenSignOptions,
  parseAccessTokenKeyPair,
  verifyAccessToken,
  verifyAccessTokenSync,
} from '../access-token-keys';

import type { ConfigService } from '@nestjs/config';

const JWT_SECRET = 'a-legacy-hs256-secret-that-is-long-enough-0123456789'; // gitleaks:allow - test-only
const CLAIMS = { sub: '64b7f0c2a1b2c3d4e5f60718', email: 'amel@lac.tn', role: 'merchant' };

const pemPair = (namedCurve = 'P-256') => {
  const { privateKey, publicKey } = generateKeyPairSync('ec', {
    namedCurve,
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  return { privateKey, publicKey };
};

const PAIR = pemPair();
const OTHER_PAIR = pemPair();

const configWith = (values: Record<string, unknown>): ConfigService =>
  ({ get: (key: string) => values[key] }) as unknown as ConfigService;

const LEGACY_ONLY = configWith({ JWT_SECRET });
/** The key pair with the switch window open. */
const WITH_KEYS = configWith({
  JWT_SECRET,
  JWT_ACCESS_PRIVATE_KEY: PAIR.privateKey,
  JWT_ACCESS_PUBLIC_KEY: PAIR.publicKey,
  JWT_ACCEPT_LEGACY_HS256: true,
});
/** The key pair with the flag unset: the default, ES256 only. */
const KEYS_NO_LEGACY = configWith({
  JWT_SECRET,
  JWT_ACCESS_PRIVATE_KEY: PAIR.privateKey,
  JWT_ACCESS_PUBLIC_KEY: PAIR.publicKey,
});

// Built as AuthModule builds it: JWT_SECRET is the module-level secret, which
// @nestjs/jwt prefers over a per-call privateKey/publicKey.
const jwt = new JwtService({ secret: JWT_SECRET });

/** Signs whatever a test asks for, with no module secret to fall back on. */
const forger = new JwtService();
const rawSign = (
  claims: Record<string, unknown>,
  secret: string,
  options: { algorithm: 'HS256' | 'ES256'; expiresIn?: number },
): string => forger.sign(claims, { secret, ...options });

/** An unsigned token: header {alg: none}, no signature. */
const unsignedToken = (claims: Record<string, unknown>): string => {
  const [header, payload] = [{ alg: 'none', typ: 'JWT' }, claims].map(part =>
    Buffer.from(JSON.stringify(part)).toString('base64url'),
  );
  return `${header ?? ''}.${payload ?? ''}.`;
};

const signWith = async (config: ConfigService): Promise<string> => {
  const token = await jwt.signAsync(CLAIMS, accessTokenSignOptions(config, 900));
  return token;
};

const headerOf = (token: string) =>
  JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString()) as Record<
    string,
    unknown
  >;

describe('access-token keys', () => {
  describe('with no key pair configured', () => {
    it('signs and verifies HS256 with JWT_SECRET, exactly as before', async () => {
      const token = await signWith(LEGACY_ONLY);

      expect(headerOf(token)['alg']).toBe('HS256');
      await expect(verifyAccessToken(jwt, LEGACY_ONLY, token)).resolves.toMatchObject(CLAIMS);
      expect(acceptedAccessTokenAlgorithms(LEGACY_ONLY)).toEqual(['HS256']);
    });

    it('refuses an ES256 token it has no key for', async () => {
      const token = await signWith(WITH_KEYS);

      await expect(verifyAccessToken(jwt, LEGACY_ONLY, token)).rejects.toThrow();
    });
  });

  describe('with the key pair configured', () => {
    it('signs ES256 with a key id, and verifies with the public key', async () => {
      const token = await signWith(WITH_KEYS);
      const header = headerOf(token);

      expect(header['alg']).toBe('ES256');
      expect(header['kid']).toMatch(/^[0-9a-f]{16}$/);
      await expect(verifyAccessToken(jwt, WITH_KEYS, token)).resolves.toMatchObject(CLAIMS);
    });

    it('still accepts a legacy HS256 token while legacy is allowed', async () => {
      const legacy = await signWith(LEGACY_ONLY);

      await expect(verifyAccessToken(jwt, WITH_KEYS, legacy)).resolves.toMatchObject(CLAIMS);
    });

    it('refuses a legacy HS256 token by default, when the window is not opened', async () => {
      const legacy = await signWith(LEGACY_ONLY);

      expect(acceptedAccessTokenAlgorithms(KEYS_NO_LEGACY)).toEqual(['ES256']);
      await expect(verifyAccessToken(jwt, KEYS_NO_LEGACY, legacy)).rejects.toThrow();
    });

    it.each([
      ['legacy allowed', WITH_KEYS],
      ['legacy off', KEYS_NO_LEGACY],
    ])(
      'refuses an HS256 token signed with the public key as its secret (%s)',
      async (_l, config) => {
        // The algorithm-confusion forgery: the public key is public.
        const forged = rawSign(CLAIMS, PAIR.publicKey, { algorithm: 'HS256', expiresIn: 900 });

        await expect(verifyAccessToken(jwt, config, forged)).rejects.toThrow();
      },
    );

    it('refuses an unsigned alg:none token', async () => {
      const unsigned = unsignedToken(CLAIMS);

      await expect(verifyAccessToken(jwt, WITH_KEYS, unsigned)).rejects.toThrow();
    });

    it('refuses an ES256 token signed by another key pair', async () => {
      const foreign = rawSign(CLAIMS, OTHER_PAIR.privateKey, {
        algorithm: 'ES256',
        expiresIn: 900,
      });

      await expect(verifyAccessToken(jwt, WITH_KEYS, foreign)).rejects.toThrow();
    });

    it('refuses an expired token, but lets logout read one with ignoreExpiration', async () => {
      const expired = rawSign(
        { ...CLAIMS, exp: Math.floor(Date.now() / 1000) - 60 },
        PAIR.privateKey,
        { algorithm: 'ES256' },
      );

      await expect(verifyAccessToken(jwt, WITH_KEYS, expired)).rejects.toThrow();
      expect(
        verifyAccessTokenSync(jwt, WITH_KEYS, expired, { ignoreExpiration: true }),
      ).toMatchObject(CLAIMS);
    });
  });

  describe('the passport key provider', () => {
    const keyFor = async (config: ConfigService, token: string) => {
      const result = await new Promise<{ error: unknown; key?: string }>(resolve => {
        accessTokenKeyProvider(config)({}, token, (error, key) =>
          resolve({ error, ...(key !== undefined ? { key } : {}) }),
        );
      });
      return result;
    };

    it('hands the public key for ES256 and the secret for legacy HS256', async () => {
      const es = await keyFor(WITH_KEYS, await signWith(WITH_KEYS));
      const hs = await keyFor(WITH_KEYS, await signWith(LEGACY_ONLY));

      expect(es.error).toBeNull();
      expect(es.key).toContain('BEGIN PUBLIC KEY');
      expect(hs.key).toBe(JWT_SECRET);
    });

    it('reports an error, and no key, for an algorithm the config refuses', async () => {
      const result = await keyFor(KEYS_NO_LEGACY, await signWith(LEGACY_ONLY));

      expect(result.error).toBeInstanceOf(Error);
      expect(result.key).toBeUndefined();
    });
  });

  describe('parseAccessTokenKeyPair', () => {
    it('is null when neither key is set', () => {
      expect(parseAccessTokenKeyPair(undefined, '')).toBeNull();
    });

    it('accepts PEMs pasted on one line with \\n escapes', () => {
      const oneLine = (pem: string) => pem.trim().replace(/\n/g, '\\n');

      expect(parseAccessTokenKeyPair(oneLine(PAIR.privateKey), oneLine(PAIR.publicKey))).toEqual(
        expect.objectContaining({ keyId: expect.stringMatching(/^[0-9a-f]{16}$/) }),
      );
    });

    it.each([
      ['only the private key', PAIR.privateKey, undefined, /set together/],
      ['only the public key', undefined, PAIR.publicKey, /set together/],
      ['a private key that is not PEM', 'not-a-key', PAIR.publicKey, /PRIVATE_KEY is not a valid/],
      ['a public key that is not PEM', PAIR.privateKey, 'not-a-key', /PUBLIC_KEY is not a valid/],
      ['a public key from another pair', PAIR.privateKey, OTHER_PAIR.publicKey, /does not belong/],
      ['a P-384 pair', pemPair('P-384').privateKey, pemPair('P-384').publicKey, /EC P-256/],
    ])('refuses %s', (_label, privatePem, publicPem, message) => {
      expect(() => parseAccessTokenKeyPair(privatePem, publicPem)).toThrow(message);
    });
  });
});
