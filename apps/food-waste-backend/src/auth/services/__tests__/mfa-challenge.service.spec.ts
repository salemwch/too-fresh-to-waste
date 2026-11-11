/**
 * MfaChallengeService's own decisions, over an in-memory Redis with the
 * scripts' semantics (`test/helpers/failure-window-redis.ts`): what a
 * challenge stores, the order every code goes through (limit, check, used
 * mark, action, clear), what is given back when something fails, and that
 * Redis down is a 503, never a pass. The scripts on a real Redis, the routes
 * and the stored accounts are `auth/__tests__/mfa-challenge.integration.spec.ts`.
 */
import { BadRequestException, ConflictException, Logger } from '@nestjs/common';

import { expectAppError } from '../../../../test/helpers/expect-app-error';
import {
  createFailureWindowRedis,
  type FailureWindowRedis,
} from '../../../../test/helpers/failure-window-redis';
import { appError } from '../../../common/errors';
import {
  MFA_CHALLENGE_MAX_ATTEMPTS,
  MFA_CHALLENGE_TTL_SECONDS,
  MFA_FAILURE_WINDOW_SECONDS,
  MFA_MAX_FAILURES,
  MFA_USED_CODE_TTL_SECONDS,
  MfaChallengeService,
  mfaChallengeKey,
  mfaFailuresKey,
  mfaUsedCodeKey,
} from '../mfa-challenge.service';

import type { MfaCodeCheck, MfaService } from '../mfa.service';

const USER_ID = '64b7f0c2a1b2c3d4e5f60718';
const APP_CODE = '123456';
const BACKUP_CODE = 'ABCD-EFGH';
const BACKUP_HASH = 'hash-of-backup-code';
const LEFT = ['hash-2', 'hash-3'];
const OK_APP: MfaCodeCheck = { isValid: true, backupCodeHash: null };
const OK_BACKUP: MfaCodeCheck = { isValid: true, backupCodeHash: BACKUP_HASH };
const WRONG: MfaCodeCheck = { isValid: false, backupCodeHash: null };

function mfaServiceFake() {
  return {
    checkAccountCode: jest.fn<Promise<MfaCodeCheck>, [string, string]>(),
    checkSetupCode: jest.fn<Promise<{ isValid: boolean; secret: string }>, [string, string]>(),
    activateSetup: jest.fn<Promise<string[]>, [string, string]>(),
    spendBackupCode: jest.fn<Promise<string[] | null>, [string, string]>(),
    restoreBackupCode: jest.fn<Promise<void>, [string, string, string[]]>(),
    recordUse: jest.fn<Promise<void>, [string]>(),
  };
}

