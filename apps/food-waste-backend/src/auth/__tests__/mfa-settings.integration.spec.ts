/**
 * Two-step verification settings, the per-account code limit and "remember
 * me" through the code step, against a real MongoDB replica set and a real
 * Redis, over HTTP. Only Google's own ID-token check is replaced.
 *
 * Contract: `.claude/work/merchant-signup-followups.md`, "Two-step settings"
 * and "Per-account limit, remember me, referral" (owner, 2026-11-10).
 * - Setup re-authenticates (current password, or a sign-in less than ten
 *   minutes old for an account without one), refuses an account that has
 *   two-step on, and stores only a pending secret that lives ten minutes.
 * - The backup codes are made when the first code is confirmed, shown once.
 * - Disabling and new backup codes need a code, with the sign-in replay mark.
 * - Wrong codes are counted per account across challenges, disable and
 *   regenerate: at ten, every code is refused (429) until the 15-minute
 *   window from the first failure ends; a success clears the count; Redis
 *   down is 503.
 * - The code step keeps the password step's rememberMe.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/mfa-settings
 */

import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { JwtModule } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { LoginTicket, OAuth2Client, type TokenPayload } from 'google-auth-library';
import { Connection, Model, Types } from 'mongoose';
import * as speakeasy from 'speakeasy';

import { assertFetchContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { KillSwitch } from '../../app-config/feature-flags';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService } from '../../common/services/cache.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { COOKIE_NAMES } from '../../common/utils/cookie-security.util';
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
import { UsersController } from '../../users/user.controller';
import { UsersService } from '../../users/user.service';
import { AdminAuthController } from '../admin-auth.controller';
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
import { TokenService } from '../services/token.service';
import { JwtStrategy } from '../strategies/jwt.strategie';
import { USER_PASSWORD_HASH_OPTIONS } from '../utils/password-hash';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `mfa_settings_it_${process.pid}_${Date.now()}`;
const GOOGLE_CLIENT_ID = 'mfa-settings-it.apps.googleusercontent.com';
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const CHALLENGE_PREFIX = 'mfa-challenge:';
const USED_CODE_PREFIX = 'mfa-used-code:';
const FAILURES_PREFIX = 'mfa-failures:';
const SWITCH_KEYS = Object.values(KillSwitch);
const MINUTE_MS = 60 * 1000;
const DAY_S = 24 * 60 * 60;
/** Routes whose 2xx bodies are held to packages/shared/openapi.json. */
const CONTRACT_PATHS = new Set([
  '/auth/mfa/setup',
  '/auth/mfa/verify-setup',
  '/auth/mfa/disable',
  '/auth/mfa/backup-codes/regenerate',
  '/auth/mfa/status',
  '/auth/mfa/verify',
]);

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

type Json = Record<string, unknown>;
interface Reply {
  status: number;
  body: Json;
  cookies: string[];
}

const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

