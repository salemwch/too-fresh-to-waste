/**
 * ReauthenticationService's own decisions, over an in-memory Redis with the
 * failure-window scripts' semantics (`test/helpers/failure-window-redis.ts`):
 * which answers are counted toward the per-account limit, when the limit
 * refuses before the password is looked at, what a right password clears,
 * and that Redis down is a 503, never a pass; and that the wrong password
 * which locks the account emails its owner once. The routes, real Redis and the
 * stored accounts are `auth/__tests__/signed-in-devices.integration.spec.ts`.
 */
import { UserStatus } from '@foodwaste/shared';
import { InternalServerErrorException, Logger } from '@nestjs/common';
import * as argon2 from 'argon2';

import { expectAppError } from '../../../../test/helpers/expect-app-error';
import {
  createFailureWindowRedis,
  type FailureWindowRedis,
} from '../../../../test/helpers/failure-window-redis';
import { appError } from '../../../common/errors';
import * as passwordHash from '../../utils/password-hash';
import { USER_PASSWORD_HASH_OPTIONS } from '../../utils/password-hash';
import { RECENT_SIGN_IN_MS, type ReauthAccount } from '../../utils/recent-authentication';
import {
  REAUTH_FAILURE_WINDOW_SECONDS,
  REAUTH_MAX_FAILURES,
  ReauthenticationService,
  reauthFailuresKey,
} from '../reauthentication.service';

import type { EmailService } from '../../../email/email.service';
import type { UsersService } from '../../../users/user.service';
import type { TokenService } from '../token.service';

const USER_ID = '64b7f0c2a1b2c3d4e5f60718';
const SESSION_ID = 'family-1';
const PASSWORD = 'Kq7@vW2!mZp9$Lx';