describe('MfaChallengeService', () => {
  let redis: FailureWindowRedis;
  let mfa: ReturnType<typeof mfaServiceFake>;
  let service: MfaChallengeService;

  beforeEach(() => {
    redis = createFailureWindowRedis();
    mfa = mfaServiceFake();
    mfa.recordUse.mockResolvedValue(undefined);
    mfa.restoreBackupCode.mockResolvedValue(undefined);
    service = new MfaChallengeService(redis.service, mfa as unknown as MfaService);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const failures = () => redis.count(mfaFailuresKey(USER_ID));
  const isMarkedUsed = (code: string) => redis.strings.has(mfaUsedCodeKey(USER_ID, code));
  const subject = (isEnabled: boolean | undefined) => ({
    _id: { toString: () => USER_ID },
    mfaSettings: isEnabled === undefined ? undefined : { isEnabled },
  });

  describe('challengeFor: the gate before any session is issued', () => {
    it.each([
      ['two-step off', subject(false)],
      ['no two-step settings', subject(undefined)],
      ['settings null', { _id: { toString: () => USER_ID }, mfaSettings: null }],
    ])('%s: no challenge, the caller issues the session; nothing stored', async (_, user) => {
      await expect(service.challengeFor(user)).resolves.toBeNull();
      expect(redis.hashes.size).toBe(0);
    });

    it.each([
      [{ rememberMe: true }, '1'],
      [{ rememberMe: false }, '0'],
      [{}, '0'],
    ])(
      'two-step on (%j): a fresh token; Redis holds only its hash, the account, rememberMe %s, for five minutes',
      async (options, stored) => {
        const token = await service.challengeFor(subject(true), options);

        expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/u);
        const key = mfaChallengeKey(token as string);
        expect(key).not.toContain(token as string);
        expect(Object.fromEntries(redis.hashes.get(key) ?? [])).toEqual({
          userId: USER_ID,
          attempts: '0',
          rememberMe: stored,
        });
        expect(redis.ttls.get(key)).toBe(MFA_CHALLENGE_TTL_SECONDS);
      },
    );

    it('two tokens for the same account differ', async () => {
      const first = await service.challengeFor(subject(true));
      const second = await service.challengeFor(subject(true));
      expect(first).not.toBe(second);
    });

    it('Redis down: 503, and no token handed out', async () => {
      redis.failOn('exec');
      await expectAppError(service.challengeFor(subject(true)), 503, 'SERVICE_UNAVAILABLE');
    });
  });

  describe('verify: completing a sign-in', () => {
    async function issue(rememberMe = false): Promise<string> {
      const token = await service.challengeFor(subject(true), { rememberMe });
      return token as string;
    }

    it('a right app code: complete runs for the account, the challenge is spent, the code marked used, the count cleared', async () => {
      const token = await issue(true);
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      const complete = jest.fn().mockResolvedValue('session');

      await expect(service.verify(token, APP_CODE, complete)).resolves.toBe('session');

      expect(complete).toHaveBeenCalledWith({ userId: USER_ID, rememberMe: true });
      expect(redis.hashes.has(mfaChallengeKey(token))).toBe(false);
      expect(isMarkedUsed(APP_CODE)).toBe(true);
      expect(redis.ttls.get(mfaUsedCodeKey(USER_ID, APP_CODE))).toBe(MFA_USED_CODE_TTL_SECONDS);
      expect(failures()).toBe(0);
      expect(mfa.recordUse).toHaveBeenCalledWith(USER_ID);
    });

    it('rememberMe stays false when the password step did not ask for it', async () => {
      const token = await issue(false);
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      const complete = jest.fn().mockResolvedValue('session');

      await service.verify(token, APP_CODE, complete);

      expect(complete).toHaveBeenCalledWith({ userId: USER_ID, rememberMe: false });
    });

    it('an unknown or expired challenge: 400 VERIFICATION_SESSION_EXPIRED, the code never checked or counted', async () => {
      const complete = jest.fn();

      await expectAppError(
        service.verify('no-such-token', APP_CODE, complete),
        400,
        'VERIFICATION_SESSION_EXPIRED',
      );

      expect(mfa.checkAccountCode).not.toHaveBeenCalled();
      expect(failures()).toBe(0);
      expect(complete).not.toHaveBeenCalled();
    });

    it('a wrong code: 400 VERIFICATION_CODE_INVALID, counted, the challenge kept for another try', async () => {
      const token = await issue();
      mfa.checkAccountCode.mockResolvedValue(WRONG);

      await expectAppError(
        service.verify(token, APP_CODE, jest.fn()),
        400,
        'VERIFICATION_CODE_INVALID',
      );

      expect(failures()).toBe(1);
      expect(redis.hashes.get(mfaChallengeKey(token))?.get('attempts')).toBe('1');
      expect(isMarkedUsed(APP_CODE)).toBe(false);
    });

    it(`the attempt after ${MFA_CHALLENGE_MAX_ATTEMPTS}: the challenge is gone, even with the right code`, async () => {
      const token = await issue();
      mfa.checkAccountCode.mockResolvedValue(WRONG);
      for (let attempt = 0; attempt < MFA_CHALLENGE_MAX_ATTEMPTS; attempt += 1) {
        await expectAppError(
          service.verify(token, APP_CODE, jest.fn()),
          400,
          'VERIFICATION_CODE_INVALID',
        );
      }
      mfa.checkAccountCode.mockClear();
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      const complete = jest.fn();

      await expectAppError(
        service.verify(token, APP_CODE, complete),
        400,
        'VERIFICATION_SESSION_EXPIRED',
      );

      expect(redis.hashes.has(mfaChallengeKey(token))).toBe(false);
      expect(complete).not.toHaveBeenCalled();
      // Refused on the count alone: the code is never looked at, nor counted, nor marked.
      expect(mfa.checkAccountCode).not.toHaveBeenCalled();
      expect(failures()).toBe(MFA_CHALLENGE_MAX_ATTEMPTS);
      expect(isMarkedUsed(APP_CODE)).toBe(false);
    });

    it('a concurrent right answer spent the challenge first: 400 VERIFICATION_SESSION_EXPIRED, the backup code put back, nothing counted', async () => {
      const token = await issue();
      mfa.checkAccountCode.mockImplementation(async () => {
        await Promise.resolve();
        redis.hashes.delete(mfaChallengeKey(token));
        return OK_BACKUP;
      });
      mfa.spendBackupCode.mockResolvedValue(LEFT);
      const complete = jest.fn();

      await expectAppError(
        service.verify(token, BACKUP_CODE, complete),
        400,
        'VERIFICATION_SESSION_EXPIRED',
      );

      expect(complete).not.toHaveBeenCalled();
      expect(mfa.restoreBackupCode).toHaveBeenCalledWith(USER_ID, BACKUP_HASH, LEFT);
      expect(failures()).toBe(0);
      expect(isMarkedUsed(BACKUP_CODE)).toBe(false);
    });

    it('complete fails (the account was locked meanwhile): its error stands, the backup code is put back, nothing counted', async () => {
      const token = await issue();
      mfa.checkAccountCode.mockResolvedValue(OK_BACKUP);
      mfa.spendBackupCode.mockResolvedValue(LEFT);
      const locked = new ConflictException(appError('ACCOUNT_LOCKED'));

      await expect(
        service.verify(token, BACKUP_CODE, jest.fn().mockRejectedValue(locked)),
      ).rejects.toBe(locked);

      expect(mfa.restoreBackupCode).toHaveBeenCalledWith(USER_ID, BACKUP_HASH, LEFT);
      expect(mfa.recordUse).not.toHaveBeenCalled();
      expect(failures()).toBe(0);
      expect(isMarkedUsed(BACKUP_CODE)).toBe(false);
    });

    it('Redis down when counting the attempt: 503, the code never checked', async () => {
      const token = await issue();
      redis.failOn('eval');

      await expectAppError(service.verify(token, APP_CODE, jest.fn()), 503, 'SERVICE_UNAVAILABLE');

      expect(mfa.checkAccountCode).not.toHaveBeenCalled();
    });
  });

  describe('verifyAccountCode: every code (sign-in, turning two-step off, new backup codes)', () => {
    it(`${MFA_MAX_FAILURES} wrong codes in the window: 429 MFA_TEMPORARILY_LOCKED before the code is looked at, the right one too`, async () => {
      mfa.checkAccountCode.mockResolvedValue(WRONG);
      for (let attempt = 0; attempt < MFA_MAX_FAILURES; attempt += 1) {
        await expectAppError(
          service.verifyAccountCode(USER_ID, APP_CODE, jest.fn()),
          400,
          'VERIFICATION_CODE_INVALID',
        );
      }
      expect(redis.ttls.get(mfaFailuresKey(USER_ID))).toBe(MFA_FAILURE_WINDOW_SECONDS);
      mfa.checkAccountCode.mockClear();
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      const action = jest.fn();

      await expectAppError(
        service.verifyAccountCode(USER_ID, APP_CODE, action),
        429,
        'MFA_TEMPORARILY_LOCKED',
      );

      expect(mfa.checkAccountCode).not.toHaveBeenCalled();
      expect(action).not.toHaveBeenCalled();
      expect(failures()).toBe(MFA_MAX_FAILURES);
    });

    it('a right code clears the count of earlier wrong ones', async () => {
      mfa.checkAccountCode.mockResolvedValueOnce(WRONG).mockResolvedValueOnce(OK_APP);
      await expectAppError(
        service.verifyAccountCode(USER_ID, '000000', jest.fn()),
        400,
        'VERIFICATION_CODE_INVALID',
      );
      expect(failures()).toBe(1);

      await expect(
        service.verifyAccountCode(USER_ID, APP_CODE, jest.fn().mockResolvedValue('done')),
      ).resolves.toBe('done');

      expect(failures()).toBe(0);
    });

    it('the same right code twice: the second is 400 VERIFICATION_CODE_INVALID and counted (a replay)', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      await service.verifyAccountCode(USER_ID, APP_CODE, jest.fn().mockResolvedValue('done'));
      const action = jest.fn();

      await expectAppError(
        service.verifyAccountCode(USER_ID, APP_CODE, action),
        400,
        'VERIFICATION_CODE_INVALID',
      );

      expect(action).not.toHaveBeenCalled();
      expect(failures()).toBe(1);
    });

    it("the check's own refusal (two-step not on) stands and is not counted", async () => {
      const notOn = new BadRequestException(appError('MFA_NOT_ENABLED'));
      mfa.checkAccountCode.mockRejectedValue(notOn);

      await expect(service.verifyAccountCode(USER_ID, APP_CODE, jest.fn())).rejects.toBe(notOn);

      expect(failures()).toBe(0);
      expect(isMarkedUsed(APP_CODE)).toBe(false);
    });

    it('a backup code is spent right before the action; the use of an app code is recorded instead', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_BACKUP);
      mfa.spendBackupCode.mockResolvedValue(LEFT);
      const action = jest.fn().mockResolvedValue('done');

      await expect(service.verifyAccountCode(USER_ID, BACKUP_CODE, action)).resolves.toBe('done');

      expect(mfa.spendBackupCode).toHaveBeenCalledWith(USER_ID, BACKUP_HASH);
      expect(mfa.spendBackupCode.mock.invocationCallOrder[0]).toBeLessThan(
        action.mock.invocationCallOrder[0] ?? 0,
      );
      expect(mfa.recordUse).not.toHaveBeenCalled();
      expect(mfa.restoreBackupCode).not.toHaveBeenCalled();
    });

    it('a backup code spent or replaced since its check: 400 VERIFICATION_CODE_INVALID, the action never runs', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_BACKUP);
      mfa.spendBackupCode.mockResolvedValue(null);
      const action = jest.fn();

      await expectAppError(
        service.verifyAccountCode(USER_ID, BACKUP_CODE, action),
        400,
        'VERIFICATION_CODE_INVALID',
      );

      expect(action).not.toHaveBeenCalled();
    });

    it('a backup code that cannot be put back is logged; the action error still stands', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_BACKUP);
      mfa.spendBackupCode.mockResolvedValue(LEFT);
      mfa.restoreBackupCode.mockRejectedValue(new Error('write refused'));
      const failed = new Error('action failed');
      const logged = jest.spyOn(Logger.prototype, 'error');

      await expect(
        service.verifyAccountCode(USER_ID, BACKUP_CODE, jest.fn().mockRejectedValue(failed)),
      ).rejects.toBe(failed);

      expect(logged).toHaveBeenCalledWith('Backup code could not be put back', {
        userId: USER_ID,
        error: 'write refused',
      });
    });

    it('a use that cannot be recorded does not undo the answer', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      mfa.recordUse.mockRejectedValue(new Error('write refused'));

      await expect(
        service.verifyAccountCode(USER_ID, APP_CODE, jest.fn().mockResolvedValue('done')),
      ).resolves.toBe('done');
    });

    it('Redis down at the limit: 503, the code never checked', async () => {
      redis.failOn('getClient');

      await expectAppError(
        service.verifyAccountCode(USER_ID, APP_CODE, jest.fn()),
        503,
        'SERVICE_UNAVAILABLE',
      );

      expect(mfa.checkAccountCode).not.toHaveBeenCalled();
    });

    it('Redis down when marking the code used: 503, the action never runs, the slot given back', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      redis.failOn('set');
      const action = jest.fn();

      await expectAppError(
        service.verifyAccountCode(USER_ID, APP_CODE, action),
        503,
        'SERVICE_UNAVAILABLE',
      );

      expect(action).not.toHaveBeenCalled();
      expect(failures()).toBe(0);
    });

    it('Redis down when clearing the count: the action went through, so the answer is its result', async () => {
      mfa.checkAccountCode.mockResolvedValue(OK_APP);
      redis.failOn('del');

      await expect(
        service.verifyAccountCode(USER_ID, APP_CODE, jest.fn().mockResolvedValue('done')),
      ).resolves.toBe('done');
    });

    it('Redis down when giving a slot back: the check error stands, not a 503', async () => {
      const notOn = new BadRequestException(appError('MFA_NOT_ENABLED'));
      mfa.checkAccountCode.mockImplementation(async () => {
        await Promise.resolve();
        redis.failOn('eval');
        throw notOn;
      });

      await expect(service.verifyAccountCode(USER_ID, APP_CODE, jest.fn())).rejects.toBe(notOn);
    });
  });

  describe('confirmSetup: turning two-step on', () => {
    it('a right first code activates the pending secret and hands the backup codes over once', async () => {
      mfa.checkSetupCode.mockResolvedValue({ isValid: true, secret: 'pending-sealed' });
      mfa.activateSetup.mockResolvedValue(['c1', 'c2']);

      await expect(service.confirmSetup(USER_ID, APP_CODE)).resolves.toEqual(['c1', 'c2']);

      expect(mfa.activateSetup).toHaveBeenCalledWith(USER_ID, 'pending-sealed');
      expect(isMarkedUsed(APP_CODE)).toBe(true);
      expect(failures()).toBe(0);
    });

    it('a wrong first code is counted, like every other code', async () => {
      mfa.checkSetupCode.mockResolvedValue({ isValid: false, secret: 'pending-sealed' });

      await expectAppError(
        service.confirmSetup(USER_ID, APP_CODE),
        400,
        'VERIFICATION_CODE_INVALID',
      );

      expect(mfa.activateSetup).not.toHaveBeenCalled();
      expect(failures()).toBe(1);
    });

    it('activation failing gives the slot and the used mark back, so the same code can be sent again', async () => {
      mfa.checkSetupCode.mockResolvedValue({ isValid: true, secret: 'pending-sealed' });
      const gone = new BadRequestException(appError('MFA_SETUP_NOT_FOUND'));
      mfa.activateSetup.mockRejectedValue(gone);

      await expect(service.confirmSetup(USER_ID, APP_CODE)).rejects.toBe(gone);

      expect(failures()).toBe(0);
      expect(isMarkedUsed(APP_CODE)).toBe(false);
    });
  });
});
