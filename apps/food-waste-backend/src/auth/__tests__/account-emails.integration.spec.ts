/**
 * The account emails (`.claude/work/account-emails.md`), against a real
 * MongoDB replica set: the real UsersService writes, the real event bus and
 * AccountEmailsListener (bound by `@OnEvent`, as the app binds it), the real
 * EmailService rendering in the account's language. Only Resend's HTTP call
 * is replaced.
 *
 * - Password changed (in the app or by a reset: both go through
 *   `updatePassword`): one email, the time in Tunis, "signed out", and the
 *   way back for the account kind. Never to a disabled account.
 * - Closed: one email per closure, with the last day support can restore it;
 *   none for an erasure (the address is gone).
 * - Restored: one email, to the account restored.
 * - Welcome: once per account (`claimWelcomeEmail`), a verified ACTIVE
 *   consumer only, however many paths ask at once.
 * - A failed send never fails the action.
 *
 * The re-authentication lock email is ReauthenticationService's own unit spec
 * (`reauthentication.service.spec.ts`): it needs only the failure count.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/account-emails
 */

import { EMAIL_MESSAGES, formatEmailDate, formatEmailDateTime } from '@foodwaste/email-templates';
import { SUPPORT_EMAIL } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test, type TestingModule } from '@nestjs/testing';
import * as argon2 from 'argon2';
import axios, { type AxiosInstance } from 'axios';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { EmailService } from '../../email/email.service';
import { UserSchema, UserStatus, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { ACCOUNT_RESTORE_WINDOW_MS } from '../../users/utils/account-anonymization.util';
import { AccountEmailsListener } from '../listeners/account-emails.listener';
import { PasswordHistoryService } from '../services/password-history.service';
import { restoreDeadline, sendWelcomeInBackground } from '../utils/account-emails';
import { USER_PASSWORD_HASH_OPTIONS } from '../utils/password-hash';

const MONGO_URI = requireMongoTestUri();
const AUDIT = { ipAddress: '41.226.1.2', userAgent: 'jest' };
const ADMIN = { adminId: new Types.ObjectId().toString(), adminEmail: 'admin@test.local' };
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const NEW_PASSWORD = 'Zr4#pQ8!wLm2$Tv';
/** How long "no email" is watched for after the action. */
const QUIET_MS = 300;
const DAY_MS = 24 * 60 * 60 * 1000;

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
  EMAIL_FROM_NAME: 'Too Fresh To Waste',
  WEB_FRONTEND_URL: 'https://toofreshtowaste.com',
  PASSWORD_HISTORY_COUNT: '5',
};

interface SentEmail {
  to: string[];
  subject: string;
  html: string;
  text?: string;
}

async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await pause(20);
  }
}