describe('ReauthenticationService', () => {
  let passwordAccount: ReauthAccount;
  const socialAccount: ReauthAccount = { password: null };
  let redis: FailureWindowRedis;
  let findReauthAccount: jest.Mock<Promise<ReauthAccount>, [string]>;
  let sessionAuthTime: jest.Mock<Promise<Date | null>, [string, string]>;
  let findOne: jest.Mock;
  let sendAccountNoticeEmail: jest.Mock;
  let service: ReauthenticationService;

  beforeAll(async () => {
    passwordAccount = { password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS) };
  });

  beforeEach(() => {
    redis = createFailureWindowRedis();
    findReauthAccount = jest.fn();
    sessionAuthTime = jest.fn();
    findOne = jest.fn().mockResolvedValue({ email: 'owner@test.tn', status: UserStatus.ACTIVE });
    sendAccountNoticeEmail = jest.fn().mockResolvedValue(true);
    service = new ReauthenticationService(
      { findReauthAccount, findOne } as unknown as UsersService,
      { sessionAuthTime } as unknown as TokenService,
      redis.service,
      { sendAccountNoticeEmail } as unknown as EmailService,
    );
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const failures = () => redis.count(reauthFailuresKey(USER_ID));
  const signedInAgo = (ms: number) => sessionAuthTime.mockResolvedValue(new Date(Date.now() - ms));

  describe('an account with a password', () => {
    it('the right password passes and clears earlier wrong ones', async () => {
      await expectAppError(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, 'wrong-password'),
        400,
        'CURRENT_PASSWORD_INCORRECT',
      );
      expect(failures()).toBe(1);

      await expect(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD),
      ).resolves.toBeUndefined();

      expect(failures()).toBe(0);
    });

    it('a wrong password: 400 CURRENT_PASSWORD_INCORRECT, counted, in a window that starts with it', async () => {
      await expectAppError(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, 'wrong-password'),
        400,
        'CURRENT_PASSWORD_INCORRECT',
      );

      expect(failures()).toBe(1);
      expect(redis.ttls.get(reauthFailuresKey(USER_ID))).toBe(REAUTH_FAILURE_WINDOW_SECONDS);
    });

    it(`after ${REAUTH_MAX_FAILURES} wrong passwords: 429 REAUTH_TEMPORARILY_LOCKED, the right one too, before it is checked`, async () => {
      for (let attempt = 0; attempt < REAUTH_MAX_FAILURES; attempt += 1) {
        await expectAppError(
          service.assertFor(passwordAccount, USER_ID, SESSION_ID, 'wrong-password'),
          400,
          'CURRENT_PASSWORD_INCORRECT',
        );
      }
      const verify = jest.spyOn(passwordHash, 'verifyUserPassword');

      await expectAppError(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD),
        429,
        'REAUTH_TEMPORARILY_LOCKED',
      );

      expect(verify).not.toHaveBeenCalled();
      expect(failures()).toBe(REAUTH_MAX_FAILURES);
    });

    describe('the lock email', () => {
      /** The background send settles on the next turns of the event loop. */
      const settle = async (): Promise<void> => {
        await new Promise(resolve => setImmediate(resolve));
        await new Promise(resolve => setImmediate(resolve));
      };
      const wrong = async (): Promise<void> => {
        await expect(
          service.assertFor(passwordAccount, USER_ID, SESSION_ID, 'wrong-password'),
        ).rejects.toBeDefined();
      };

      it(`is sent once, by the wrong password that takes the last slot (${REAUTH_MAX_FAILURES})`, async () => {
        for (let attempt = 1; attempt < REAUTH_MAX_FAILURES; attempt += 1) {
          await wrong();
        }
        await settle();
        expect(sendAccountNoticeEmail).not.toHaveBeenCalled();

        await wrong();
        await settle();
        expect(sendAccountNoticeEmail).toHaveBeenCalledTimes(1);
        expect(sendAccountNoticeEmail).toHaveBeenCalledWith(
          expect.objectContaining({ email: 'owner@test.tn' }),
          'reauth-locked',
          expect.any(Date),
          false,
        );
        expect(findOne).toHaveBeenCalledWith(USER_ID, false);

        // Refused while locked, the right password too: no second email.
        await wrong();
        await expectAppError(
          service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD),
          429,
          'REAUTH_TEMPORARILY_LOCKED',
        );
        await settle();
        expect(sendAccountNoticeEmail).toHaveBeenCalledTimes(1);
      });

      it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.DELETED])(
        'is not sent to a %s account',
        async status => {
          findOne.mockResolvedValue({ email: 'owner@test.tn', status });
          for (let attempt = 0; attempt < REAUTH_MAX_FAILURES; attempt += 1) {
            await wrong();
          }
          await settle();
          expect(sendAccountNoticeEmail).not.toHaveBeenCalled();
        },
      );

      it('a failed send leaves the answer and the count as they are', async () => {
        sendAccountNoticeEmail.mockRejectedValue(new Error('Resend down'));
        for (let attempt = 1; attempt < REAUTH_MAX_FAILURES; attempt += 1) {
          await wrong();
        }

        await expectAppError(
          service.assertFor(passwordAccount, USER_ID, SESSION_ID, 'wrong-password'),
          400,
          'CURRENT_PASSWORD_INCORRECT',
        );
        await settle();

        expect(failures()).toBe(REAUTH_MAX_FAILURES);
        expect(sendAccountNoticeEmail).toHaveBeenCalledTimes(1);
      });
    });

    it.each([
      ['no password', undefined],
      ['an empty password', ''],
    ])(
      '%s: 400 CURRENT_PASSWORD_INCORRECT, not counted (an app asking first costs nothing)',
      async (_, sent) => {
        await expectAppError(
          service.assertFor(passwordAccount, USER_ID, SESSION_ID, sent),
          400,
          'CURRENT_PASSWORD_INCORRECT',
        );

        expect(failures()).toBe(0);
      },
    );

    it('a check that could not run gives its slot back, and its own error stands', async () => {
      const broken = new InternalServerErrorException(appError('INTERNAL_ERROR'));
      jest.spyOn(passwordHash, 'verifyUserPassword').mockRejectedValue(broken);

      await expect(service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD)).rejects.toBe(
        broken,
      );

      expect(failures()).toBe(0);
    });

    it('Redis down at the limit: 503, the password never checked', async () => {
      redis.failOn('getClient');
      const verify = jest.spyOn(passwordHash, 'verifyUserPassword');

      await expectAppError(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD),
        503,
        'SERVICE_UNAVAILABLE',
      );

      expect(verify).not.toHaveBeenCalled();
    });

    it('Redis down when clearing: the password was right, so the change goes ahead', async () => {
      redis.failOn('del');

      await expect(
        service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD),
      ).resolves.toBeUndefined();
    });

    it('Redis down when giving a slot back: the check error stands, not a 503', async () => {
      const broken = new InternalServerErrorException(appError('INTERNAL_ERROR'));
      jest.spyOn(passwordHash, 'verifyUserPassword').mockImplementation(async () => {
        await Promise.resolve();
        redis.failOn('eval');
        throw broken;
      });

      await expect(service.assertFor(passwordAccount, USER_ID, SESSION_ID, PASSWORD)).rejects.toBe(
        broken,
      );
    });
  });

  describe('an account without a password (Google, Facebook, Apple)', () => {
    it('a sign-in less than ten minutes old passes; nothing is counted', async () => {
      signedInAgo(RECENT_SIGN_IN_MS - 60_000);

      await expect(
        service.assertFor(socialAccount, USER_ID, SESSION_ID, undefined),
      ).resolves.toBeUndefined();

      expect(sessionAuthTime).toHaveBeenCalledWith(USER_ID, SESSION_ID);
      expect(redis.strings.size).toBe(0);
    });

    it.each([
      ['ten minutes old', () => signedInAgo(RECENT_SIGN_IN_MS)],
      ['older', () => signedInAgo(RECENT_SIGN_IN_MS + 60_000)],
      ['unknown to the session store', () => sessionAuthTime.mockResolvedValue(null)],
    ])('a sign-in %s: 403 RECENT_SIGN_IN_REQUIRED, not counted', async (_, arrange) => {
      arrange();

      await expectAppError(
        service.assertFor(socialAccount, USER_ID, SESSION_ID, undefined),
        403,
        'RECENT_SIGN_IN_REQUIRED',
      );

      expect(failures()).toBe(0);
    });

    it('no session id on the token: 403 RECENT_SIGN_IN_REQUIRED without asking the session store', async () => {
      await expectAppError(
        service.assertFor(socialAccount, USER_ID, undefined, undefined),
        403,
        'RECENT_SIGN_IN_REQUIRED',
      );

      expect(sessionAuthTime).not.toHaveBeenCalled();
    });

    it('a password typed anyway is not a guess: the recent sign-in decides, nothing counted', async () => {
      signedInAgo(60_000);

      await expect(
        service.assertFor(socialAccount, USER_ID, SESSION_ID, 'anything'),
      ).resolves.toBeUndefined();

      expect(failures()).toBe(0);
    });
  });

  describe('assert: reads the account first', () => {
    it('applies the rule to the account it read', async () => {
      findReauthAccount.mockResolvedValue(passwordAccount);

      await expectAppError(
        service.assert(USER_ID, SESSION_ID, 'wrong-password'),
        400,
        'CURRENT_PASSWORD_INCORRECT',
      );

      expect(findReauthAccount).toHaveBeenCalledWith(USER_ID);
      expect(failures()).toBe(1);
    });
  });
});
