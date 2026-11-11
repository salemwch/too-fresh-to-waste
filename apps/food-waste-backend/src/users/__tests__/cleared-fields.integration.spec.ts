/**
 * Fields the account service clears are really removed (real MongoDB).
 *
 * Each of these used to "clear" a field by writing `undefined` into a
 * Mongoose update, which Mongoose drops before the update reaches MongoDB, so
 * the value stayed stored (found 2026-11-03; Semgrep
 * `wfa-mongoose-update-undefined-is-noop` now refuses the pattern):
 * - the phone code after the five-attempt lockout: the counter went back to 0
 *   with the same code still valid, so the lockout only paused guessing;
 * - the phone code after a successful verification, and after it expired;
 * - the pending TOTP secret after MFA was activated;
 * - the account lock on an admin unlock: login kept refusing the account;
 * - the email verification token (covered over HTTP in
 *   role-assignment.integration.spec.ts).
 */

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import * as argon2 from 'argon2';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { PasswordHistoryService } from '../../auth/services/password-history.service';
import { PasswordPolicyService } from '../../auth/services/password-policy.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { User, UserSchema, UserStatus, type UserDocument } from '../schemas/user.schema';
import { UsersService } from '../user.service';

const MONGO_URI = requireMongoTestUri();

const PHONE = '+21620123456';
const CODE = '482913';
const WRONG_CODE = '000000';
const MAX_ATTEMPTS = 5;

