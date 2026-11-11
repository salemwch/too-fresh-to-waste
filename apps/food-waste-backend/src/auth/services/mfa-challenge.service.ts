import { createHash, randomBytes } from 'crypto';

import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';

import { appError } from '../../common/errors';
import { RedisService } from '../../redis/redis.service';

import { MfaService, type MfaCodeCheck } from './mfa.service';

/** How long a challenge can be answered: five minutes, as the step token before it. */
export const MFA_CHALLENGE_TTL_SECONDS = 5 * 60;

/** Codes one challenge may be answered with; the next attempt deletes it. */
export const MFA_CHALLENGE_MAX_ATTEMPTS = 5;

/**
 * How long a code that opened a session stays refused for that account: at
 * least as long as it verifies. The TOTP check accepts one 30-second step
 * either side of now (TOTP_WINDOW 1), so a code verifies for three steps, 90
 * seconds; the mark keeps the 150 seconds of the two-step window used before
 * 2026-11-10, so a code accepted by the version before a deploy stays refused
 * by the one after it. Longer than the validity only refuses a code that no
 * longer verifies anyway.
 */
export const MFA_USED_CODE_TTL_SECONDS = 5 * 30;

/**
 * Wrong codes one account may send, across sign-in challenges, disable and
 * regenerate, before every code is refused until the window ends (owner,
 * 2026-11-10; NIST SP 800-63B 5.2.2 allows up to 100).
 */
export const MFA_MAX_FAILURES = 10;

/** The failure window: 15 minutes from the first failure; later ones do not extend it. */
export const MFA_FAILURE_WINDOW_SECONDS = 15 * 60;

const CHALLENGE_BYTES = 32;
const CHALLENGE_PREFIX = 'mfa-challenge:';
const USED_CODE_PREFIX = 'mfa-used-code:';
const FAILURES_PREFIX = 'mfa-failures:';

const sha256 = (value: string): string => createHash('sha256').update(value, 'utf8').digest('hex');

/** The Redis key of a challenge: its SHA-256, so Redis never holds a usable token. */
export function mfaChallengeKey(mfaToken: string): string {
  return `${CHALLENGE_PREFIX}${sha256(mfaToken)}`;
}

/** The Redis key counting one account's wrong codes in the current window. */
export function mfaFailuresKey(userId: string): string {
  return `${FAILURES_PREFIX}${userId}`;
}

/** The Redis key that marks a code as spent for one account (the code hashed). */
export function mfaUsedCodeKey(userId: string, code: string): string {
  return `${USED_CODE_PREFIX}${userId}:${sha256(code)}`;
}

/**
 * Counts one attempt on a live challenge, atomically: the account it was
 * issued to, the attempt number and the password step's rememberMe ('1' or
 * '0'; absent on a challenge issued before it was stored), or nil when there
 * is no such challenge. Past the cap the challenge is deleted in the same
 * step. HINCRBY never runs on a missing key, so an expired challenge is never
 * recreated without a TTL.
 */
const COUNT_ATTEMPT_SCRIPT = `
local fields = redis.call('HMGET', KEYS[1], 'userId', 'rememberMe')
local userId = fields[1]
if not userId then
  return nil
end
local attempts = redis.call('HINCRBY', KEYS[1], 'attempts', 1)
if attempts > tonumber(ARGV[1]) then
  redis.call('DEL', KEYS[1])
end
return { userId, attempts, fields[2] or '0' }
`;

/**
 * Reserves one failure slot for an account before its code is checked,
 * atomically: -1 when the window already holds the maximum (the code is not
 * checked at all), else the new count. A right code clears the key once its
 * action went through; a check that could not run, or a right code whose
 * action did not go through, gives its slot back, so what stays counted is
 * the wrong codes and the replays. The window starts with the first slot and
 * is never extended. Reserving before checking keeps concurrent wrong codes
 * from passing the cap.
 */
const RESERVE_FAILURE_SCRIPT = `
local count = tonumber(redis.call('GET', KEYS[1]) or '0')
if count >= tonumber(ARGV[1]) then
  return -1
end
count = redis.call('INCR', KEYS[1])
if redis.call('TTL', KEYS[1]) < 0 then
  redis.call('EXPIRE', KEYS[1], ARGV[2])
end
return count
`;

/**
 * Gives back, in one step, a slot reserved for a code that was not wrong (its
 * check could not run, or its action did not go through) and, when KEYS[2] is
 * given, that code's used mark, so the same code can be sent again.
 */
