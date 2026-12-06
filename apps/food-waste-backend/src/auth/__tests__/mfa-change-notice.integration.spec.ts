/**
 * What follows a two-step change, against a real MongoDB replica set and a
 * real Redis, over HTTP. Only Resend's HTTP call is replaced: the email is
 * rendered by the real EmailService, in the account's language.
 *
 * Contract: `.claude/work/merchant-signup-followups.md`, "Second round", R3
 * and its decision (owner, 2026-11-10).
 * - Turning two-step on (verify-setup) or off (disable), or replacing the
 *   backup codes (regenerate), sends the owner one email in their language,
 *   saying what changed and when (Tunis time), with a "this was not you"
 *   path: reset the password, then write to SUPPORT_EMAIL. It never carries a
 *   code, a secret or an IP address.
 * - Only an account in MAILABLE_STATUSES (ACTIVE, PENDING) is mailed.
 * - The email goes out after the answer: a failing mailer leaves the 200,
 *   and the failure is logged with the request's correlation id.
 * - Turning two-step on or off ends every other session of the account (its
 *   refresh is refused, its access token rejected); the caller's session
 *   keeps working. New backup codes end nothing.
 * - Second round (S1, S2, S6, S7): the answer's `otherSessions` says what
 *   happened (ended / all-ended / unchanged) and the email says "signed out"
 *   only when something was; one write ends the other sessions, those in
 *   their rotation grace too; a missing or empty `authProvider` is local on
 *   both routes; the reset link carries the reader's locale.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/mfa-change-notice
 */

import { createHmac, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { EMAIL_MESSAGES, type MfaChangeCopy } from '@foodwaste/email-templates';
import { SUPPORT_EMAIL, UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import axios, { type AxiosInstance } from 'axios';
import cookieParser from 'cookie-parser';
import type { NextFunction, Request, Response } from 'express';
import { Connection, Model, Types } from 'mongoose';

import { DefaultBagListingService } from '../../availability/default-bag-listing.service';
import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { KillSwitch } from '../../app-config/feature-flags';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CorrelationIdMiddleware } from '../../common/middleware/correlation-id.middleware';
import { CacheService } from '../../common/services/cache.service';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
} from '../../establishments/schemas/establishment.schema';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { RedisService } from '../../redis/redis.service';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import {
  RefreshToken,
  RefreshTokenSchema,
  type RefreshTokenDocument,
} from '../schemas/refresh-token.schema';
import { AuthSecurityService } from '../services/auth-security.service';
import { CaptchaService } from '../services/captcha.service';
import { CsrfService } from '../services/csrf.service';
import { GoogleAuthService } from '../services/google-auth.service';
import { GoogleNonceService } from '../services/google-nonce.service';
import { MerchantAccountService } from '../services/merchant-account.service';
import { MfaChallengeService } from '../services/mfa-challenge.service';
import { MfaService } from '../services/mfa.service';
import { PasswordHistoryService } from '../services/password-history.service';
import { PasswordPolicyService } from '../services/password-policy.service';
import { SessionRevocationService } from '../services/session-revocation.service';
import {
  LOGOUT_REVOKE_REASON,
  MFA_CHANGED_REVOKE_REASON,
  ROTATION_REVOKE_REASON,
  TokenService,
} from '../services/token.service';
import { JwtStrategy } from '../strategies/jwt.strategie';
import { USER_PASSWORD_HASH_OPTIONS } from '../utils/password-hash';
import { ReauthenticationService } from '../services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `mfa_change_notice_it_${process.pid}_${Date.now()}`;
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const SWITCH_KEYS = Object.values(KillSwitch);
const WEB = 'https://toofreshtowaste.com';
/** SessionRevocationService's Redis key for an ended session. */
const ENDED_SESSION_KEY = 'auth:ended-session:';
const DAY_S = 24 * 60 * 60;
/** How long "no further email" is watched for, after the answer. */
const QUIET_MS = 400;
const AR = EMAIL_MESSAGES.ar.mfaChanged;
/** The forgot-password page in the reader's language: every account here reads Arabic. */
const RESET_LINK = `${WEB}/ar/forgot-password`;

/** A catalog line as a reader sees it: no `**`, the support address and provider filled in. */
const fill = (line: string, provider = ''): string =>
  line.replace(/\*\*/g, '').replace('{email}', SUPPORT_EMAIL).replace('{provider}', provider);