describe('Two-step settings, per-account code limit and remember me (replica set and Redis)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  let redisService: RedisService;
  let tokenService: TokenService;
  let usersService: UsersService;
  let redis: Awaited<ReturnType<RedisService['getClient']>>;
  let verifyIdToken: jest.SpyInstance;

  const issued = new Map<string, TokenPayload>();
  const touchedKeys: string[] = [];
  const createdIds: string[] = [];
  let seq = 0;
  const run = randomBytes(3).toString('hex');
  const freshEmail = (): string => `mfa-settings-${run}-${++seq}@example.com`;

  const call = async (
    method: HttpMethod,
    path: string,
    options: { body?: unknown; bearer?: string } = {},
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.bearer !== undefined ? { authorization: `Bearer ${options.bearer}` } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    if (CONTRACT_PATHS.has(path)) {
      await assertFetchContract(method, path, res);
    }
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Json) : {};
    const body =
      res.status < 300 && typeof parsed['data'] === 'object' && parsed['data'] !== null
        ? (parsed['data'] as Json)
        : parsed;
    return { status: res.status, body, cookies: res.headers.getSetCookie() };
  };

  interface Account {
    id: string;
    email: string;
    sub: string;
    secret: string;
    backupCodes: string[];
  }

  /**
   * An ACTIVE, verified account. `password: false` is a Google-only account
   * (no password). `mfa: true` turns TOTP on with two backup codes.
   */
  const anAccount = async (
    options: { mfa?: boolean; password?: boolean; googleLinked?: boolean } = {},
  ): Promise<Account> => {
    const email = freshEmail();
    const sub = `google-${randomBytes(8).toString('hex')}`;
    const secret = speakeasy.generateSecret({ length: 20 }).base32;
    const backupCodes = ['BACKUP01', 'BACKUP02'];
    const hasPassword = options.password !== false;
    const linked = options.googleLinked === true || !hasPassword;
    const user = await userModel.create({
      email,
      ...(hasPassword ? { password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS) } : {}),
      firstName: 'Amel',
      lastName: 'Ben Salah',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      authProvider: hasPassword ? 'local' : 'google',
      ...(linked ? { googleId: sub } : {}),
      ...(options.mfa === true
        ? {
            mfaSettings: {
              isEnabled: true,
              totpSecret: secret,
              backupCodes: backupCodes.map(sha256),
            },
          }
        : {}),
    });
    const id = user._id.toString();
    createdIds.push(id);
    return { id, email, sub, secret, backupCodes };
  };

  /** An access token of a session opened now, as a sign-in would issue it. */
  const sessionFor = async (account: Account): Promise<string> => {
    const pair = await tokenService.generateTokenPair(account.id, account.email, UserRole.CONSUMER);
    return pair.accessToken;
  };

  const totp = (secret: string, offsetSeconds = 0): string =>
    speakeasy.totp({
      secret,
      encoding: 'base32',
      time: Math.floor(Date.now() / 1000) + offsetSeconds,
    });
  /** Ten minutes ahead: outside the window of two 30-second steps. */
  const wrongCodeFor = (secret: string): string => {
    const right = new Set([-60, -30, 0, 30, 60].map(o => totp(secret, o)));
    let code = totp(secret, 600);
    while (right.has(code)) {
      code = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    }
    return code;
  };

  const mfaOf = async (id: string): Promise<Json> => {
    const doc = await userModel.collection.findOne({ _id: new Types.ObjectId(id) });
    return ((doc as Json | null)?.['mfaSettings'] as Json | undefined) ?? {};
  };
  const sessionsOf = async (userId: string): Promise<number> => {
    const count = await refreshTokenModel.countDocuments({ userId });
    return count;
  };
  const failuresKey = (id: string): string => `${FAILURES_PREFIX}${id}`;
  /** The stored backup-code hashes, sorted: a code put back goes to the end. */
  const backupCodesOf = async (id: string): Promise<string[]> => {
    const codes = ((await mfaOf(id))['backupCodes'] as string[] | undefined) ?? [];
    return [...codes].sort();
  };
  const hashesOf = (codes: string[]): string[] => codes.map(sha256).sort();
  /**
   * Every refresh token of the account as if its sign-in was `minutes` ago:
   * issued then, and its sign-in time (authTime) then. Written past the
   * schema, as stored data is.
   */
  const signedInMinutesAgo = async (userId: string, minutes: number): Promise<void> => {
    const at = new Date(Date.now() - minutes * MINUTE_MS);
    await refreshTokenModel.collection.updateMany(
      { userId },
      { $set: { issuedAt: at, authTime: at } },
    );
  };

  const passwordLogin = async (email: string, extra: Json = {}): Promise<Reply> => {
    const reply = await call('POST', '/auth/login', {
      body: { email, password: PASSWORD, ...extra },
    });
    return reply;
  };
  const challengeOf = (reply: Reply): string => {
    expect(reply.status).toBe(200);
    expect(reply.body['requiresMFA']).toBe(true);
    const mfaToken = String(reply.body['mfaToken']);
    touchedKeys.push(`${CHALLENGE_PREFIX}${sha256(mfaToken)}`);
    return mfaToken;
  };
  const verify = async (mfaToken: string, code: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/mfa/verify', { body: { mfaToken, code } });
    return reply;
  };
  const googleSignIn = async (account: Account): Promise<Reply> => {
    const token = `google-id-token-${randomBytes(6).toString('hex')}`;
    issued.set(token, {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: account.sub,
      email: account.email,
      email_verified: true,
      given_name: 'Amel',
      family_name: 'Ben Salah',
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    const reply = await call('POST', '/auth/google', { body: { idToken: token } });
    return reply;
  };
  const accessTokenOf = (reply: Reply): string =>
    String((reply.body['tokens'] as Json | undefined)?.['accessToken']);

  const expectRefused = (reply: Reply, status: number, code: string): void => {
    expect({ status: reply.status, code: reply.body['code'] }).toEqual({ status, code });
  };

  beforeAll(async () => {
    for (const key of SWITCH_KEYS) {
      delete process.env[key];
    }
    const config = {
      NODE_ENV: 'test',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      JWT_EXPIRES_IN: '20m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
      GOOGLE_CLIENT_ID,
      REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
      REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
      REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
    };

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
      // Users and admin-auth: their responses must carry no two-step secret.
      controllers: [AuthController, UsersController, AdminAuthController],
      providers: [
        AuthService,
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
        // Real: the settings, the code checks and the limit are under test.
        MfaService,
        MfaChallengeService,
        {
          provide: CacheService,
          useValue: sideChannel({
            getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
              const value = await factory();
              return value;
            },
          }),
        },
        { provide: EmailService, useValue: sideChannel() },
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
    app.use(cookieParser(randomBytes(32).toString('hex')));
    app.useGlobalPipes(createAppValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    refreshTokenModel = moduleRef.get<Model<RefreshTokenDocument>>(
      getModelToken(RefreshToken.name),
    );
    tokenService = moduleRef.get(TokenService);
    usersService = moduleRef.get(UsersService);
    redisService = moduleRef.get(RedisService);
    expect(redisService.isConnected()).toBe(true);
    redis = await redisService.getClient();
  });

  beforeEach(() => {
    verifyIdToken = jest
      .spyOn(OAuth2Client.prototype, 'verifyIdToken')
      .mockImplementation(async (options: { idToken: string }) => {
        await Promise.resolve();
        const payload = issued.get(options.idToken);
        if (payload === undefined) {
          throw new Error('Wrong number of segments in token');
        }
        return new LoginTicket(undefined, payload) as never;
      });
  });

  afterEach(() => {
    verifyIdToken.mockRestore();
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (redis?.isOpen) {
      const keys = [...touchedKeys, ...createdIds.map(failuresKey)];
      for (const id of createdIds) {
        for await (const batch of redis.scanIterator({
          MATCH: `${USED_CODE_PREFIX}${id}:*`,
          COUNT: 500,
        })) {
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

  // ─── POST /auth/mfa/setup ──────────────────────────────────────────────────

  describe('POST /auth/mfa/setup', () => {
    it('a password account with its password: QR, otpauth URL and key; only a pending secret is stored', async () => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      const before = Date.now();

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });

      expect(reply.status).toBe(200);
      expect(Object.keys(reply.body).sort()).toEqual(['manualEntryKey', 'otpauthUrl', 'qrCode']);
      expect(String(reply.body['qrCode'])).toMatch(/^data:image\/png;base64,/);
      const key = String(reply.body['manualEntryKey']);
      expect(key).toMatch(/^[A-Z2-7]{32}$/);
      const url = new URL(String(reply.body['otpauthUrl']));
      expect(url.protocol).toBe('otpauth:');
      expect(url.searchParams.get('issuer')).toBe('Too Fresh To Waste');
      expect(url.searchParams.get('secret')).toBe(key);
      expect(decodeURIComponent(url.pathname)).toBe(`/Too Fresh To Waste:${account.email}`);

      const mfa = await mfaOf(account.id);
      expect(mfa['pendingTotpSecret']).toBe(key);
      expect((mfa['pendingTotpCreatedAt'] as Date).getTime()).toBeGreaterThanOrEqual(before - 1000);
      expect(mfa['isEnabled']).not.toBe(true);
      expect(mfa['totpSecret']).toBeUndefined();
      expect(mfa['backupCodes'] ?? []).toEqual([]);
    });

    it.each([
      ['no password', {}],
      ['a wrong password', { currentPassword: 'Wrong@Password1' }],
    ])(
      'a password account with %s: 400 CURRENT_PASSWORD_INCORRECT, nothing stored',
      async (_l, body) => {
        const account = await anAccount();

        const reply = await call('POST', '/auth/mfa/setup', {
          bearer: await sessionFor(account),
          body,
        });

        expectRefused(reply, 400, 'CURRENT_PASSWORD_INCORRECT');
        expect(await mfaOf(account.id)).toEqual({});
      },
    );

    it('an account with two-step on: 409 MFA_ALREADY_ENABLED, its secret and backup codes kept', async () => {
      const account = await anAccount({ mfa: true });
      const before = await mfaOf(account.id);

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: await sessionFor(account),
        body: { currentPassword: PASSWORD },
      });

      expectRefused(reply, 409, 'MFA_ALREADY_ENABLED');
      expect(await mfaOf(account.id)).toEqual(before);
    });

    it('a Google-only account signed in just now: no password asked, the setup starts', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      expect(signIn.status).toBe(200);

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(signIn),
        body: {},
      });

      expect(reply.status).toBe(200);
      expect((await mfaOf(account.id))['pendingTotpSecret']).toBe(reply.body['manualEntryKey']);
    });

    it('a Google-only account whose sign-in is 9 minutes old: the setup starts', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      await signedInMinutesAgo(account.id, 9);

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(signIn),
        body: {},
      });

      expect(reply.status).toBe(200);
    });

    it('a Google-only account whose sign-in is 11 minutes old: 403 RECENT_SIGN_IN_REQUIRED, even after a refresh', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      const [first] = await refreshTokenModel.find({ userId: account.id }).lean();
      if (first === undefined) {
        throw new Error('the sign-in stored no refresh token');
      }
      // The session started 11 minutes ago, and was refreshed a moment ago:
      // the new token carries the sign-in time of the one it replaced.
      const signedInAt = new Date(Date.now() - 11 * MINUTE_MS);
      await refreshTokenModel.collection.updateOne(
        { _id: first._id },
        { $set: { issuedAt: signedInAt, authTime: signedInAt, isRevoked: true } },
      );
      await refreshTokenModel.create({
        ...first,
        _id: undefined,
        jti: `${first.jti}-rotated`,
        tokenHash: `${first.tokenHash}-rotated`,
        issuedAt: new Date(),
        authTime: signedInAt,
      });

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(signIn),
        body: {},
      });

      expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
      expect(await mfaOf(account.id)).toEqual({});
    });

    it('a Google-only account whose access token names no session: 403 RECENT_SIGN_IN_REQUIRED', async () => {
      const account = await anAccount({ password: false });
      const session = await tokenService.generateTokenPair(
        account.id,
        account.email,
        UserRole.CONSUMER,
      );
      // Its session is gone (another user's or never stored): nothing proves a recent sign-in.
      await refreshTokenModel.deleteMany({ userId: account.id });

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: session.accessToken,
        body: {},
      });

      expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
    });

    it('a Google-only account sending a password is still held to the recent sign-in', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      await signedInMinutesAgo(account.id, 11);

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(signIn),
        body: { currentPassword: PASSWORD },
      });

      expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
    });

    it('a second setup replaces the pending secret (the first QR stops working)', async () => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      const first = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });
      const second = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });

      expect(second.body['manualEntryKey']).not.toBe(first.body['manualEntryKey']);
      const stale = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(String(first.body['manualEntryKey'])) },
      });
      expectRefused(stale, 400, 'VERIFICATION_CODE_INVALID');
    });

    it('without a session: 401', async () => {
      const reply = await call('POST', '/auth/mfa/setup', { body: {} });

      expect(reply.status).toBe(401);
    });

    it('an unknown field is refused by the DTO', async () => {
      const account = await anAccount();

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: await sessionFor(account),
        body: { currentPassword: PASSWORD, backupCodes: ['X'] },
      });

      expectRefused(reply, 400, 'VALIDATION_FAILED');
    });
  });

  // ─── POST /auth/mfa/verify-setup ───────────────────────────────────────────

  describe('POST /auth/mfa/verify-setup', () => {
    const started = async (): Promise<{ account: Account; bearer: string; key: string }> => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      const setup = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });
      expect(setup.status).toBe(200);
      return { account, bearer, key: String(setup.body['manualEntryKey']) };
    };

    it('the right code turns two-step on and returns ten backup codes once; sign-in then needs a code', async () => {
      const { account, bearer, key } = await started();

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expect(reply.status).toBe(200);
      const backupCodes = reply.body['backupCodes'] as string[];
      expect(backupCodes).toHaveLength(10);
      expect(new Set(backupCodes).size).toBe(10);
      for (const code of backupCodes) {
        expect(code).toMatch(/^[A-Z0-9]{8}$/);
      }
      const mfa = await mfaOf(account.id);
      expect(mfa['isEnabled']).toBe(true);
      expect(mfa['totpSecret']).toBe(key);
      expect(mfa).not.toHaveProperty('pendingTotpSecret');
      expect(mfa).not.toHaveProperty('pendingTotpCreatedAt');
      expect(mfa['backupCodes']).toEqual(backupCodes.map(sha256));

      // The secret it stored is the one sign-in checks, and so are the codes.
      // A code from the app records when two-step was last used.
      const longAgo = new Date(Date.now() - 60 * MINUTE_MS);
      await userModel.updateOne(
        { _id: account.id },
        { $set: { 'mfaSettings.lastAuthAt': longAgo } },
      );
      const viaTotp = challengeOf(await passwordLogin(account.email));
      expect((await verify(viaTotp, totp(key, 30))).status).toBe(200);
      expect(((await mfaOf(account.id))['lastAuthAt'] as Date).getTime()).toBeGreaterThan(
        longAgo.getTime(),
      );
      const viaBackup = challengeOf(await passwordLogin(account.email));
      expect((await verify(viaBackup, String(backupCodes[0]))).status).toBe(200);

      // Shown once: status reports a count, never the codes.
      const status = await call('GET', '/auth/mfa/status', { bearer });
      expect(status.body).toEqual({ isEnabled: true, backupCodesRemaining: 9 });
    });

    it('a wrong code: 400 VERIFICATION_CODE_INVALID, still off, the pending secret kept', async () => {
      const { account, bearer, key } = await started();

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: wrongCodeFor(key) },
      });

      expectRefused(reply, 400, 'VERIFICATION_CODE_INVALID');
      const mfa = await mfaOf(account.id);
      expect(mfa['isEnabled']).not.toBe(true);
      expect(mfa['pendingTotpSecret']).toBe(key);
    });

    it('a pending secret nine minutes old is still confirmed', async () => {
      const { account, bearer, key } = await started();
      await userModel.updateOne(
        { _id: account.id },
        { $set: { 'mfaSettings.pendingTotpCreatedAt': new Date(Date.now() - 9 * MINUTE_MS) } },
      );

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expect(reply.status).toBe(200);
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
    });

    it('a pending secret older than ten minutes: 400 MFA_SETUP_NOT_FOUND, still off', async () => {
      const { account, bearer, key } = await started();
      await userModel.updateOne(
        { _id: account.id },
        {
          $set: {
            'mfaSettings.pendingTotpCreatedAt': new Date(Date.now() - 10 * MINUTE_MS - 1000),
          },
        },
      );

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expectRefused(reply, 400, 'MFA_SETUP_NOT_FOUND');
      expect((await mfaOf(account.id))['isEnabled']).not.toBe(true);
    });

    it('a pending secret with no creation time (stored before the change): 400 MFA_SETUP_NOT_FOUND', async () => {
      const { account, bearer, key } = await started();
      await userModel.updateOne(
        { _id: account.id },
        { $unset: { 'mfaSettings.pendingTotpCreatedAt': '' } },
      );

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expectRefused(reply, 400, 'MFA_SETUP_NOT_FOUND');
    });

    it('no setup started: 400 MFA_SETUP_NOT_FOUND', async () => {
      const account = await anAccount();

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer: await sessionFor(account),
        body: { code: '123456' },
      });

      expectRefused(reply, 400, 'MFA_SETUP_NOT_FOUND');
    });

    it('already on: 409 MFA_ALREADY_ENABLED', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer: await sessionFor(account),
        body: { code: totp(account.secret) },
      });

      expectRefused(reply, 409, 'MFA_ALREADY_ENABLED');
    });

    it.each([
      ['a backup-code shape', { code: 'ABCDEFGH' }],
      ['five digits', { code: '12345' }],
      ['the old body ({ token })', { token: '123456' }],
    ])('%s: 400 VALIDATION_FAILED', async (_l, body) => {
      const { bearer } = await started();

      const reply = await call('POST', '/auth/mfa/verify-setup', { bearer, body });

      expectRefused(reply, 400, 'VALIDATION_FAILED');
    });
  });

  // ─── POST /auth/mfa/disable and /auth/mfa/backup-codes/regenerate ──────────

  describe('POST /auth/mfa/disable', () => {
    it('the right code turns two-step off and clears its secret and codes', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: await sessionFor(account),
        body: { code: totp(account.secret) },
      });

      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ isEnabled: false, backupCodesRemaining: 0 });
      const mfa = await mfaOf(account.id);
      expect(mfa['isEnabled']).toBe(false);
      expect(mfa['totpSecret'] ?? null).toBeNull();
      expect(mfa['backupCodes']).toEqual([]);
      // Sign-in no longer asks for a code.
      expect((await passwordLogin(account.email)).body['requiresMFA']).toBeUndefined();
    });

    it('a backup code also turns it off', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: await sessionFor(account),
        body: { code: 'BACKUP02' },
      });

      expect(reply.status).toBe(200);
    });

    it.each([
      ['no code', {}, 'VALIDATION_FAILED'],
      ['the old body ({ token })', { token: '123456' }, 'VALIDATION_FAILED'],
    ])('%s: 400, still on', async (_l, body, code) => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: await sessionFor(account),
        body,
      });

      expectRefused(reply, 400, code);
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
    });

    it('a wrong code: 400 VERIFICATION_CODE_INVALID, still on, one failure counted', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: await sessionFor(account),
        body: { code: wrongCodeFor(account.secret) },
      });

      expectRefused(reply, 400, 'VERIFICATION_CODE_INVALID');
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
      expect(await redis.get(failuresKey(account.id))).toBe('1');
    });

    it('the code that opened the session is refused (replay), still on', async () => {
      const account = await anAccount({ mfa: true });
      const code = totp(account.secret);
      const session = await verify(challengeOf(await passwordLogin(account.email)), code);
      expect(session.status).toBe(200);

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: accessTokenOf(session),
        body: { code },
      });

      expectRefused(reply, 400, 'VERIFICATION_CODE_INVALID');
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
      // A replay counts toward the limit (owner decision, NIST 800-63B): the
      // success cleared the count, the replay is the one failure in it.
      expect(await redis.get(failuresKey(account.id))).toBe('1');
    });

    it('when two-step is off: 400 MFA_NOT_ENABLED, nothing counted', async () => {
      const account = await anAccount();

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer: await sessionFor(account),
        body: { code: '123456' },
      });

      expectRefused(reply, 400, 'MFA_NOT_ENABLED');
      expect(await redis.exists(failuresKey(account.id))).toBe(0);
    });
  });

  describe('POST /auth/mfa/backup-codes/regenerate', () => {
    it('with the right code: ten new codes; the old ones stop working, the new ones work', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);

      const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer,
        body: { code: totp(account.secret) },
      });

      expect(reply.status).toBe(200);
      const fresh = reply.body['backupCodes'] as string[];
      expect(fresh).toHaveLength(10);
      expect((await mfaOf(account.id))['backupCodes']).toEqual(fresh.map(sha256));
      const old = await verify(challengeOf(await passwordLogin(account.email)), 'BACKUP01');
      expectRefused(old, 400, 'VERIFICATION_CODE_INVALID');
      const renewed = await verify(
        challengeOf(await passwordLogin(account.email)),
        String(fresh[0]),
      );
      expect(renewed.status).toBe(200);
    });

    it('a backup code is accepted and spent by it', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer: await sessionFor(account),
        body: { code: 'BACKUP01' },
      });

      expect(reply.status).toBe(200);
      expect((await mfaOf(account.id))['backupCodes']).toHaveLength(10);
    });

    it.each([
      ['no code', {}, 'VALIDATION_FAILED'],
      ['a wrong code', null, 'VERIFICATION_CODE_INVALID'],
    ])('%s: 400, the codes as they were', async (_l, body, code) => {
      const account = await anAccount({ mfa: true });
      const before = await mfaOf(account.id);

      const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer: await sessionFor(account),
        body: body ?? { code: wrongCodeFor(account.secret) },
      });

      expectRefused(reply, 400, code);
      expect(await mfaOf(account.id)).toEqual(before);
    });

    it('a code used a moment ago for regenerate is refused for disable (replay mark)', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      const code = totp(account.secret);
      expect(
        (await call('POST', '/auth/mfa/backup-codes/regenerate', { bearer, body: { code } }))
          .status,
      ).toBe(200);

      const replay = await call('POST', '/auth/mfa/disable', { bearer, body: { code } });

      expectRefused(replay, 400, 'VERIFICATION_CODE_INVALID');
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
    });

    it('when two-step is off: 400 MFA_NOT_ENABLED', async () => {
      const account = await anAccount();

      const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer: await sessionFor(account),
        body: { code: '123456' },
      });

      expectRefused(reply, 400, 'MFA_NOT_ENABLED');
    });
  });

  // ─── GET /auth/mfa/status ──────────────────────────────────────────────────

  describe('GET /auth/mfa/status', () => {
    it('off: { isEnabled: false, backupCodesRemaining: 0 }', async () => {
      const account = await anAccount();

      const reply = await call('GET', '/auth/mfa/status', { bearer: await sessionFor(account) });

      expect(reply.status).toBe(200);
      expect(reply.body).toEqual({ isEnabled: false, backupCodesRemaining: 0 });
    });

    it('on with two codes, then one used at sign-in: 2 then 1', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);

      expect((await call('GET', '/auth/mfa/status', { bearer })).body).toEqual({
        isEnabled: true,
        backupCodesRemaining: 2,
      });
      await verify(challengeOf(await passwordLogin(account.email)), 'BACKUP01');
      expect((await call('GET', '/auth/mfa/status', { bearer })).body).toEqual({
        isEnabled: true,
        backupCodesRemaining: 1,
      });
    });

    it('a pending setup does not count as on', async () => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      await call('POST', '/auth/mfa/setup', { bearer, body: { currentPassword: PASSWORD } });

      expect((await call('GET', '/auth/mfa/status', { bearer })).body).toEqual({
        isEnabled: false,
        backupCodesRemaining: 0,
      });
    });

    it.each([
      ['GET', '/auth/mfa/status'],
      ['POST', '/auth/mfa/verify-setup'],
      ['POST', '/auth/mfa/disable'],
      ['POST', '/auth/mfa/backup-codes/regenerate'],
    ] as Array<[HttpMethod, string]>)('%s %s without a session: 401', async (method, path) => {
      const reply = await call(method, path, method === 'GET' ? {} : { body: { code: '123456' } });

      expect(reply.status).toBe(401);
    });
  });

  // ─── The per-account limit ─────────────────────────────────────────────────

  describe('per-account limit on wrong codes', () => {
    /** Ten wrong codes over two sign-in challenges (each takes five). */
    const tenFailuresOverTwoChallenges = async (account: Account): Promise<void> => {
      for (let c = 0; c < 2; c++) {
        const mfaToken = challengeOf(await passwordLogin(account.email));
        for (let i = 0; i < 5; i++) {
          const reply = await verify(mfaToken, wrongCodeFor(account.secret));
          expectRefused(reply, 400, 'VERIFICATION_CODE_INVALID');
        }
      }
    };

    it('ten wrong codes across two challenges: the 11th attempt, with the RIGHT code, is 429 and opens nothing', async () => {
      const account = await anAccount({ mfa: true });
      await tenFailuresOverTwoChallenges(account);
      expect(await redis.get(failuresKey(account.id))).toBe('10');
      const ttl = await redis.ttl(failuresKey(account.id));
      expect(ttl).toBeGreaterThan(800);
      expect(ttl).toBeLessThanOrEqual(900);

      const mfaToken = challengeOf(await passwordLogin(account.email));
      const right = await verify(mfaToken, totp(account.secret));

      expectRefused(right, 429, 'MFA_TEMPORARILY_LOCKED');
      expect(await sessionsOf(account.id)).toBe(0);
      // Checked before the code: a backup code tried while locked is not spent.
      expectRefused(await verify(mfaToken, 'BACKUP01'), 429, 'MFA_TEMPORARILY_LOCKED');
      expect((await mfaOf(account.id))['backupCodes']).toEqual(account.backupCodes.map(sha256));
    });

    it('the lock covers disable and regenerate too', async () => {
      const account = await anAccount({ mfa: true });
      await tenFailuresOverTwoChallenges(account);
      const bearer = await sessionFor(account);

      const disable = await call('POST', '/auth/mfa/disable', {
        bearer,
        body: { code: totp(account.secret) },
      });
      const regenerate = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer,
        body: { code: totp(account.secret) },
      });

      expectRefused(disable, 429, 'MFA_TEMPORARILY_LOCKED');
      expectRefused(regenerate, 429, 'MFA_TEMPORARILY_LOCKED');
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
    });

    it('failures on disable and regenerate count towards the same limit as sign-in', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      for (let i = 0; i < 5; i++) {
        await call('POST', '/auth/mfa/disable', {
          bearer,
          body: { code: wrongCodeFor(account.secret) },
        });
        await call('POST', '/auth/mfa/backup-codes/regenerate', {
          bearer,
          body: { code: wrongCodeFor(account.secret) },
        });
      }

      const mfaToken = challengeOf(await passwordLogin(account.email));
      expectRefused(await verify(mfaToken, totp(account.secret)), 429, 'MFA_TEMPORARILY_LOCKED');
    });

    it('nine failures still let the right code in, and the success clears the count', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      for (let i = 0; i < 9; i++) {
        await call('POST', '/auth/mfa/disable', {
          bearer,
          body: { code: wrongCodeFor(account.secret) },
        });
      }
      expect(await redis.get(failuresKey(account.id))).toBe('9');

      const mfaToken = challengeOf(await passwordLogin(account.email));
      expect((await verify(mfaToken, totp(account.secret))).status).toBe(200);

      expect(await redis.exists(failuresKey(account.id))).toBe(0);
      const next = challengeOf(await passwordLogin(account.email));
      expectRefused(
        await verify(next, wrongCodeFor(account.secret)),
        400,
        'VERIFICATION_CODE_INVALID',
      );
      expect(await redis.get(failuresKey(account.id))).toBe('1');
    });

    it('when the window ends the right code works again', async () => {
      const account = await anAccount({ mfa: true });
      await tenFailuresOverTwoChallenges(account);
      // The window is the key's life: let it end now.
      await redis.pExpire(failuresKey(account.id), 1);
      await new Promise(resolve => setTimeout(resolve, 20));

      const mfaToken = challengeOf(await passwordLogin(account.email));
      expect((await verify(mfaToken, totp(account.secret))).status).toBe(200);
    });

    it('the window runs from the first failure: later failures do not extend it', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = challengeOf(await passwordLogin(account.email));
      await verify(mfaToken, wrongCodeFor(account.secret));
      await redis.expire(failuresKey(account.id), 100);

      await verify(mfaToken, wrongCodeFor(account.secret));

      expect(await redis.get(failuresKey(account.id))).toBe('2');
      expect(await redis.ttl(failuresKey(account.id))).toBeLessThanOrEqual(100);
    });

    it('the count is per account: another account is not locked', async () => {
      const locked = await anAccount({ mfa: true });
      const other = await anAccount({ mfa: true });
      await tenFailuresOverTwoChallenges(locked);

      const mfaToken = challengeOf(await passwordLogin(other.email));
      expect((await verify(mfaToken, totp(other.secret))).status).toBe(200);
    });

    it('concurrent wrong codes never get past ten failures', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);

      const replies = await Promise.all(
        Array.from({ length: 15 }, async () => {
          const reply = await call('POST', '/auth/mfa/disable', {
            bearer,
            body: { code: wrongCodeFor(account.secret) },
          });
          return reply;
        }),
      );

      expect(replies.filter(r => r.status === 400)).toHaveLength(10);
      expect(replies.filter(r => r.status === 429)).toHaveLength(5);
    });

    it('Redis down: 503 on sign-in, disable and regenerate, nothing changed', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      const mfaToken = challengeOf(await passwordLogin(account.email));
      jest.spyOn(redisService, 'getClient').mockRejectedValue(new Error('Redis is down'));

      const replies = [
        await verify(mfaToken, totp(account.secret)),
        await call('POST', '/auth/mfa/disable', { bearer, body: { code: totp(account.secret) } }),
        await call('POST', '/auth/mfa/backup-codes/regenerate', {
          bearer,
          body: { code: 'BACKUP01' },
        }),
      ];

      for (const reply of replies) {
        expectRefused(reply, 503, 'SERVICE_UNAVAILABLE');
      }
      expect(await sessionsOf(account.id)).toBe(1); // only the session sessionFor made
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
      expect((await mfaOf(account.id))['backupCodes']).toEqual(account.backupCodes.map(sha256));
    });
  });

  // ─── rememberMe through the code step ──────────────────────────────────────

  describe('rememberMe through the code step', () => {
    const refreshCookieMaxAge = (reply: Reply): number => {
      const cookie = reply.cookies.find(c => c.startsWith(`${COOKIE_NAMES.REFRESH_TOKEN}=`)) ?? '';
      const match = /Max-Age=(\d+)/i.exec(cookie);
      return Number(match?.[1]);
    };

    it.each([
      [true, 365],
      [false, 30],
      [undefined, 30],
    ])(
      'rememberMe %s at the password step: refresh cookie and token for %i days',
      async (rememberMe, days) => {
        const account = await anAccount({ mfa: true });
        const login = await passwordLogin(account.email, {
          ...(rememberMe !== undefined ? { rememberMe } : {}),
        });
        const mfaToken = challengeOf(login);
        expect(await redis.hGet(`${CHALLENGE_PREFIX}${sha256(mfaToken)}`, 'rememberMe')).toBe(
          rememberMe === true ? '1' : '0',
        );

        const reply = await verify(mfaToken, totp(account.secret));

        expect(reply.status).toBe(200);
        expect(refreshCookieMaxAge(reply)).toBe(days * DAY_S);
        const [token] = await refreshTokenModel.find({ userId: account.id }).lean();
        expect(token?.rememberMe).toBe(rememberMe === true);
        const lifetimeS = ((token?.expiresAt.getTime() ?? 0) - Date.now()) / 1000;
        expect(lifetimeS).toBeGreaterThan(days * DAY_S - 60);
        expect(lifetimeS).toBeLessThanOrEqual(days * DAY_S);
      },
    );

    it('a Google challenge keeps the 30-day session', async () => {
      const account = await anAccount({ mfa: true, googleLinked: true });
      const mfaToken = challengeOf(await googleSignIn(account));

      const reply = await verify(mfaToken, totp(account.secret));

      expect(reply.status).toBe(200);
      expect(refreshCookieMaxAge(reply)).toBe(30 * DAY_S);
    });
  });
  // ─── Review fix wave (2026-11-10) ──────────────────────────────────────────

  /** A Redis client whose `method` fails; every other command reaches the real server. */
  const breakRedis = (method: string): jest.SpyInstance =>
    jest.spyOn(redisService, 'getClient').mockResolvedValue(
      new Proxy(redis, {
        get: (target, prop) => {
          if (prop === method) {
            return async () => {
              await Promise.resolve();
              throw new Error(`${method} failed`);
            };
          }
          const value: unknown = Reflect.get(target, prop, target);
          return typeof value === 'function' ? (value as () => unknown).bind(target) : value;
        },
      }),
    );

  /**
   * Holds every call to `method` until `count` calls are waiting (or two
   * seconds pass), then lets them run: two requests both past their reads
   * before either writes.
   */
  const holdUntil = (target: object, method: string, count: number): void => {
    const methods = target as Record<string, (...args: unknown[]) => Promise<unknown>>;
    const original = methods[method]?.bind(target);
    let waiting = 0;
    let release: () => void = () => undefined;
    const all = new Promise<void>(resolve => {
      release = resolve;
    });
    jest.spyOn(methods, method).mockImplementation(async (...args: unknown[]) => {
      waiting += 1;
      if (waiting >= count) {
        release();
      }
      await Promise.race([all, new Promise(resolve => setTimeout(resolve, 2000))]);
      const result = await original?.(...args);
      return result;
    });
  };

  const usedCodeKey = (id: string, code: string): string =>
    `${USED_CODE_PREFIX}${id}:${sha256(code)}`;

  /**
   * Two-step turned on by the flow before this change: `isEnabled` with the
   * secret only in the active TOTP method, and the backup codes hashed at the
   * top level. No `totpSecret`.
   */
  const aLegacyAccount = async (): Promise<Account> => {
    const account = await anAccount();
    await userModel.collection.updateOne(
      { _id: new Types.ObjectId(account.id) },
      {
        $set: {
          mfaSettings: {
            isEnabled: true,
            methods: [
              {
                type: 'totp',
                isActive: true,
                verified: true,
                secret: account.secret,
                createdAt: new Date(),
              },
            ],
            backupCodes: account.backupCodes.map(sha256),
            requireForSensitiveActions: true,
            trustDeviceDays: 30,
          },
        },
      },
    );
    return account;
  };

  describe('an account turned on before the change (secret only in methods[])', () => {
    it('signs in with an app code, reports on, refuses a setup, renews its codes, then turns off', async () => {
      const account = await aLegacyAccount();

      const session = await verify(
        challengeOf(await passwordLogin(account.email)),
        totp(account.secret),
      );
      expect(session.status).toBe(200);
      const bearer = accessTokenOf(session);

      expect((await call('GET', '/auth/mfa/status', { bearer })).body).toEqual({
        isEnabled: true,
        backupCodesRemaining: 2,
      });
      expectRefused(
        await call('POST', '/auth/mfa/setup', { bearer, body: { currentPassword: PASSWORD } }),
        409,
        'MFA_ALREADY_ENABLED',
      );
      const renewed = await call('POST', '/auth/mfa/backup-codes/regenerate', {
        bearer,
        body: { code: totp(account.secret, 30) },
      });
      expect(renewed.status).toBe(200);
      expect(renewed.body['backupCodes']).toHaveLength(10);

      const off = await call('POST', '/auth/mfa/disable', {
        bearer,
        body: { code: totp(account.secret, -30) },
      });

      expect(off.status).toBe(200);
      const mfa = await mfaOf(account.id);
      expect(mfa['isEnabled']).toBe(false);
      expect(mfa['methods']).toEqual([]);
      expect((await passwordLogin(account.email)).body['requiresMFA']).toBeUndefined();
    });

    it('a backup code signs in, a wrong app code is refused and counted', async () => {
      const account = await aLegacyAccount();

      const wrong = await verify(
        challengeOf(await passwordLogin(account.email)),
        wrongCodeFor(account.secret),
      );
      expectRefused(wrong, 400, 'VERIFICATION_CODE_INVALID');
      expect(await redis.get(failuresKey(account.id))).toBe('1');

      const backup = await verify(challengeOf(await passwordLogin(account.email)), 'BACKUP01');

      expect(backup.status).toBe(200);
      expect((await mfaOf(account.id))['backupCodes']).toEqual(['BACKUP02'].map(sha256));
    });

    it('only the active TOTP method counts: an inactive one listed first is not its secret', async () => {
      const account = await aLegacyAccount();
      const abandoned = speakeasy.generateSecret({ length: 20 }).base32;
      await userModel.collection.updateOne(
        { _id: new Types.ObjectId(account.id) },
        {
          $set: {
            'mfaSettings.methods': [
              { type: 'totp', isActive: false, secret: abandoned, createdAt: new Date() },
              { type: 'totp', isActive: true, secret: account.secret, createdAt: new Date() },
            ],
          },
        },
      );

      const fromAbandoned = await verify(
        challengeOf(await passwordLogin(account.email)),
        totp(abandoned),
      );
      expectRefused(fromAbandoned, 400, 'VERIFICATION_CODE_INVALID');

      const fromActive = await verify(
        challengeOf(await passwordLogin(account.email)),
        totp(account.secret, 30),
      );
      expect(fromActive.status).toBe(200);
    });
  });

  describe('POST /auth/mfa/verify-setup goes through the per-account limit and the used-code mark', () => {
    const started = async (): Promise<{ account: Account; bearer: string; key: string }> => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      const setup = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });
      expect(setup.status).toBe(200);
      return { account, bearer, key: String(setup.body['manualEntryKey']) };
    };

    it('a wrong code is counted', async () => {
      const { account, bearer, key } = await started();

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: wrongCodeFor(key) },
      });

      expectRefused(reply, 400, 'VERIFICATION_CODE_INVALID');
      expect(await redis.get(failuresKey(account.id))).toBe('1');
    });

    it('ten failures in the window: even the right code is 429, and two-step stays off', async () => {
      const { account, bearer, key } = await started();
      await redis.set(failuresKey(account.id), '10', { EX: 900 });

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expectRefused(reply, 429, 'MFA_TEMPORARILY_LOCKED');
      expect((await mfaOf(account.id))['isEnabled']).not.toBe(true);
    });

    it('the code that turned it on cannot turn it off (it is marked used)', async () => {
      const { account, bearer, key } = await started();
      const code = totp(key);
      const confirmed = await call('POST', '/auth/mfa/verify-setup', { bearer, body: { code } });
      expect(confirmed.status).toBe(200);
      expect(await redis.exists(usedCodeKey(account.id, code))).toBe(1);

      const replay = await call('POST', '/auth/mfa/disable', { bearer, body: { code } });

      expectRefused(replay, 400, 'VERIFICATION_CODE_INVALID');
      expect((await mfaOf(account.id))['isEnabled']).toBe(true);
    });
  });

  describe('a right code is never a failure; a backup code is spent only when the action goes through', () => {
    it('the used-code mark cannot be stored: 503, the backup code kept, nothing counted, and it works next', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      const broken = breakRedis('set');

      const reply = await call('POST', '/auth/mfa/disable', { bearer, body: { code: 'BACKUP01' } });

      expectRefused(reply, 503, 'SERVICE_UNAVAILABLE');
      expect(await backupCodesOf(account.id)).toEqual(hashesOf(account.backupCodes));
      expect(await redis.exists(failuresKey(account.id))).toBe(0);
      broken.mockRestore();
      const retried = await call('POST', '/auth/mfa/disable', {
        bearer,
        body: { code: 'BACKUP01' },
      });
      expect(retried.status).toBe(200);
    });

    it('the challenge cannot be spent: 503, no session, the backup code kept and taken on the same challenge', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = challengeOf(await passwordLogin(account.email));
      const broken = breakRedis('del');

      const reply = await verify(mfaToken, 'BACKUP01');

      expectRefused(reply, 503, 'SERVICE_UNAVAILABLE');
      expect(await sessionsOf(account.id)).toBe(0);
      expect(await backupCodesOf(account.id)).toEqual(hashesOf(account.backupCodes));
      expect(await redis.exists(failuresKey(account.id))).toBe(0);
      expect(await redis.exists(usedCodeKey(account.id, 'BACKUP01'))).toBe(0);
      broken.mockRestore();
      expect((await verify(mfaToken, 'BACKUP01')).status).toBe(200);
      expect((await mfaOf(account.id))['backupCodes']).toEqual(['BACKUP02'].map(sha256));
    });

    it('a sign-in refused after the code (account locked): the backup code kept, nothing counted', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = challengeOf(await passwordLogin(account.email));
      await userModel.updateOne(
        { _id: account.id },
        { $set: { accountLockedUntil: new Date(Date.now() + 60 * MINUTE_MS) } },
      );

      const reply = await verify(mfaToken, 'BACKUP01');

      expectRefused(reply, 401, 'ACCOUNT_LOCKED');
      expect(await backupCodesOf(account.id)).toEqual(hashesOf(account.backupCodes));
      expect(await redis.exists(failuresKey(account.id))).toBe(0);
      expect(await redis.exists(usedCodeKey(account.id, 'BACKUP01'))).toBe(0);
    });

    it('the count cannot be cleared once two-step is off: the answer is that it is off, not 503', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      breakRedis('del');

      const reply = await call('POST', '/auth/mfa/disable', {
        bearer,
        body: { code: totp(account.secret) },
      });

      expect(reply.status).toBe(200);
      expect((await mfaOf(account.id))['isEnabled']).toBe(false);
    });

    it('two right answers on one challenge (app code and backup code): one session, a losing backup code kept', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = challengeOf(await passwordLogin(account.email));

      const [app, backup] = await Promise.all([
        verify(mfaToken, totp(account.secret)),
        verify(mfaToken, 'BACKUP01'),
      ]);

      expect([app.status, backup.status].filter(s => s === 200)).toHaveLength(1);
      const left = backup.status === 200 ? ['BACKUP02'] : account.backupCodes;
      expect(await backupCodesOf(account.id)).toEqual(hashesOf(left));
      expect(await redis.exists(failuresKey(account.id))).toBe(0);
    });
  });

  describe('two writers on one account: one wins, the other is refused', () => {
    it('two backup-code renewals with two right codes: one set of codes, the loser refused as a stale code', async () => {
      const account = await anAccount({ mfa: true });
      const bearer = await sessionFor(account);
      holdUntil(usersService, 'replaceBackupCodes', 2);

      const replies = await Promise.all(
        [0, 30].map(async offset => {
          const reply = await call('POST', '/auth/mfa/backup-codes/regenerate', {
            bearer,
            body: { code: totp(account.secret, offset) },
          });
          return reply;
        }),
      );

      const winners = replies.filter(r => r.status === 200);
      const losers = replies.filter(r => r.status !== 200);
      expect(winners).toHaveLength(1);
      expect(losers.map(r => [r.status, r.body['code']])).toEqual([
        [400, 'VERIFICATION_CODE_INVALID'],
      ]);
      expect((await mfaOf(account.id))['backupCodes']).toEqual(
        (winners[0]?.body['backupCodes'] as string[]).map(sha256),
      );
    });

    it('two setups at once: one pending secret, the other asked to start again', async () => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      holdUntil(usersService, 'startTotpSetup', 2);

      const replies = await Promise.all(
        [1, 2].map(async () => {
          const reply = await call('POST', '/auth/mfa/setup', {
            bearer,
            body: { currentPassword: PASSWORD },
          });
          return reply;
        }),
      );

      const winners = replies.filter(r => r.status === 200);
      const losers = replies.filter(r => r.status !== 200);
      expect(winners).toHaveLength(1);
      expect(losers.map(r => [r.status, r.body['code']])).toEqual([[400, 'MFA_SETUP_NOT_FOUND']]);
      expect((await mfaOf(account.id))['pendingTotpSecret']).toBe(
        winners[0]?.body['manualEntryKey'],
      );
    });

    it('a confirm racing a newer setup does not turn on the replaced secret', async () => {
      const account = await anAccount();
      const bearer = await sessionFor(account);
      const setup = await call('POST', '/auth/mfa/setup', {
        bearer,
        body: { currentPassword: PASSWORD },
      });
      const key = String(setup.body['manualEntryKey']);
      const newer = speakeasy.generateSecret({ length: 20 }).base32;
      const activate = usersService.activatePendingTotp.bind(usersService);
      jest
        .spyOn(usersService, 'activatePendingTotp')
        .mockImplementation(async (...args: Parameters<UsersService['activatePendingTotp']>) => {
          // The newer setup lands between the code check and the write.
          await userModel.updateOne(
            { _id: account.id },
            { $set: { 'mfaSettings.pendingTotpSecret': newer } },
          );
          const activated = await activate(...args);
          return activated;
        });

      const reply = await call('POST', '/auth/mfa/verify-setup', {
        bearer,
        body: { code: totp(key) },
      });

      expectRefused(reply, 400, 'MFA_SETUP_NOT_FOUND');
      const mfa = await mfaOf(account.id);
      expect(mfa['isEnabled']).not.toBe(true);
      expect(mfa['totpSecret']).toBeUndefined();
      expect(mfa['pendingTotpSecret']).toBe(newer);
    });
  });

  describe('a recent sign-in is the sign-in time every refresh token carries (authTime)', () => {
    const refresh = async (reply: Reply): Promise<Reply> => {
      const refreshed = await call('POST', '/auth/refresh', {
        body: { refreshToken: (reply.body['tokens'] as Json)['refreshToken'] },
      });
      expect(refreshed.status).toBe(200);
      return refreshed;
    };

    it('a sign-in stores its time on the token, and a refresh copies it', async () => {
      const account = await anAccount({ password: false });
      const before = Date.now();
      const signIn = await googleSignIn(account);
      const [first] = await refreshTokenModel.collection.find({ userId: account.id }).toArray();
      expect((first?.['authTime'] as Date | undefined)?.getTime()).toBeGreaterThanOrEqual(
        before - 1000,
      );

      await refresh(signIn);

      const tokens = await refreshTokenModel.collection.find({ userId: account.id }).toArray();
      expect(tokens).toHaveLength(2);
      for (const token of tokens) {
        expect(token['authTime']).toEqual(first?.['authTime']);
      }
    });

    it('signed in 11 minutes ago and refreshed now, the old token purged: 403 RECENT_SIGN_IN_REQUIRED', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      await signedInMinutesAgo(account.id, 11);
      const refreshed = await refresh(signIn);
      // The TTL index (or the cleanup) removed the token the refresh replaced.
      await refreshTokenModel.deleteMany({ userId: account.id, isRevoked: true });

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(refreshed),
        body: {},
      });

      expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
      expect(await mfaOf(account.id)).toEqual({});
    });

    it('signed in 2 minutes ago and refreshed now: still recent, the setup starts', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      await signedInMinutesAgo(account.id, 2);
      const refreshed = await refresh(signIn);

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(refreshed),
        body: {},
      });

      expect(reply.status).toBe(200);
    });

    it('a token stored before the sign-in time was recorded counts as not recent', async () => {
      const account = await anAccount({ password: false });
      const signIn = await googleSignIn(account);
      await refreshTokenModel.collection.updateMany(
        { userId: account.id },
        { $unset: { authTime: '' } },
      );

      const reply = await call('POST', '/auth/mfa/setup', {
        bearer: accessTokenOf(signIn),
        body: {},
      });

      expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
    });
  });

  describe('POST /auth/mfa/emergency-tokens', () => {
    it('with two-step on: ten tokens, returned once and stored only hashed', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await call('POST', '/auth/mfa/emergency-tokens', {
        bearer: await sessionFor(account),
        body: {},
      });

      expect(reply.status).toBe(200);
      const tokens = reply.body['emergencyTokens'] as string[];
      expect(tokens).toHaveLength(10);
      expect(new Set(tokens).size).toBe(10);
      for (const token of tokens) {
        expect(token).toMatch(/^[A-Z0-9]{8}$/);
      }
      const mfa = await mfaOf(account.id);
      expect(mfa['emergencyTokens']).toEqual(tokens.map(sha256));
      // Nothing else about two-step changed.
      expect(mfa['totpSecret']).toBe(account.secret);
      expect(mfa['backupCodes']).toEqual(account.backupCodes.map(sha256));
    });

    it('with two-step off: 400 MFA_NOT_ENABLED, nothing stored', async () => {
      const account = await anAccount();

      const reply = await call('POST', '/auth/mfa/emergency-tokens', {
        bearer: await sessionFor(account),
        body: {},
      });

      expectRefused(reply, 400, 'MFA_NOT_ENABLED');
      expect(await mfaOf(account.id)).toEqual({});
    });
  });

  describe('admin answers that return a user carry no two-step secret', () => {
    const anAdmin = async (): Promise<string> => {
      const email = freshEmail();
      const admin = await userModel.create({
        email,
        password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS),
        firstName: 'Sami',
        lastName: 'Admin',
        role: UserRole.ADMIN,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'local',
      });
      createdIds.push(admin._id.toString());
      const pair = await tokenService.generateTokenPair(
        admin._id.toString(),
        email,
        UserRole.ADMIN,
      );
      return pair.accessToken;
    };

    /** An account holding every two-step secret there is, and those secrets. */
    const anAccountWithSecrets = async (): Promise<{ account: Account; secrets: string[] }> => {
      const account = await anAccount({ mfa: true });
      const pending = speakeasy.generateSecret({ length: 20 }).base32;
      const emergency = [sha256('EMERG001')];
      const legacyBackup = sha256('LEGACY01');
      await userModel.collection.updateOne(
        { _id: new Types.ObjectId(account.id) },
        {
          $set: {
            'mfaSettings.pendingTotpSecret': pending,
            'mfaSettings.emergencyTokens': emergency,
            'mfaSettings.methods': [
              { type: 'totp', isActive: true, secret: account.secret, backupCodes: [legacyBackup] },
            ],
          },
        },
      );
      return {
        account,
        secrets: [
          account.secret,
          pending,
          legacyBackup,
          ...emergency,
          ...account.backupCodes.map(sha256),
        ],
      };
    };

    const expectNoSecret = (reply: Reply, account: Account, secrets: string[]): void => {
      expect(reply.status).toBe(200);
      const text = JSON.stringify(reply.body);
      // The answer is about this account...
      expect(text).toContain(account.email);
      // ...and holds none of its secrets.
      for (const secret of secrets) {
        expect(text).not.toContain(secret);
      }
    };

    it('PATCH /users/:id/status', async () => {
      const { account, secrets } = await anAccountWithSecrets();

      const reply = await call('PATCH', `/users/${account.id}/status`, {
        bearer: await anAdmin(),
        body: { status: UserStatus.SUSPENDED },
      });

      expectNoSecret(reply, account, secrets);
    });

    it('PATCH /users/:id/restore', async () => {
      const { account, secrets } = await anAccountWithSecrets();
      await userModel.updateOne(
        { _id: account.id },
        { $set: { deletedAt: new Date(Date.now() - 60 * MINUTE_MS), status: UserStatus.DELETED } },
      );

      const reply = await call('PATCH', `/users/${account.id}/restore`, {
        bearer: await anAdmin(),
        body: {},
      });

      expectNoSecret(reply, account, secrets);
    });

    it('GET /auth/admin/locked-accounts', async () => {
      const { account, secrets } = await anAccountWithSecrets();
      await userModel.updateOne(
        { _id: account.id },
        { $set: { accountLockedUntil: new Date(Date.now() + 365 * DAY_S * 1000) } },
      );

      const reply = await call('GET', '/auth/admin/locked-accounts?limit=100', {
        bearer: await anAdmin(),
      });

      expectNoSecret(reply, account, secrets);
    });
  });
});
