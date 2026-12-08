import { HttpException, HttpStatus, Injectable, Logger } from '@nestjs/common';

import { appError, hasErrorCode } from '../../common/errors';
import { EmailService } from '../../email/email.service';
import { RedisService } from '../../redis/redis.service';
import { UsersService } from '../../users/user.service';
import { sendAccountNoticeInBackground } from '../utils/account-emails';
import { withFailClosedRedis, type RedisClient } from '../utils/fail-closed-redis';
import { GIVE_BACK_SCRIPT, RESERVE_FAILURE_SCRIPT } from '../utils/failure-window-scripts';
import {
  assertRecentAuthentication,
  hasPassword,
  type ReauthAccount,
} from '../utils/recent-authentication';

import { TokenService } from './token.service';

/**
 * Wrong passwords one account may send to re-authentication (the session
 * routes, account closure, two-step setup together) before every password is
 * refused until the window ends: the two-step code limit's numbers
 * (MFA_MAX_FAILURES, owner 2026-11-10).
 */
export const REAUTH_MAX_FAILURES = 10;

/** The failure window: 15 minutes from the first wrong password; later ones do not extend it. */
export const REAUTH_FAILURE_WINDOW_SECONDS = 15 * 60;

/** The Redis key counting one account's wrong re-authentication passwords. */
export function reauthFailuresKey(userId: string): string {
  return `reauth-failures:${userId}`;
}

/**
 * Re-authentication before a sensitive change, with a per-account limit on
 * wrong passwords (E5): the rule itself is assertRecentAuthentication; this
 * counts the guesses. Without it a stolen session could try passwords at the
 * route throttle's pace on every route that asks for one, the budget of each
 * route counted apart.
 *
 * Only a password sent for an account that has one is a guess:
 * 1. 429 REAUTH_TEMPORARILY_LOCKED once the account has sent
 *    REAUTH_MAX_FAILURES wrong passwords in the window, before the password
 *    is looked at, so even the right one waits for the window to end;
 * 2. a wrong password stays counted (400 CURRENT_PASSWORD_INCORRECT);
 * 3. a right password is never counted: it clears the count;
 * 4. a check that could not run gives its slot back, and its error stands.
 * The wrong password that takes the last slot locks the account, and its
 * owner is emailed then, once per lock (`reauth-locked`).
 * No password at all (an app that does not know yet whether the account has
 * one asks first) and an account without one (a recent sign-in instead) are
 * not counted. Redis down: 503 SERVICE_UNAVAILABLE, never a pass.
 */
@Injectable()
export class ReauthenticationService {
  private readonly logger = new Logger(ReauthenticationService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    private readonly redisService: RedisService,
    private readonly emailService: EmailService,
  ) {}

  /** Reads what re-authentication needs of the account, then `assertFor`. */
  async assert(
    userId: string,
    sessionId: string | undefined,
    currentPassword: string | undefined,
  ): Promise<void> {
    const account = await this.usersService.findReauthAccount(userId);
    await this.assertFor(account, userId, sessionId, currentPassword);
  }

  /** As `assert`, for a caller that already read the account (two-step setup). */
  async assertFor(
    account: ReauthAccount,
    userId: string,
    sessionId: string | undefined,
    currentPassword: string | undefined,
  ): Promise<void> {
    if (!hasPassword(account) || currentPassword === undefined || currentPassword === '') {
      await assertRecentAuthentication(
        account,
        this.tokenService,
        userId,
        sessionId,
        currentPassword,
      );
      return;
    }

    const key = reauthFailuresKey(userId);
    const slot = await this.withRedis('limit', async client => {
      const reserved = await client.eval(RESERVE_FAILURE_SCRIPT, {
        keys: [key],
        arguments: [String(REAUTH_MAX_FAILURES), String(REAUTH_FAILURE_WINDOW_SECONDS)],
      });
      return Number(reserved);
    });
    if (slot < 0) {
      this.logger.warn('Re-authentication refused: too many wrong passwords', { userId });
      throw new HttpException(appError('REAUTH_TEMPORARILY_LOCKED'), HttpStatus.TOO_MANY_REQUESTS);
    }

    try {
      await assertRecentAuthentication(
        account,
        this.tokenService,
        userId,
        sessionId,
        currentPassword,
      );
    } catch (error) {
      if (hasErrorCode(error, 'CURRENT_PASSWORD_INCORRECT')) {
        this.logger.warn('Re-authentication password wrong', { userId, failures: slot });
        if (slot === REAUTH_MAX_FAILURES) {
          // This wrong password locked the account: the owner is told once
          // per lock (the reserve script hands out each slot once per window).
          sendAccountNoticeInBackground(
            { users: this.usersService, email: this.emailService, logger: this.logger },
            userId,
            'reauth-locked',
            new Date(),
            false,
          );
        }
      } else {
        await this.giveBack(key);
      }
      throw error;
    }

    try {
      await this.withRedis('clear', async client => {
        await client.del(key);
      });
    } catch {
      // Logged by withRedis. The password was right: the change goes ahead.
    }
  }

  /** Gives a reserved slot back, best effort: the caller's own error stands. */
  private async giveBack(key: string): Promise<void> {
    try {
      await this.withRedis('release', async client => {
        await client.eval(GIVE_BACK_SCRIPT, { keys: [key] });
      });
    } catch {
      // Logged by withRedis; the slot stays counted until the window ends.
    }
  }

  /** Runs one Redis step; a Redis failure is 503, never a pass. */
  private async withRedis<T>(step: string, fn: (client: RedisClient) => Promise<T>): Promise<T> {
    const value = await withFailClosedRedis(
      this.redisService,
      this.logger,
      'Re-authentication limit store',
      step,
      fn,
    );
    return value;
  }
}