/** A collaborator outside the path under test: every method is a no-op mock. */
function sideChannel<T>(overrides: Record<PropertyKey, unknown> = {}): T {
  const fns = new Map<PropertyKey, jest.Mock>();
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, prop) => {
      if (prop === 'then' || prop === 'onModuleInit' || prop === 'onModuleDestroy') {
        return undefined;
      }
      if (prop in overrides) {
        return overrides[prop];
      }
      if (!fns.has(prop)) {
        fns.set(prop, jest.fn().mockResolvedValue(undefined));
      }
      return fns.get(prop);
    },
  }) as T;
}

/** RFC 6238 TOTP (HMAC-SHA1, 6 digits, 30 s), written out so no library decides it. */
function totp(base32Secret: string, at = Date.now()): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const char of base32Secret.replace(/=+$/, '').toUpperCase()) {
    bits += alphabet.indexOf(char).toString(2).padStart(5, '0');
  }
  const key = Buffer.from((bits.match(/.{8}/g) ?? []).map(byte => parseInt(byte, 2)));
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(at / 1000 / 30)));
  const mac = createHmac('sha1', key).update(counter).digest();
  const offset = (mac[mac.length - 1] ?? 0) & 0x0f;
  const value = (mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000;
  return String(value).padStart(6, '0');
}

async function waitFor(check: () => boolean, label: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`timed out waiting for ${label}`);
    }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

async function pause(ms: number): Promise<void> {
  await new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * How an account signs in: its provider, and whether a password is stored.
 * `unset` and `empty` are stored shapes, not providers: `authProvider` missing
 * (written before the field) or an empty string, both read as local.
 */
interface SignsIn {
  provider: 'local' | 'google' | 'unset' | 'empty';
  password: boolean;
}
const LOCAL_WITH_PASSWORD: SignsIn = { provider: 'local', password: true };

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  body: Json;
}
interface Session {
  accessToken: string;
  refreshToken: string;
  familyId: string;
}
interface Account {
  id: string;
  email: string;
}
interface SentEmail {
  to: string[];
  subject: string;
  html: string;
  text?: string;
}

