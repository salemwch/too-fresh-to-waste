/**
 * Access-token signing keys (audit F-07).
 *
 * Access tokens were HS256, signed and verified with `JWT_SECRET`. The web edge
 * verifies them too, so that secret had to be copied into Vercel, where anyone
 * who can read its environment can mint a token for any user, admins included.
 *
 * With `JWT_ACCESS_PRIVATE_KEY` / `JWT_ACCESS_PUBLIC_KEY` set (an EC P-256 pair),
 * access tokens are ES256: only the backend holds the private key, and the edge
 * verifies with the public key, which grants nothing. ES256 rather than EdDSA
 * because jsonwebtoken (Nest's signer) does not implement EdDSA; jose at the
 * edge supports both.
 *
 * Unset, behaviour is exactly what it was (HS256 with `JWT_SECRET`), so the
 * code can ship before the keys exist. Once the pair is set, only ES256 is
 * accepted unless `JWT_ACCEPT_LEGACY_HS256=true` is set for the switch: off by
 * default, so a forgotten flag leaves the old secret unable to mint anything.
 * Without it, an HS256 token issued before the switch fails once and the client
 * refreshes (refresh tokens keep their own secret). Rollout:
 * docs/runbooks/access-token-keys.md.
 *
 * Every verifier chooses the key from the token's own header and accepts only
 * that algorithm, so an HS256 token can never be checked against the public key
 * (the classic algorithm-confusion forgery) and `alg: none` is never accepted.
 *
 * Only access tokens move. The MFA step token, CSRF HMAC and refresh tokens
 * keep their own secrets.
 */
import { createHash, createPrivateKey, createPublicKey, type KeyObject } from 'node:crypto';

import { JsonWebTokenError } from '@nestjs/jwt';

import type { ConfigService } from '@nestjs/config';
import type { JwtService, JwtSignOptions, JwtVerifyOptions } from '@nestjs/jwt';

const ACCESS_TOKEN_ALGORITHM = 'ES256';
const LEGACY_ACCESS_TOKEN_ALGORITHM = 'HS256';

type AccessTokenAlgorithm = typeof ACCESS_TOKEN_ALGORITHM | typeof LEGACY_ACCESS_TOKEN_ALGORITHM;

export interface AccessTokenKeyPair {
  privateKey: string;
  publicKey: string;
  /** First 16 hex of the SHA-256 of the public key; sent as `kid`. */
  keyId: string;
}

/** A PEM read from an env var: real newlines, or `\n` escapes from a one-line value. */
function normalizePem(value: string): string {
  return value.replace(/\\n/g, '\n').trim();
}

function present(value: string | undefined): value is string {
  return value !== undefined && value.trim() !== '';
}

function assertP256(key: KeyObject, name: string): void {
  if (key.asymmetricKeyType !== 'ec' || key.asymmetricKeyDetails?.namedCurve !== 'prime256v1') {
    throw new Error(`${name} must be an EC P-256 key (ES256)`);
  }
}

/**
 * The configured pair, checked, or null when neither key is set. Throws on one
 * key without the other, a key that does not parse, the wrong curve, or a
 * public key that does not belong to the private key.
 */
export function parseAccessTokenKeyPair(
  privatePem: string | undefined,
  publicPem: string | undefined,
): AccessTokenKeyPair | null {
  if (!present(privatePem) && !present(publicPem)) {
    return null;
  }
  if (!present(privatePem) || !present(publicPem)) {
    throw new Error('JWT_ACCESS_PRIVATE_KEY and JWT_ACCESS_PUBLIC_KEY must be set together');
  }

  let privateKey: KeyObject;
  let publicKey: KeyObject;
  try {
    privateKey = createPrivateKey(normalizePem(privatePem));
  } catch {
    throw new Error('JWT_ACCESS_PRIVATE_KEY is not a valid PEM private key');
  }
  try {
    publicKey = createPublicKey(normalizePem(publicPem));
  } catch {
    throw new Error('JWT_ACCESS_PUBLIC_KEY is not a valid PEM public key');
  }
  assertP256(privateKey, 'JWT_ACCESS_PRIVATE_KEY');
  assertP256(publicKey, 'JWT_ACCESS_PUBLIC_KEY');

  const given = publicKey.export({ type: 'spki', format: 'der' });
  const derived = createPublicKey(privateKey).export({ type: 'spki', format: 'der' });
  if (!given.equals(derived)) {
    throw new Error('JWT_ACCESS_PUBLIC_KEY does not belong to JWT_ACCESS_PRIVATE_KEY');
  }

  return {
    privateKey: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicKey: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
    keyId: createHash('sha256').update(given).digest('hex').slice(0, 16),
  };
}

interface AccessTokenSettings {
  keys: AccessTokenKeyPair | null;
  legacySecret: string;
  acceptLegacy: boolean;
}

// Parsing a PEM is not free; config does not change while the process runs.
let cached: { inputs: string; settings: AccessTokenSettings } | null = null;