describe('Cleared account fields are removed (real MongoDB)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let usersService: UsersService;

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `one_time_secrets_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    userModel = connection.model(User.name, UserSchema) as unknown as Model<UserDocument>;

    const moduleRef = await Test.createTestingModule({
      providers: [
        UsersService,
        { provide: getModelToken(User.name), useValue: userModel },
        PhoneNumberService,
        RegexSecurityUtil,
        { provide: PasswordPolicyService, useValue: {} },
        { provide: SmsNotificationService, useValue: {} },
        { provide: PasswordHistoryService, useValue: {} },
        { provide: EventBusService, useValue: { emit: jest.fn().mockResolvedValue(undefined) } },
      ],
    }).compile();
    usersService = moduleRef.get(UsersService);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  /** A consumer with a pending phone code, stored as sendPhoneVerificationCode stores it. */
  async function withPhoneCode(fields: Record<string, unknown> = {}): Promise<string> {
    const _id = new Types.ObjectId();
    await userModel.collection.insertOne({
      _id,
      email: `otp-${_id.toHexString()}@example.test`,
      firstName: 'One',
      lastName: 'Time',
      role: 'consumer',
      status: 'active',
      isEmailVerified: true,
      phoneNumber: PHONE,
      isPhoneVerified: false,
      phoneVerificationCode: await argon2.hash(CODE),
      phoneVerificationExpires: new Date(Date.now() + 10 * 60 * 1000),
      phoneVerificationAttempts: 0,
      deletedAt: null,
      ...fields,
    } as never);
    return _id.toHexString();
  }

  async function raw(id: string): Promise<Record<string, unknown>> {
    const doc = await userModel.collection.findOne({ _id: new Types.ObjectId(id) });
    if (!doc) {
      throw new Error('account not found');
    }
    return doc as Record<string, unknown>;
  }

  describe('phone verification code', () => {
    it('after the lockout the code is gone, so the right code no longer verifies', async () => {
      const id = await withPhoneCode({ phoneVerificationAttempts: MAX_ATTEMPTS });

      await expect(usersService.verifyPhoneCode(id, PHONE, WRONG_CODE)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'VERIFICATION_ATTEMPTS_EXCEEDED' }),
      });

      const doc = await raw(id);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
      expect(doc).not.toHaveProperty('phoneVerificationExpires');
      expect(doc['phoneVerificationAttempts']).toBe(0);

      // The same code, now correct, must not get a fresh set of attempts.
      await expect(usersService.verifyPhoneCode(id, PHONE, CODE)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'VERIFICATION_CODE_MISSING' }),
      });
      expect((await raw(id))['isPhoneVerified']).toBe(false);
    });

    it('a successful verification removes the code', async () => {
      const id = await withPhoneCode();

      const result = await usersService.verifyPhoneCode(id, PHONE, CODE);

      expect(result.success).toBe(true);
      const doc = await raw(id);
      expect(doc['isPhoneVerified']).toBe(true);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
      expect(doc).not.toHaveProperty('phoneVerificationExpires');
    });

    it('an expired code is removed when it is tried', async () => {
      const id = await withPhoneCode({ phoneVerificationExpires: new Date(Date.now() - 1000) });

      await expect(usersService.verifyPhoneCode(id, PHONE, CODE)).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'VERIFICATION_CODE_EXPIRED' }),
      });

      const doc = await raw(id);
      expect(doc).not.toHaveProperty('phoneVerificationCode');
      expect(doc).not.toHaveProperty('phoneVerificationExpires');
    });
  });

  describe('MFA activation', () => {
    it('removes the pending TOTP secret and its time, and stores the active one it is given', async () => {
      const id = await withPhoneCode({
        mfaSettings: {
          isEnabled: false,
          pendingTotpSecret: 'PENDINGSECRETBASE32',
          pendingTotpCreatedAt: new Date(),
        },
      });

      const activated = await usersService.activatePendingTotp(
        id,
        'PENDINGSECRETBASE32',
        'enc:v1:sealed-active-secret',
        ['hashed-code'],
        new Date(),
      );

      expect(activated).toBe(true);
      const mfa = (await raw(id))['mfaSettings'] as Record<string, unknown>;
      expect(mfa['isEnabled']).toBe(true);
      expect(mfa['totpSecret']).toBe('enc:v1:sealed-active-secret');
      expect(mfa['backupCodes']).toEqual(['hashed-code']);
      expect(mfa).not.toHaveProperty('pendingTotpSecret');
      expect(mfa).not.toHaveProperty('pendingTotpCreatedAt');
    });
  });

  describe('MFA disable', () => {
    it('removes the secret and the pending setup instead of writing null', async () => {
      const id = await withPhoneCode({
        mfaSettings: {
          isEnabled: true,
          totpSecret: 'ACTIVESECRETBASE32',
          pendingTotpSecret: 'PENDINGSECRETBASE32',
          backupCodes: ['hashed-code'],
        },
      });

      expect(await usersService.disableMfa(id)).toBe(true);

      const mfa = (await raw(id))['mfaSettings'] as Record<string, unknown>;
      expect(mfa['isEnabled']).toBe(false);
      expect(mfa).not.toHaveProperty('totpSecret');
      expect(mfa).not.toHaveProperty('pendingTotpSecret');
      expect(mfa['backupCodes']).toEqual([]);
    });
  });

  describe('account lock', () => {
    const LOCKED = {
      accountLockedUntil: new Date(Date.now() + 60 * 60 * 1000),
      failedLoginAttempts: 7,
    };
    const AUDIT = { ipAddress: '127.0.0.1', userAgent: 'jest' };

    it('an admin unlock removes the lock, so login no longer refuses the account', async () => {
      const id = await withPhoneCode(LOCKED);

      await usersService.unlockAccount(id, new Types.ObjectId().toHexString(), AUDIT);

      const doc = await raw(id);
      expect(doc).not.toHaveProperty('accountLockedUntil');
      expect(doc['failedLoginAttempts']).toBe(0);
      expect(doc['auditLog']).toEqual([expect.objectContaining({ action: 'ACCOUNT_UNLOCKED' })]);
    });

    it('a successful login clears the lock and the failure count', async () => {
      const id = await withPhoneCode(LOCKED);

      await usersService.resetFailedLoginAttempts(id);

      const doc = await raw(id);
      expect(doc).not.toHaveProperty('accountLockedUntil');
      expect(doc['failedLoginAttempts']).toBe(0);
    });

    // An unlock is not a status change: the status and restore paths own that.
    it.each(Object.values(UserStatus).filter(status => status !== UserStatus.ACTIVE))(
      'an unlock leaves a %s account as it was',
      async status => {
        const id = await withPhoneCode({ ...LOCKED, status });

        await usersService.unlockAccount(id, new Types.ObjectId().toHexString(), AUDIT);
        await usersService.resetFailedLoginAttempts(id);

        expect((await raw(id))['status']).toBe(status);
      },
    );
  });
});