/** The HTML's text as a reader sees it: no `<!-- -->` between text nodes, entities decoded. */
const prose = (html: string): string =>
  html
    .replace(/<!-- -->/g, '')
    .replace(/&#x27;|&#39;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/&amp;/g, '&');

describe('Two-step change: owner email and other sessions signed out (replica set and Redis)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let tokenService: TokenService;
  let mfaService: MfaService;
  let emailService: EmailService;
  let jwtService: JwtService;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  const jwtSecret = randomBytes(32).toString('hex');
  let redis: Awaited<ReturnType<RedisService['getClient']>>;
  const post = jest.fn();

  const createdIds: string[] = [];
  let seq = 0;
  const run = randomBytes(3).toString('hex');

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    options: { body?: unknown; bearer?: string; correlationId?: string } = {},
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.bearer !== undefined ? { authorization: `Bearer ${options.bearer}` } : {}),
        ...(options.correlationId !== undefined
          ? { 'x-correlation-id': options.correlationId }
          : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Json) : {};
    const body =
      res.status < 300 && typeof parsed['data'] === 'object' && parsed['data'] !== null
        ? (parsed['data'] as Json)
        : parsed;
    return { status: res.status, body };
  };

  /**
   * An ACTIVE, verified account whose stored language is Arabic, signing in
   * as `signsIn` says: by default a local account with a password.
   */
  const anArabicAccount = async (signsIn: SignsIn = LOCAL_WITH_PASSWORD): Promise<Account> => {
    const email = `mfa-notice-${run}-${++seq}@example.com`;
    const user = await userModel.create({
      email,
      authProvider: signsIn.provider === 'google' ? 'google' : 'local',
      ...(signsIn.provider === 'google' ? { googleId: `google-${run}-${seq}` } : {}),
      ...(signsIn.password
        ? { password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS) }
        : {}),
      firstName: 'Amel',
      lastName: 'Ben Salah',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      preferences: { language: 'ar' },
    });
    const id = user._id.toString();
    createdIds.push(id);
    // Written past Mongoose (no default, no enum check), as the database holds it.
    if (signsIn.provider === 'unset') {
      await userModel.collection.updateOne({ _id: user._id }, { $unset: { authProvider: '' } });
    } else if (signsIn.provider === 'empty') {
      await userModel.collection.updateOne({ _id: user._id }, { $set: { authProvider: '' } });
    }
    return { id, email };
  };

  /** A session opened now, as a sign-in issues it (its access token names it: `sid`). */
  const signIn = async (account: Account): Promise<Session> => {
    const pair = await tokenService.generateTokenPair(account.id, account.email, UserRole.CONSUMER);
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      familyId: pair.familyId,
    };
  };

  /** The revocation reasons stored for one session's refresh tokens. */
  const storedReasons = async (session: Session): Promise<Array<string | null>> => {
    const tokens = await refreshTokenModel
      .find({ familyId: session.familyId })
      .select('isRevoked revokedReason')
      .lean<Array<{ isRevoked: boolean; revokedReason?: string }>>();
    return tokens.map(token => (token.isRevoked ? (token.revokedReason ?? '') : null));
  };

  /** Turns two-step on through the API from `session`; returns the secret and backup codes. */
  const turnOn = async (
    session: Session,
    correlationId?: string,
    signsIn: SignsIn = LOCAL_WITH_PASSWORD,
  ): Promise<{ secret: string; backupCodes: string[]; reply: Reply }> => {
    // An account with no password re-authenticates by a recent sign-in instead.
    const setup = await call('POST', '/auth/mfa/setup', {
      bearer: session.accessToken,
      body: signsIn.password ? { currentPassword: PASSWORD } : {},
    });
    expect(setup.status).toBe(200);
    const secret = String(setup.body['manualEntryKey']);
    const reply = await call('POST', '/auth/mfa/verify-setup', {
      bearer: session.accessToken,
      body: { code: totp(secret) },
      ...(correlationId !== undefined ? { correlationId } : {}),
    });
    const backupCodes = (reply.body['backupCodes'] as string[] | undefined) ?? [];
    return { secret, backupCodes, reply };
  };

  /** Whether the session still works: its access token is accepted and its refresh succeeds. */
  const sessionWorks = async (session: Session): Promise<{ access: number; refresh: number }> => {
    const access = await call('GET', '/auth/mfa/status', { bearer: session.accessToken });
    const refresh = await call('POST', '/auth/refresh', {
      body: { refreshToken: session.refreshToken },
    });
    return { access: access.status, refresh: refresh.status };
  };

  const emailsTo = (account: Account): SentEmail[] =>
    post.mock.calls
      .map(args => (args as [string, SentEmail])[1])
      .filter(sent => sent.to.includes(account.email));

  /** The one email `account` gets: waits for it, then checks no second one follows. */
  const theOneEmailTo = async (account: Account): Promise<SentEmail> => {
    await waitFor(() => emailsTo(account).length > 0, `an email to ${account.email}`);
    await pause(QUIET_MS);
    const sent = emailsTo(account);
    expect(sent).toHaveLength(1);
    return sent[0] as SentEmail;
  };

  /** What every two-step email must say, and must not carry. */
  const expectArabicNotice = (
    sent: SentEmail,
    copy: MfaChangeCopy,
    options: {
      signedOut: boolean;
      secrets: string[];
      /** The "this was not you" path: a password reset (default), or securing the provider. */
      wayBack?: 'reset-password' | 'Google';
    },
  ): void => {
    // What a reader sees: the markup (colours such as #111827) is not text.
    const html = prose(sent.html).replace(/<[^>]*>/g, ' ');
    const text = sent.text ?? '';
    const wayBack = options.wayBack ?? 'reset-password';
    // The notice's bold opening is its own element: read it with the tags simply dropped.
    const noticeLines = [prose(sent.html).replace(/<[^>]*>/g, ''), text];
    expect(sent.subject).toBe(copy.subject);
    expect(sent.html).toContain('lang="ar"');
    expect(sent.html).toContain('dir="rtl"');
    for (const body of noticeLines) {
      if (wayBack === 'reset-password') {
        expect(body).toContain(fill(AR.notice));
        expect(body).not.toContain(fill(AR.providerNotice, 'Google'));
      } else {
        expect(body).toContain(fill(AR.providerNotice, wayBack));
        expect(body).not.toContain(fill(AR.notice));
      }
    }
    for (const body of [html, text]) {
      expect(body).toContain(copy.body);
      expect(body).toContain(SUPPORT_EMAIL);
      if (wayBack === 'reset-password') {
        expect(body).toContain(RESET_LINK);
        expect(body).toContain(AR.button);
      } else {
        expect(body).toContain(wayBack);
        expect(body).not.toContain('forgot-password');
        expect(body).not.toContain(AR.button);
      }
      expect(body).toContain('(بتوقيت تونس)');
      expect(body.includes(AR.signedOut)).toBe(options.signedOut);
      expect(body).not.toMatch(/\{\w+\}/);
      // No code, no secret, no IP address.
      expect(body).not.toMatch(/\b\d{6}\b/);
      expect(body).not.toMatch(/\b\d{1,3}(\.\d{1,3}){3}\b|::1|::ffff/);
      for (const secret of options.secrets) {
        expect(body).not.toContain(secret);
      }
    }
  };

  beforeAll(async () => {
    for (const key of SWITCH_KEYS) {
      delete process.env[key];
    }
    const config = {
      NODE_ENV: 'test',
      JWT_SECRET: jwtSecret,
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      JWT_EXPIRES_IN: '20m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
      GOOGLE_CLIENT_ID: 'mfa-notice-it.apps.googleusercontent.com',
      REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
      REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
      REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
      RESEND_API_KEY: 're_test_key',
      EMAIL_FROM_ADDRESS: 'no-reply@toofreshtowaste.com',
      EMAIL_FROM_NAME: 'Too Fresh To Waste',
      WEB_FRONTEND_URL: `${WEB}/`,
    };

    // The real EmailService, with only Resend's HTTP call replaced.
    jest.spyOn(axios, 'create').mockReturnValue({ post } as unknown as AxiosInstance);

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
        MongooseModule.forRoot(MONGO_URI, { dbName: DB_NAME }),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: RefreshToken.name, schema: RefreshTokenSchema },
          { name: Establishment.name, schema: EstablishmentSchema },
        ]),
        EventEmitterModule.forRoot(),
        PassportModule,
        JwtModule.register({ secret: config.JWT_SECRET }),
        ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 1 }], skipIf: () => true }),
      ],
      controllers: [AuthController],
      providers: [
        AuthService,
        ReauthenticationService,
        UsersService,
        TokenService,
        JwtStrategy,
        SessionRevocationService,
        RedisService,
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        GoogleAuthService,
        GoogleNonceService,
        MerchantAccountService,
        EstablishmentsService,
        { provide: StorePageRevalidationService, useValue: storePageRevalidationStub() },
        { provide: DefaultBagListingService, useValue: defaultBagListingStub() },
        MfaService,
        MfaChallengeService,
        EmailService,
        {
          provide: CacheService,
          useValue: sideChannel({
            getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
              const value = await factory();
              return value;
            },
          }),
        },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel() },
        {
          provide: AuthSecurityService,
          useValue: sideChannel({
            isIpBlocked: async () => {
              const blocked = await Promise.resolve(false);
              return blocked;
            },
            detectSuspiciousActivity: async () => {
              const suspicious = await Promise.resolve(false);
              return suspicious;
            },
            checkLoginAttempts: async () => {
              const verdict = await Promise.resolve({ allowed: true });
              return verdict;
            },
          }),
        },
        { provide: CaptchaService, useValue: sideChannel() },
        { provide: CsrfService, useValue: sideChannel() },
        { provide: SupabaseStorageService, useValue: sideChannel() },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    const correlation = new CorrelationIdMiddleware();
    app.use((req: Request, res: Response, next: NextFunction) => correlation.use(req, res, next));
    app.use(cookieParser(randomBytes(32).toString('hex')));
    app.useGlobalPipes(createAppValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    tokenService = moduleRef.get(TokenService);
    refreshTokenModel = moduleRef.get<Model<RefreshTokenDocument>>(
      getModelToken(RefreshToken.name),
    );
    mfaService = moduleRef.get(MfaService);
    emailService = moduleRef.get(EmailService);
    jwtService = moduleRef.get(JwtService);
    const redisService = moduleRef.get(RedisService);
    expect(redisService.isConnected()).toBe(true);
    redis = await redisService.getClient();
  });

  beforeEach(() => {
    post.mockReset();
    post.mockResolvedValue({ data: { id: 'msg_1' } });
  });

  afterEach(() => {
    jest.restoreAllMocks();
    // restoreAllMocks puts axios.create back; the service already holds its client.
  });

  afterAll(async () => {
    if (redis?.isOpen) {
      const keys: string[] = [];
      for (const id of createdIds) {
        for await (const batch of redis.scanIterator({ MATCH: `mfa-*${id}*`, COUNT: 500 })) {
          keys.push(...(Array.isArray(batch) ? batch : [batch]));
        }
      }
      if (keys.length > 0) {
        await redis.del(keys);
      }
    }
    await connection?.dropDatabase();
    await app?.close();
  });

  describe('turning two-step on (POST /auth/mfa/verify-setup)', () => {
    it('emails the owner once, in Arabic: on, when, other devices signed out, what to do if it was not them', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      await signIn(account);

      const { secret, backupCodes, reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(backupCodes).toHaveLength(10);
      expect(reply.body['otherSessions']).toBe('ended');
      const sent = await theOneEmailTo(account);
      expectArabicNotice(sent, AR.enabled, {
        signedOut: true,
        secrets: [secret, ...backupCodes],
      });
    });

    it('signs every other session out, and the current one keeps working', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const others = [await signIn(account), await signIn(account)];
      for (const other of others) {
        const before = await call('GET', '/auth/mfa/status', { bearer: other.accessToken });
        expect(before.status).toBe(200);
      }

      const { reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('ended');
      for (const other of others) {
        expect(await sessionWorks(other)).toEqual({ access: 401, refresh: 401 });
      }
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });

    it('no other session to end: the answer says unchanged, and the email says nobody was signed out', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);

      const { secret, backupCodes, reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('unchanged');
      expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
        signedOut: false,
        secrets: [secret, ...backupCodes],
      });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });
  });

  describe('what is stored when the other sessions end', () => {
    it('their refresh tokens carry the two-step reason; the current one, an already-ended session and another account are untouched', async () => {
      const account = await anArabicAccount();
      const stranger = await anArabicAccount();
      const current = await signIn(account);
      const other = await signIn(account);
      const signedOut = await signIn(account);
      const strangers = await signIn(stranger);
      await tokenService.endFamily(account.id, signedOut.familyId);

      const { reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(await storedReasons(other)).toEqual([MFA_CHANGED_REVOKE_REASON]);
      // Stored: the ended-session entry only has to outlive the access tokens (20m + 1m).
      expect(await redis.ttl(ENDED_SESSION_KEY + other.familyId)).toBeLessThanOrEqual(21 * 60);
      expect(MFA_CHANGED_REVOKE_REASON).toBe('Two-step verification changed');
      expect(await storedReasons(current)).toEqual([null]);
      expect(await storedReasons(signedOut)).toEqual([LOGOUT_REVOKE_REASON]);
      expect(await storedReasons(strangers)).toEqual([null]);
      expect(await sessionWorks(strangers)).toEqual({ access: 200, refresh: 200 });
    });

    it('a failed write still refuses the other sessions at once, and the answer is 200', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const other = await signIn(account);
      const updateMany = refreshTokenModel.updateMany.bind(refreshTokenModel);
      jest.spyOn(refreshTokenModel, 'updateMany').mockImplementation(((
        filter: Json,
        update: Json,
      ) => {
        const set = (update['$set'] as Json | undefined) ?? {};
        if (set['revokedReason'] === MFA_CHANGED_REVOKE_REASON) {
          throw new Error('write refused');
        }
        return updateMany(filter, update);
      }) as never);

      const { reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('ended');
      expect(await storedReasons(other)).toEqual([null]);
      // Not stored: the entry outlives any refresh token (remember me: 365 days).
      expect(await redis.ttl(ENDED_SESSION_KEY + other.familyId)).toBeGreaterThan(364 * DAY_S);
      expect(await sessionWorks(other)).toEqual({ access: 401, refresh: 401 });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });

    it.each<[string, () => void]>([
      [
        'the devices list',
        () => {
          jest
            .spyOn(AuthService.prototype, 'listSessions')
            .mockRejectedValueOnce(new Error('read refused'));
        },
      ],
      [
        'the sessions the write ended',
        () => {
          const distinct = refreshTokenModel.distinct.bind(refreshTokenModel);
          jest.spyOn(refreshTokenModel, 'distinct').mockImplementation(((
            field: string,
            filter: Json,
          ) => {
            if (filter['revokedReason'] === MFA_CHANGED_REVOKE_REASON) {
              throw new Error('read refused');
            }
            return distinct(field, filter);
          }) as never);
        },
      ],
    ])(
      'when %s cannot be read, every session ends, the current one too (fails closed); the answer is 200 and the email goes out',
      async (_read, refuse) => {
        const account = await anArabicAccount();
        const current = await signIn(account);
        const other = await signIn(account);
        refuse();

        const { secret, backupCodes, reply } = await turnOn(current);
        jest.restoreAllMocks();

        expect(reply.status).toBe(200);
        expect(reply.body['otherSessions']).toBe('all-ended');
        expect(await sessionWorks(other)).toEqual({ access: 401, refresh: 401 });
        expect(await sessionWorks(current)).toEqual({ access: 401, refresh: 401 });
        expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
          signedOut: true,
          secrets: [secret, ...backupCodes],
        });
      },
    );

    it('nothing could be ended: still 200 (two-step did change), unchanged, logged with the correlation id, and the email does not say signed out', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const other = await signIn(account);
      const updateMany = refreshTokenModel.updateMany.bind(refreshTokenModel);
      jest.spyOn(refreshTokenModel, 'updateMany').mockImplementation(((
        filter: Json,
        update: Json,
      ) => {
        const set = (update['$set'] as Json | undefined) ?? {};
        if (set['isRevoked'] === true) {
          throw new Error('write refused');
        }
        return updateMany(filter, update);
      }) as never);
      jest.spyOn(refreshTokenModel, 'distinct').mockRejectedValue(new Error('read refused'));
      jest
        .spyOn(UsersService.prototype, 'incrementTokenRevocationVersion')
        .mockRejectedValue(new Error('write refused'));
      const logged = jest.spyOn(Logger.prototype, 'error');
      const correlationId = `corr-${randomBytes(6).toString('hex')}`;

      const { secret, backupCodes, reply } = await turnOn(current, correlationId);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('unchanged');
      expect(
        logged.mock.calls.some(
          ([message, context]) =>
            message === 'Could not end the sessions after a two-step change' &&
            (context as Json | undefined)?.['correlationId'] === correlationId,
        ),
      ).toBe(true);
      jest.restoreAllMocks();
      expect(await sessionWorks(other)).toEqual({ access: 200, refresh: 200 });
      expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
        signedOut: false,
        secrets: [secret, ...backupCodes],
      });
    });

    it('one write ends every other session: one signed in while the change is written is ended too', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const other = await signIn(account);
      let late: Session | undefined;
      const updateMany = refreshTokenModel.updateMany.bind(refreshTokenModel);
      jest.spyOn(refreshTokenModel, 'updateMany').mockImplementation((async (
        filter: Json,
        update: Json,
      ) => {
        const set = (update['$set'] as Json | undefined) ?? {};
        if (set['revokedReason'] === MFA_CHANGED_REVOKE_REASON && late === undefined) {
          // A sign-in that lands just before the sessions are ended.
          late = await signIn(account);
        }
        const result = await updateMany(filter, update);
        return result;
      }) as never);

      const { reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      jest.restoreAllMocks();
      expect(late).toBeDefined();
      expect(await storedReasons(other)).toEqual([MFA_CHANGED_REVOKE_REASON]);
      expect(await storedReasons(late as Session)).toEqual([MFA_CHANGED_REVOKE_REASON]);
      expect(await sessionWorks(late as Session)).toEqual({ access: 401, refresh: 401 });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });

    it('only sessions the devices list hides: they end all the same, but the answer says unchanged and the email does not say signed out', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const expired = await signIn(account);
      const belowVersion = await signIn(account);
      await refreshTokenModel.collection.updateMany(
        { familyId: expired.familyId },
        { $set: { expiresAt: new Date(Date.now() - 60_000) } },
      );
      await refreshTokenModel.collection.updateMany(
        { familyId: belowVersion.familyId },
        { $set: { tokenVersion: -1 } },
      );
      const listed = await call('GET', '/auth/sessions', { bearer: current.accessToken });
      expect(
        (listed.body['sessions'] as Array<{ sessionId: string }>).map(session => session.sessionId),
      ).toEqual([current.familyId]);

      const { secret, backupCodes, reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('unchanged');
      expect(await storedReasons(belowVersion)).toEqual([MFA_CHANGED_REVOKE_REASON]);
      // The `expiresAt` TTL index reaps a backdated row whenever MongoDB's TTL
      // monitor runs (every 60 s), so it is revoked or already gone; never live.
      expect([[], [MFA_CHANGED_REVOKE_REASON]]).toContainEqual(await storedReasons(expired));
      expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
        signedOut: false,
        secrets: [secret, ...backupCodes],
      });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });

    it('a listed session next to hidden ones: the answer says ended, and the email says signed out', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const listed = await signIn(account);
      const expired = await signIn(account);
      await refreshTokenModel.collection.updateMany(
        { familyId: expired.familyId },
        { $set: { expiresAt: new Date(Date.now() - 60_000) } },
      );

      const { secret, backupCodes, reply } = await turnOn(current);

      expect(reply.body['otherSessions']).toBe('ended');
      expect(await sessionWorks(listed)).toEqual({ access: 401, refresh: 401 });
      expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
        signedOut: true,
        secrets: [secret, ...backupCodes],
      });
    });

    it('a session caught between a rotation and its next token is ended too; the list does not show it, so the answer says unchanged', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const rotating = await signIn(account);
      await refreshTokenModel.updateMany(
        { familyId: rotating.familyId },
        {
          $set: {
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: ROTATION_REVOKE_REASON,
          },
        },
      );

      const { reply } = await turnOn(current);

      expect(reply.status).toBe(200);
      expect(reply.body['otherSessions']).toBe('unchanged');
      expect(await storedReasons(rotating)).toEqual([MFA_CHANGED_REVOKE_REASON]);
      expect(await sessionWorks(rotating)).toEqual({ access: 401, refresh: 401 });
    });
  });

  describe('turning two-step off (POST /auth/mfa/disable)', () => {
    it('emails the owner once, in Arabic, and signs every other session out; the current one keeps working', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const { secret, backupCodes } = await turnOn(current);
      await theOneEmailTo(account);
      post.mockClear();
      const other = await signIn(account);

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: current.accessToken,
        body: { code: backupCodes[0] },
      });

      expect(reply.status).toBe(200);
      expect(reply.body['isEnabled']).toBe(false);
      expect(reply.body['otherSessions']).toBe('ended');
      const sent = await theOneEmailTo(account);
      expectArabicNotice(sent, AR.disabled, { signedOut: true, secrets: [secret, ...backupCodes] });
      expect(await sessionWorks(other)).toEqual({ access: 401, refresh: 401 });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });

    it('a failed code changes nothing: no email, no session ended', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      await turnOn(current);
      await theOneEmailTo(account);
      post.mockClear();
      const other = await signIn(account);

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: current.accessToken,
        body: { code: 'ZZZZZZZZ' },
      });

      expect(reply.status).toBe(400);
      await pause(QUIET_MS);
      expect(emailsTo(account)).toHaveLength(0);
      expect(await sessionWorks(other)).toEqual({ access: 200, refresh: 200 });
    });
  });

  describe('new backup codes (POST /auth/mfa/backup-codes/regenerate)', () => {
    it('emails the owner once, in Arabic, with no sign-out line, and leaves the other session alive', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const { secret, backupCodes } = await turnOn(current);
      await theOneEmailTo(account);
      post.mockClear();
      const other = await signIn(account);

      const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer: current.accessToken,
        body: { code: backupCodes[0] },
      });

      expect(reply.status).toBe(200);
      const fresh = (reply.body['backupCodes'] as string[] | undefined) ?? [];
      expect(fresh).toHaveLength(10);
      // New codes end nothing, so the answer says nothing about other sessions.
      expect(reply.body).not.toHaveProperty('otherSessions');
      const sent = await theOneEmailTo(account);
      expectArabicNotice(sent, AR.backupCodes, {
        signedOut: false,
        secrets: [secret, ...backupCodes, ...fresh],
      });
      expect(await sessionWorks(other)).toEqual({ access: 200, refresh: 200 });
      expect(await sessionWorks(current)).toEqual({ access: 200, refresh: 200 });
    });
  });

  /**
   * The way back follows forgot-password's rule (socialSignInProvider): a
   * Google account gets "sign in with Google" there, even with a linked
   * password, so its two-step email says to secure Google; a local account,
   * with a password or without, gets a reset link. Each row checks both
   * routes, so they cannot drift.
   */
  describe.each<[string, SignsIn, 'reset-password' | 'Google']>([
    ['a local account with a password', LOCAL_WITH_PASSWORD, 'reset-password'],
    ['a local account without one', { provider: 'local', password: false }, 'reset-password'],
    ['a Google account that linked a password', { provider: 'google', password: true }, 'Google'],
    ['a Google account without one', { provider: 'google', password: false }, 'Google'],
    // Stored shapes read as local, through both routes alike (schema default 'local').
    [
      'an account stored without authProvider',
      { provider: 'unset', password: true },
      'reset-password',
    ],
    [
      'an account whose authProvider is empty',
      { provider: 'empty', password: true },
      'reset-password',
    ],
  ])('the way back if it was not them: %s', (_label, signsIn, wayBack) => {
    it('turning two-step on and off: the same way back, in Arabic', async () => {
      const account = await anArabicAccount(signsIn);
      const current = await signIn(account);
      await signIn(account);

      const { secret, backupCodes, reply } = await turnOn(current, undefined, signsIn);

      expect(reply.status).toBe(200);
      const on = await theOneEmailTo(account);
      expectArabicNotice(on, AR.enabled, {
        signedOut: true,
        secrets: [secret, ...backupCodes],
        wayBack,
      });
      expect(on.html.includes(`href="${RESET_LINK}"`)).toBe(wayBack === 'reset-password');
      post.mockClear();
      await signIn(account);

      const off = await call('POST', '/auth/mfa/disable', {
        bearer: current.accessToken,
        body: { code: backupCodes[0] },
      });

      expect(off.status).toBe(200);
      expectArabicNotice(await theOneEmailTo(account), AR.disabled, {
        signedOut: true,
        secrets: [secret, ...backupCodes],
        wayBack,
      });
    });

    it('forgot-password gives the path the email promised', async () => {
      const account = await anArabicAccount(signsIn);

      const reply = await call('POST', '/auth/forgot-password', { body: { email: account.email } });

      expect(reply.status).toBe(200);
      const sent = await theOneEmailTo(account);
      if (wayBack === 'reset-password') {
        expect(sent.subject).toBe(EMAIL_MESSAGES.ar.resetPassword.subject);
        expect(sent.text).toContain(`${WEB}/reset-password?token=`);
      } else {
        expect(sent.subject).toBe(
          EMAIL_MESSAGES.ar.oauthSignIn.subject.replace('{provider}', wayBack),
        );
        expect(sent.text).not.toContain('reset-password');
      }
    });
  });

  describe('an access token from before sessions were named (no sid)', () => {
    /** The session's access token as it was issued before `sid`: same claims, no session. */
    const withoutSid = (session: Session): string => {
      const claims = jwtService.decode<Json>(session.accessToken);
      const { sid: _sid, iat: _iat, exp: _exp, ...rest } = claims;
      return jwtService.sign(rest, { secret: jwtSecret, algorithm: 'HS256', expiresIn: 600 });
    };

    it('cannot tell which session is the caller, so turning two-step on ends every session (fails closed); the email still goes out', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const other = await signIn(account);
      const legacy = { ...current, accessToken: withoutSid(current) };
      expect((await call('GET', '/auth/mfa/status', { bearer: legacy.accessToken })).status).toBe(
        200,
      );

      const { secret, backupCodes, reply } = await turnOn(legacy);

      expect(reply.status).toBe(200);
      // The caller was signed out too: the apps say so and send it to sign in again.
      expect(reply.body['otherSessions']).toBe('all-ended');
      expect(await sessionWorks(other)).toEqual({ access: 401, refresh: 401 });
      expect(await sessionWorks(legacy)).toEqual({ access: 401, refresh: 401 });
      expectArabicNotice(await theOneEmailTo(account), AR.enabled, {
        signedOut: true,
        secrets: [secret, ...backupCodes],
      });
    });
  });

  describe('who is mailed, and a mailer that fails', () => {
    it('an account suspended while the change went through gets no email; the answer is still 200', async () => {
      const account = await anArabicAccount();
      const current = await signIn(account);
      const { backupCodes } = await turnOn(current);
      await theOneEmailTo(account);
      post.mockClear();
      const warn = jest.spyOn(Logger.prototype, 'warn');
      const disable = mfaService.disable.bind(mfaService);
      jest.spyOn(mfaService, 'disable').mockImplementation(async userId => {
        const status = await disable(userId);
        await userModel.updateOne(
          { _id: new Types.ObjectId(userId) },
          { $set: { status: UserStatus.SUSPENDED } },
        );
        return status;
      });

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: current.accessToken,
        body: { code: backupCodes[0] },
      });

      expect(reply.status).toBe(200);
      await waitFor(
        () =>
          warn.mock.calls.some(
            ([message]) => message === 'No two-step change email for an inactive account',
          ),
        'the skipped-email log',
      );
      await pause(QUIET_MS);
      expect(emailsTo(account)).toHaveLength(0);
    });

    it.each([
      [
        'throws',
        async (): Promise<boolean> => {
          await Promise.resolve();
          throw new Error('render failed');
        },
      ],
      [
        'reports a failed send',
        async (): Promise<boolean> => {
          const sent = await Promise.resolve(false);
          return sent;
        },
      ],
    ])(
      'a mailer that %s leaves the 200 and the change, and is logged with the correlation id',
      async (_label, outcome) => {
        const account = await anArabicAccount();
        const current = await signIn(account);
        const failing = jest.spyOn(emailService, 'sendMfaChangedEmail').mockImplementation(outcome);
        const logged = jest.spyOn(Logger.prototype, 'error');
        const correlationId = `corr-${randomBytes(6).toString('hex')}`;

        const { reply } = await turnOn(current, correlationId);

        expect(reply.status).toBe(200);
        expect(
          (await call('GET', '/auth/mfa/status', { bearer: current.accessToken })).body[
            'isEnabled'
          ],
        ).toBe(true);
        await waitFor(() => failing.mock.calls.length === 1, 'the send attempt');
        await waitFor(
          () =>
            logged.mock.calls.some(
              ([message, context]) =>
                message === 'Failed to send two-step enabled email' &&
                (context as Json | undefined)?.['correlationId'] === correlationId &&
                (context as Json | undefined)?.['userId'] === account.id,
            ),
          'the failure log',
        );
      },
    );
  });
});