function accessTokenSettings(config: ConfigService): AccessTokenSettings {
  const privatePem = config.get<string>('JWT_ACCESS_PRIVATE_KEY');
  const publicPem = config.get<string>('JWT_ACCESS_PUBLIC_KEY');
  const legacySecret = config.get<string>('JWT_SECRET') ?? '';
  // Off unless explicitly true: the legacy window must be opened on purpose.
  const acceptLegacy = String(config.get<boolean | string>('JWT_ACCEPT_LEGACY_HS256')) === 'true';

  const inputs = JSON.stringify([privatePem, publicPem, legacySecret, acceptLegacy]);
  if (cached?.inputs !== inputs) {
    cached = {
      inputs,
      settings: {
        keys: parseAccessTokenKeyPair(privatePem, publicPem),
        legacySecret,
        acceptLegacy,
      },
    };
  }
  return cached.settings;
}

/** Algorithms an access token may carry under this config. */
export function acceptedAccessTokenAlgorithms(config: ConfigService): AccessTokenAlgorithm[] {
  const { keys, acceptLegacy } = accessTokenSettings(config);
  if (keys === null) {
    return [LEGACY_ACCESS_TOKEN_ALGORITHM];
  }
  return acceptLegacy
    ? [ACCESS_TOKEN_ALGORITHM, LEGACY_ACCESS_TOKEN_ALGORITHM]
    : [ACCESS_TOKEN_ALGORITHM];
}

/** How to sign a new access token: ES256 when the pair is configured. */
export function accessTokenSignOptions(
  config: ConfigService,
  expiresIn: NonNullable<JwtSignOptions['expiresIn']>,
): JwtSignOptions {
  const { keys, legacySecret } = accessTokenSettings(config);
  if (keys !== null) {
    // `secret`, not `privateKey`: @nestjs/jwt picks the module-level secret
    // (JWT_SECRET in AuthModule) before a per-call privateKey, so passing
    // privateKey signed ES256 with the HMAC secret and failed. A per-call
    // `secret` wins over both, and jsonwebtoken takes a PEM there.
    return {
      secret: keys.privateKey,
      algorithm: ACCESS_TOKEN_ALGORITHM,
      keyid: keys.keyId,
      expiresIn,
    };
  }
  return { secret: legacySecret, algorithm: LEGACY_ACCESS_TOKEN_ALGORITHM, expiresIn };
}

/**
 * The `alg` of a JWT's header, read without trusting anything else in it; the
 * signature is checked afterwards with the key this choice selects.
 */
function headerAlgorithm(token: string): string | undefined {
  const [encodedHeader] = token.split('.');
  if (encodedHeader === undefined || encodedHeader === '') {
    return undefined;
  }
  try {
    const header = JSON.parse(Buffer.from(encodedHeader, 'base64url').toString('utf8')) as unknown;
    if (typeof header !== 'object' || header === null) {
      return undefined;
    }
    const alg = (header as Record<string, unknown>)['alg'];
    return typeof alg === 'string' ? alg : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The key and the single algorithm to verify this token with, chosen from its
 * header. Throws for any algorithm this config does not accept.
 */
function accessTokenVerifyOptions(
  config: ConfigService,
  token: string,
  extra: Omit<JwtVerifyOptions, 'secret' | 'publicKey' | 'algorithms'> = {},
): JwtVerifyOptions {
  const { keys, legacySecret } = accessTokenSettings(config);
  const algorithm = headerAlgorithm(token);
  const accepted: string[] = acceptedAccessTokenAlgorithms(config);

  if (algorithm === undefined || !accepted.includes(algorithm)) {
    // jsonwebtoken's own error for this ("invalid algorithm"), so the auth
    // guard reads an unreadable or foreign token as a failed verification,
    // not as a request that sent no token.
    throw new JsonWebTokenError(`Access token algorithm ${algorithm ?? 'unknown'} is not accepted`);
  }
  if (algorithm === ACCESS_TOKEN_ALGORITHM && keys !== null) {
    // `secret` for the same precedence reason as in accessTokenSignOptions.
    return { ...extra, secret: keys.publicKey, algorithms: [ACCESS_TOKEN_ALGORITHM] };
  }
  return { ...extra, secret: legacySecret, algorithms: [LEGACY_ACCESS_TOKEN_ALGORITHM] };
}

export async function verifyAccessToken(
  jwtService: JwtService,
  config: ConfigService,
  token: string,
  extra?: Omit<JwtVerifyOptions, 'secret' | 'publicKey' | 'algorithms'>,
): Promise<Record<string, unknown>> {
  const payload = await jwtService.verifyAsync<Record<string, unknown>>(
    token,
    accessTokenVerifyOptions(config, token, extra),
  );
  return payload;
}

export function verifyAccessTokenSync(
  jwtService: JwtService,
  config: ConfigService,
  token: string,
  extra?: Omit<JwtVerifyOptions, 'secret' | 'publicKey' | 'algorithms'>,
): Record<string, unknown> {
  return jwtService.verify<Record<string, unknown>>(
    token,
    accessTokenVerifyOptions(config, token, extra),
  );
}

/**
 * passport-jwt `secretOrKeyProvider`: the key for this token's algorithm, or
 * an error for any algorithm this config does not accept.
 */
export function accessTokenKeyProvider(config: ConfigService) {
  return (_request: unknown, rawJwtToken: string, done: (error: unknown, key?: string) => void) => {
    try {
      const options = accessTokenVerifyOptions(config, rawJwtToken);
      done(null, options.secret as string);
    } catch (error) {
      done(error);
    }
  };
}