describe('account emails (real MongoDB, real listener and EmailService)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let moduleRef: TestingModule;
  let users: UsersService;
  let email: EmailService;
  let post: jest.Mock;

  const sentTo = (address: string): SentEmail[] =>
    post.mock.calls.map(([, payload]) => payload as SentEmail).filter(p => p.to.includes(address));

  /** One sent email to `address`, waited for, then no second one in QUIET_MS. */
  const onlyEmailTo = async (address: string): Promise<SentEmail> => {
    await waitFor(() => sentTo(address).length > 0, `an email to ${address}`);
    await pause(QUIET_MS);
    const sent = sentTo(address);
    expect(sent).toHaveLength(1);
    return sent[0] as SentEmail;
  };

  const noEmailTo = async (address: string): Promise<void> => {
    await pause(QUIET_MS);
    expect(sentTo(address)).toEqual([]);
  };

  const account = async (over: Record<string, unknown> = {}) => {
    const _id = new Types.ObjectId();
    const address = `owner-${_id.toString()}@test.tn`;
    await connection.collection('users').insertOne({
      _id,
      email: address,
      password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS),
      authProvider: 'local',
      firstName: 'Amira',
      lastName: 'Ben Ali',
      role: 'consumer',
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      preferences: { language: 'ar' },
      tokenRevocationVersion: 0,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });
    return { id: _id.toString(), address };
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `account_emails_it_${process.pid}_${Date.now()}`,
    });
    await connection.asPromise();
    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    await userModel.createCollection();
    await userModel.syncIndexes();

    post = jest.fn();
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);
    const config = {
      get: (key: string, fallback?: string) => CONFIG[key] ?? fallback,
    } as unknown as ConfigService;
    email = new EmailService(config);

    moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        EventBusService,
        AccountEmailsListener,
        { provide: EmailService, useValue: email },
        {
          provide: UsersService,
          inject: [EventBusService],
          useFactory: (bus: EventBusService) =>
            new UsersService(
              userModel,
              {} as never,
              {} as never,
              {} as never,
              new PasswordHistoryService(config as never),
              bus,
              {} as never,
            ),
        },
      ],
    }).compile();
    await moduleRef.init();
    users = moduleRef.get(UsersService);
  }, 60_000);

  afterAll(async () => {
    await moduleRef.close();
    await connection.dropDatabase();
    await connection.close();
    jest.restoreAllMocks();
  });

  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ data: { id: 'msg_1' } });
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  describe('password changed', () => {
    it.each([
      ['changed in the app (current password)', PASSWORD],
      ['reset by link (no current password)', undefined],
    ])('%s: one email in Arabic, the time, signed out, reset link', async (_name, current) => {
      const { id, address } = await account();

      await users.updatePassword(id, NEW_PASSWORD, current);

      const sent = await onlyEmailTo(address);
      const ar = EMAIL_MESSAGES.ar;
      const stored = await userModel.findById(id).select('securitySettings').lean();
      const changedAt = stored?.securitySettings?.lastPasswordChange as Date;
      expect(sent.subject).toBe(ar.accountNotice.passwordChanged.subject);
      expect(sent.text).toContain(ar.accountNotice.passwordChanged.body);
      expect(sent.text).toContain(
        ar.mfaChanged.when.replace('{time}', formatEmailDateTime(changedAt, 'ar')),
      );
      expect(sent.text).toContain(ar.mfaChanged.signedOut);
      expect(sent.text).toContain('https://toofreshtowaste.com/ar/forgot-password');
      expect(sent.text).toContain(SUPPORT_EMAIL);
      expect(sent.text).not.toContain(NEW_PASSWORD);
    });

    it('a Google account with a linked password: secure Google, no reset link', async () => {
      const { id, address } = await account({ authProvider: 'google', googleId: 'g-1' });

      await users.updatePassword(id, NEW_PASSWORD, PASSWORD);

      const sent = await onlyEmailTo(address);
      expect(sent.text).toContain('Google');
      expect(sent.text).not.toContain('/forgot-password');
    });

    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED])(
      'no email to a %s account (the password still changes)',
      async status => {
        const { id, address } = await account({ status });

        await users.updatePassword(id, NEW_PASSWORD, PASSWORD);

        await noEmailTo(address);
        const stored = await userModel.findById(id).select('+password').lean();
        expect(await argon2.verify(stored?.password as string, NEW_PASSWORD)).toBe(true);
      },
    );

    it('a refused change (wrong current password) sends nothing', async () => {
      const { id, address } = await account();

      await expect(users.updatePassword(id, NEW_PASSWORD, 'wrong')).rejects.toBeDefined();

      await noEmailTo(address);
    });

    it('Resend down: the password is changed all the same', async () => {
      post.mockRejectedValue(Object.assign(new Error('bad request'), { isAxiosError: false }));
      const { id, address } = await account();

      await expect(users.updatePassword(id, NEW_PASSWORD, PASSWORD)).resolves.toBeUndefined();

      await waitFor(() => sentTo(address).length > 0, 'the attempt');
      const stored = await userModel.findById(id).select('+password').lean();
      expect(await argon2.verify(stored?.password as string, NEW_PASSWORD)).toBe(true);
    });
  });

  describe('account closed', () => {
    it('one email, in English for an English reader, with the last day to restore', async () => {
      const { id, address } = await account({ preferences: { language: 'en' } });

      await users.softDelete(id, 'User requested', AUDIT);

      const sent = await onlyEmailTo(address);
      const en = EMAIL_MESSAGES.en.accountClosed;
      const closed = await userModel.findById(id).select('deletedAt').lean();
      const closedAt = closed?.deletedAt as Date;
      expect(sent.subject).toBe(en.subject);
      expect(sent.text).toContain(en.body.replace('{time}', formatEmailDateTime(closedAt, 'en')));
      expect(sent.text).toContain(formatEmailDate(restoreDeadline(closedAt), 'en'));
      expect(sent.text).toContain(SUPPORT_EMAIL);
    });

    it('the last day is inside the restore window, a whole day before it ends', () => {
      const closedAt = new Date('2026-12-07T23:30:00Z');

      const deadline = restoreDeadline(closedAt);

      expect(deadline.getTime()).toBe(closedAt.getTime() + ACCOUNT_RESTORE_WINDOW_MS - DAY_MS);
      expect(deadline.getTime()).toBeLessThan(closedAt.getTime() + ACCOUNT_RESTORE_WINDOW_MS);
    });

    it('an admin closing it sends the same one email; a second close sends none', async () => {
      const { id, address } = await account();

      await users.softDelete(id, 'Admin deletion', AUDIT, ADMIN);
      await onlyEmailTo(address);
      post.mockClear();
      await users.softDelete(id, 'Admin deletion', AUDIT, ADMIN);

      await noEmailTo(address);
    });

    it('an erasure sends no closure email (the address is anonymised)', async () => {
      const { id, address } = await account();

      await users.eraseAccount(id, 'complete_deletion', AUDIT);

      await noEmailTo(address);
      expect(post).not.toHaveBeenCalled();
    });
  });

  describe('account restored', () => {
    it('one email to the restored account, without the closure one repeated', async () => {
      const { id, address } = await account();
      await users.softDelete(id, 'User requested', AUDIT);
      await onlyEmailTo(address);
      post.mockClear();

      await users.restore(id, AUDIT, ADMIN);

      const sent = await onlyEmailTo(address);
      expect(sent.subject).toBe(EMAIL_MESSAGES.ar.accountNotice.restored.subject);
      expect(sent.text).toContain(EMAIL_MESSAGES.ar.accountNotice.restored.body);
      expect(sent.text).not.toContain(EMAIL_MESSAGES.ar.mfaChanged.signedOut);
    });

    it('a refused restore (window ended) sends nothing', async () => {
      const { id, address } = await account({
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - ACCOUNT_RESTORE_WINDOW_MS - DAY_MS),
      });

      await expect(users.restore(id, AUDIT, ADMIN)).rejects.toBeDefined();

      await noEmailTo(address);
    });
  });

  describe('welcome', () => {
    const welcome = (userId: string): void =>
      sendWelcomeInBackground({ users, email, logger: new Logger('test') }, userId);

    it('a verified ACTIVE consumer: one welcome, however many paths ask at once', async () => {
      const { id, address } = await account();

      welcome(id);
      welcome(id);
      welcome(id);

      const sent = await onlyEmailTo(address);
      expect(sent.subject).toBe(EMAIL_MESSAGES.ar.welcome.subject);
      const stored = await userModel.findById(id).select('welcomeEmailSentAt').lean();
      expect(stored?.welcomeEmailSentAt).toBeInstanceOf(Date);
    });

    it('five parallel claims: exactly one wins', async () => {
      const { id } = await account();

      const claims = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const claim = await users.claimWelcomeEmail(id);
          return claim;
        }),
      );

      expect(claims.filter(claim => claim !== null)).toHaveLength(1);
    });

    it.each<[string, Record<string, unknown>]>([
      ['a merchant', { role: 'merchant' }],
      ['a driver', { role: 'driver' }],
      ['an admin', { role: 'admin' }],
      ['an unverified account', { isEmailVerified: false, status: UserStatus.PENDING }],
      ['a suspended account', { status: UserStatus.SUSPENDED }],
      ['a closed account', { status: UserStatus.DELETED, deletedAt: new Date() }],
      ['an account already welcomed', { welcomeEmailSentAt: new Date('2026-01-01') }],
    ])('%s: no welcome, nothing stamped', async (_name, over) => {
      const { id, address } = await account(over);

      welcome(id);

      await noEmailTo(address);
      const stored = await userModel.findById(id).select('welcomeEmailSentAt').lean();
      expect(stored?.welcomeEmailSentAt ?? null).toEqual(
        (over['welcomeEmailSentAt'] as Date | undefined) ?? null,
      );
    });

    it('an account stored before the field (no welcomeEmailSentAt at all) is welcomed', async () => {
      const { id, address } = await account();
      await connection
        .collection('users')
        .updateOne({ _id: new Types.ObjectId(id) }, { $unset: { welcomeEmailSentAt: 1 } });

      welcome(id);

      await onlyEmailTo(address);
    });
  });
});
