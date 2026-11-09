import { createHash, randomBytes } from 'crypto';

import {
  BadRequestException,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { appError } from '../../common/errors';
import { RedisService } from '../../redis/redis.service';

import { MfaService } from './mfa.service';

/** How long a challenge can be answered: five minutes, as the step token before it. */
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;

/** Codes one challenge may be answered with; the next attempt deletes it. */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * How long a code that opened a session stays refused for that account. The
 * TOTP check accepts two 30-second steps either side of now (window 2), so a
 * code verifies for at most five steps: 150 seconds.
 */
export const MFA_USED_CODE_TTL_SECONDS = 5 * 30;

const CHALLENGE_BYTES = 32;
const CHALLENGE_PREFIX = 'mfa-challenge:';
const USED_CODE_PREFIX = 'mfa-used-code:';

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** The Redis key of a challenge: its SHA-256, so Redis never holds a usable token. */
export function mfaChallengeKey(mfaToken: string): string {
  return `${CHALLENGE_PREFIX}${sha256(mfaToken)}`;
}

/** The Redis key that marks a code as spent for one account (the code hashed). */
export function mfaUsedCodeKey(userId: string, code: string): string {
  return `${USED_CODE_PREFIX}${userId}:${sha256(code)}`;
}

/**
 * Counts one attempt on a live challenge, atomically: the account it was
 * issued to and the attempt number, or nil when there is no such challenge.
 * Past the cap the challenge is deleted in the same step. HINCRBY never runs
 * on a missing key, so an expired challenge is never recreated without a TTL.
 */
const COUNT_ATTEMPT_SCRIPT = `
local userId = redis.call('HGET', KEYS[1], 'userId')
if not userId then
  return nil
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if attempts > tonumber(ARGV[1]) then
  redis.call('DEL', KEYS[1])
end
return { userId, attempts }
`;

/** Who a challenge was issued to, as far as the gate needs to know. */
export interface MfaGateSubject {
  _id: { toString(): string };
  mfaSettings?: { isEnabled?: boolean } | null | undefined;
}

/**
 * The second step of a sign-in for an account with two-step verification on.
 *
 * `challengeFor` is the one gate every sign-in passes right before it would
 * issue tokens (password login and every Google route): with MFA on it returns
 * a challenge instead, and the caller issues nothing. `verify` is the only way
 * to turn that challenge into the account id a session may be issued for.
 *
 * A challenge is an opaque random token. Redis holds only its SHA-256, with the
 * account and an attempt count, for five minutes; it is spent by the first
 * right code, by the sixth attempt, or by its TTL. A code that opened a session
 * cannot open another one while it is still valid. Redis down: 503, never a
 * session without the check.
 */
@Injectable()
export class MfaChallengeService {
  private readonly logger = new Logger(MfaChallengeService.name);

  constructor(
    private readonly redisService: RedisService,
    private readonly mfaService: MfaService,
  ) {}

  /**
   * The challenge token for an account with two-step verification on, or null
   * when it is off and the caller may issue the session itself.
   */
  async challengeFor(user: MfaGateSubject): Promise<string | null> {
    if (user.mfaSettings?.isEnabled !== true) {
      return null;
    }
    const userId = user._id.toString();
    const mfaToken = randomBytes(CHALLENGE_BYTES).toString('base64url');
    const key = mfaChallengeKey(mfaToken);
    await this.withRedis('issue', async client => {
      await client
        .multi()
        .hSet(key, { userId, attempts: '0' })
        .expire(key, MFA_CHALLENGE_TTL_SECONDS)
        .exec();
    });
    this.logger.log('Two-step verification challenge issued', { userId });
    return mfaToken;
  }

  /**
   * The account a right code proves, with the challenge spent. In order: a
   * missing, expired or exhausted challenge is 400 VERIFICATION_SESSION_EXPIRED;
   * a wrong code, or a code that already opened a session, is 400
   * VERIFICATION_CODE_INVALID and the challenge stays; of concurrent right
   * answers only the one that deletes the challenge wins.
   */
  async verify(mfaToken: string, code: string): Promise<string> {
    const key = mfaChallengeKey(mfaToken);

    const reply = await this.withRedis('count', async client => {
      const counted = await client.eval(COUNT_ATTEMPT_SCRIPT, {
        keys: [key],
        arguments: [String(MFA_CHALLENGE_MAX_ATTEMPTS)],
      });
      return counted;
    });
    if (!Array.isArray(reply)) {
      throw new BadRequestException(appError('VERIFICATION_SESSION_EXPIRED'));
    }
    const userId = String(reply[0]);
    if (Number(reply[1]) > MFA_CHALLENGE_MAX_ATTEMPTS) {
      this.logger.warn('Two-step verification challenge exhausted', { userId });
      throw new BadRequestException(appError('VERIFICATION_SESSION_EXPIRED'));
    }

    const result = await this.mfaService.verifyTotp(userId, code);
    if (!result.isValid) {
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }

    // A code verifies for up to 150 s: the first session it opens spends it.
    // Backup codes are removed when used; marking them too closes the window
    // where two requests read the same unused code.
    const fresh = await this.withRedis('claim', async client => {
      const set = await client.set(mfaUsedCodeKey(userId, code), '1', {
        EX: MFA_USED_CODE_TTL_SECONDS,
        NX: true,
      });
      return set;
    });
    if (fresh === null) {
      this.logger.warn('Two-step code replayed', { userId });
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }

    const removed = await this.withRedis('consume', async client => {
      const count = await client.del(key);
      return count;
    });
    if (removed !== 1) {
      throw new BadRequestException(appError('VERIFICATION_SESSION_EXPIRED'));
    }
    return userId;
  }

  /** Runs one Redis step; a Redis failure is 503, never a pass. */
  private async withRedis<T>(
    step: string,
    fn: (client: Awaited<ReturnType<RedisService['getClient']>>) => Promise<T>,
  ): Promise<T> {
    let client: Awaited<ReturnType<RedisService['getClient']>>;
    try {
      client = await this.redisService.getClient();
    } catch (error) {
      throw this.unavailable(step, error);
    }
    try {
      const value = await fn(client);
      return value;
    } catch (error) {
      throw this.unavailable(step, error);
    }
  }

  private unavailable(step: string, error: unknown): ServiceUnavailableException {
    this.logger.error('Two-step verification store unavailable', {
      step,
      error: error instanceof Error ? error.message : String(error),
    });
    return new ServiceUnavailableException(appError('SERVICE_UNAVAILABLE'));
  }
}
