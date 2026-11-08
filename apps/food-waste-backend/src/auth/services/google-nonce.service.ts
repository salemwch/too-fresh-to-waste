import { createHash, randomBytes, timingSafeEqual } from 'crypto';

import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';

import { appError } from '../../common/errors';
import { RedisService } from '../../redis/redis.service';

/**
 * The cookie that binds a web Google sign-in to the browser that asked for its
 * nonce. HttpOnly: page scripts never read it; the nonce they pass to Google
 * comes from the response body.
 */
export const GOOGLE_NONCE_COOKIE = 'g_nonce';

/** Scope of the cookie: the auth routes, the only ones that read it. */
export const GOOGLE_NONCE_COOKIE_PATH = '/api/v1/auth';

/**
 * How long an issued nonce stays usable: one hour, the lifetime of the Google
 * ID token that carries it. The web asks Google at the first sign-up step and
 * submits after the business steps, which can take longer than a few minutes.
 */
export const GOOGLE_NONCE_TTL_SECONDS = 60 * 60;

const NONCE_BYTES = 32;
const KEY_PREFIX = 'google-nonce:';

const sha256 = (value: string): Buffer => createHash('sha256').update(value, 'utf8').digest();

/** The Redis key of a nonce: its SHA-256, so Redis never holds a usable nonce. */
export function googleNonceKey(nonce: string): string {
  return `${KEY_PREFIX}${sha256(nonce).toString('hex')}`;
}

/**
 * Constant-time equality of two nonces. Both sides are hashed first, so the
 * comparison has a fixed length and leaks neither content nor length.
 */
export function noncesMatch(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b));
}

/**
 * Single-use nonces for Sign In With Google on the web (OpenID Connect
 * `nonce`): a leaked ID token cannot be replayed, because the nonce it carries
 * is consumed by the first request that presents it.
 */
@Injectable()
export class GoogleNonceService {
  private readonly logger = new Logger(GoogleNonceService.name);

  constructor(private readonly redisService: RedisService) {}

  /** A fresh nonce, stored hashed with a one-hour life. 503 when Redis is down. */
  async issue(): Promise<string> {
    const nonce = randomBytes(NONCE_BYTES).toString('base64url');
    try {
      const client = await this.redisService.getClient();
      await client.set(googleNonceKey(nonce), '1', { EX: GOOGLE_NONCE_TTL_SECONDS, NX: true });
    } catch (error) {
      this.logger.error('Could not store a Google sign-in nonce', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw new ServiceUnavailableException(appError('SERVICE_UNAVAILABLE'));
    }
    return nonce;
  }

  /**
   * Consumes the nonce (GETDEL): true only for the one request that removed a
   * live entry. An expired, unknown or already used nonce is false. 503 when
   * Redis is down: a nonce that cannot be checked is never accepted.
   */
  async consume(nonce: string): Promise<boolean> {
    try {
      const client = await this.redisService.getClient();
      const held = await client.getDel(googleNonceKey(nonce));
      return held !== null;
    } catch (error) {
      this.logger.error('Could not check a Google sign-in nonce', {
        error: error instanceof Error ? error.message : String(error),
      });
      throw new ServiceUnavailableException(appError('SERVICE_UNAVAILABLE'));
    }
  }
}