const GIVE_BACK_SCRIPT = `
local count = redis.call('DECR', KEYS[1])
if count <= 0 then
  redis.call('DEL', KEYS[1])
end
if KEYS[2] then
  redis.call('DEL', KEYS[2])
end
return count
`;

/** A challenge answered with the right code: whose session to issue, and for how long. */
export interface MfaChallengeOutcome {
  userId: string;
  /** The password step's choice; false for Google sign-ins. */
  rememberMe: boolean;
}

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
 * account, the password step's rememberMe and an attempt count, for five
 * minutes; it is spent by the first right code, by the sixth attempt, or by
 * its TTL.
 *
 * Every code a user types goes through `proveCode` (sign-in, turning two-step
 * on and off, new backup codes): the per-account failure limit before the
 * code, then the code, then the used-code mark, so a code that opened a
 * session or changed a setting cannot be used again while it is still valid,
 * then the action the code proves. A right code is never counted as a
 * failure, and a backup code is spent only when its action goes through.
 * Redis down: 503, never a pass.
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
  async challengeFor(
    user: MfaGateSubject,
    options: { rememberMe?: boolean } = {},
  ): Promise<string | null> {
    if (user.mfaSettings?.isEnabled !== true) {
      return null;
    }
    const userId = user._id.toString();
    const mfaToken = randomBytes(CHALLENGE_BYTES).toString('base64url');
    const key = mfaChallengeKey(mfaToken);
    await this.withRedis('issue', async client => {
      await client
        .multi()
        .hSet(key, { userId, attempts: '0', rememberMe: options.rememberMe === true ? '1' : '0' })
        .expire(key, MFA_CHALLENGE_TTL_SECONDS)
        .exec();
    });
    this.logger.log('Two-step verification challenge issued', { userId });
    return mfaToken;
  }

  /**
   * Completes a sign-in: `complete` (which issues the session) runs for the
   * account a right code proves, once the challenge is spent. In order: a
   * missing, expired or exhausted challenge is 400 VERIFICATION_SESSION_EXPIRED;
   * then `verifyAccountCode` (429 MFA_TEMPORARILY_LOCKED, 400
   * VERIFICATION_CODE_INVALID with the challenge kept); of concurrent right
   * answers only the one that deletes the challenge goes on, the others are
   * 400 VERIFICATION_SESSION_EXPIRED with their backup code kept. When
   * `complete` fails (the account was locked meanwhile), its backup code is
   * kept and nothing is counted.
   */
  async verify<T>(
    mfaToken: string,
    code: string,
    complete: (outcome: MfaChallengeOutcome) => Promise<T>,
  ): Promise<T> {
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

    const rememberMe = String(reply[2]) === '1';

    const result = await this.verifyAccountCode(userId, code, async () => {
      const removed = await this.withRedis('consume', async client => {
        const count = await client.del(key);
        return count;
      });
      if (removed !== 1) {
        throw new BadRequestException(appError('VERIFICATION_SESSION_EXPIRED'));
      }
      const completed = await complete({ userId, rememberMe });
      return completed;
    });
    return result;
  }

  /**
   * Runs `action` once `code` proves the account (an app code or a backup
   * code), through `proveCode`: 429 MFA_TEMPORARILY_LOCKED, 400
   * VERIFICATION_CODE_INVALID (wrong, or used in the last 150 s; counted), 400
   * MFA_NOT_ENABLED (not counted). A backup code is spent right before the
   * action (atomically, so two requests never both spend it) and put back
   * when the action fails.
   */
  async verifyAccountCode<T>(userId: string, code: string, action: () => Promise<T>): Promise<T> {
    const result = await this.proveCode(
      userId,
      code,
      async () => {
        const checked = await this.mfaService.checkAccountCode(userId, code);
        return checked;
      },
      async checked => {
        const done = await this.withBackupCodeSpent(userId, checked, action);
        return done;
      },
    );
    return result;
  }

  /**
   * Turns two-step on with a first code from the app (POST
   * /auth/mfa/verify-setup), through the same limit and used-code mark as
   * every other code: the backup codes, once. 400 MFA_SETUP_NOT_FOUND and 409
   * MFA_ALREADY_ENABLED are not counted.
   */
  async confirmSetup(userId: string, code: string): Promise<string[]> {
    const backupCodes = await this.proveCode(
      userId,
      code,
      async () => {
        const checked = await this.mfaService.checkSetupCode(userId, code);
        return checked;
      },
      async checked => {
        const codes = await this.mfaService.activateSetup(userId, checked.secret);
        return codes;
      },
    );
    return backupCodes;
  }

  /**
   * The one path every code takes, in order:
   * 1. 429 MFA_TEMPORARILY_LOCKED when the account has sent MFA_MAX_FAILURES
   *    wrong codes in the window, right or wrong, before the code is looked
   *    at (a backup code is not spent);
   * 2. `check` (writes nothing): 400 VERIFICATION_CODE_INVALID when wrong,
   *    counted; its own refusal (MFA_NOT_ENABLED, MFA_SETUP_NOT_FOUND...) is
   *    not counted;
   * 3. the used-code mark: a code accepted in the last 150 s is 400
   *    VERIFICATION_CODE_INVALID, counted (owner decision: a replay counts);
   * 4. `act`: when it fails, its slot and the mark are given back and its
   *    error stands;
   * 5. the count is cleared. A Redis failure here does not undo the action:
   *    the answer is the action's.
   */
  private async proveCode<C extends { isValid: boolean }, T>(
    userId: string,
    code: string,
    check: () => Promise<C>,
    act: (checked: C) => Promise<T>,
  ): Promise<T> {
    const failuresKey = mfaFailuresKey(userId);
    const usedKey = mfaUsedCodeKey(userId, code);
    const slot = await this.withRedis('limit', async client => {
      const reserved = await client.eval(RESERVE_FAILURE_SCRIPT, {
        keys: [failuresKey],
        arguments: [String(MFA_MAX_FAILURES), String(MFA_FAILURE_WINDOW_SECONDS)],
      });
      return Number(reserved);
    });
    if (slot < 0) {
      this.logger.warn('Two-step code refused: too many wrong codes', { userId });
      throw new HttpException(appError('MFA_TEMPORARILY_LOCKED'), HttpStatus.TOO_MANY_REQUESTS);
    }

    let checked: C;
    try {
      checked = await check();
    } catch (error) {
      await this.giveBack([failuresKey]);
      throw error;
    }
    if (!checked.isValid) {
      this.logger.warn('Two-step code wrong', { userId, failures: slot });
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }

    // A code verifies for up to 150 s: its first use spends it.
    let fresh: string | null;
    try {
      fresh = await this.withRedis('claim', async client => {
        const set = await client.set(usedKey, '1', { EX: MFA_USED_CODE_TTL_SECONDS, NX: true });
        return set;
      });
    } catch (error) {
      await this.giveBack([failuresKey]);
      throw error;
    }
    if (fresh === null) {
      this.logger.warn('Two-step code replayed', { userId });
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }

    let result: T;
    try {
      result = await act(checked);
    } catch (error) {
      await this.giveBack([failuresKey, usedKey]);
      throw error;
    }

    try {
      await this.withRedis('clear', async client => {
        await client.del(failuresKey);
      });
    } catch {
      // Logged by withRedis. The action went through: say so, not 503.
    }
    return result;
  }

  /**
   * Runs `action` with the checked backup code spent (none for an app code),
   * and puts the code back when `action` fails. A backup code spent or
   * replaced since its check is 400 VERIFICATION_CODE_INVALID.
   */
  private async withBackupCodeSpent<T>(
    userId: string,
    checked: MfaCodeCheck,
    action: () => Promise<T>,
  ): Promise<T> {
    const hash = checked.backupCodeHash;
    const left = hash === null ? null : await this.mfaService.spendBackupCode(userId, hash);
    if (hash !== null && left === null) {
      throw new BadRequestException(appError('VERIFICATION_CODE_INVALID'));
    }
    let result: T;
    try {
      result = await action();
    } catch (error) {
      if (hash !== null && left !== null) {
        await this.mfaService
          .restoreBackupCode(userId, hash, left)
          .catch((restoreError: unknown) => {
            this.logger.error('Backup code could not be put back', {
              userId,
              error: restoreError instanceof Error ? restoreError.message : String(restoreError),
            });
          });
      }
      throw error;
    }
    if (hash === null) {
      await this.mfaService.recordUse(userId).catch((recordError: unknown) => {
        this.logger.warn('Two-step use not recorded', {
          userId,
          error: recordError instanceof Error ? recordError.message : String(recordError),
        });
      });
    }
    return result;
  }

  /**
   * Gives back a reserved slot (and a used mark), best effort: when Redis
   * fails here the caller's own error stands, not a 503 (withRedis logs it).
   */
  private async giveBack(keys: [string] | [string, string]): Promise<void> {
    try {
      await this.withRedis('release', async client => {
        await client.eval(GIVE_BACK_SCRIPT, { keys });
      });
    } catch {
      // Logged by withRedis; the slot stays counted until the window ends.
    }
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
