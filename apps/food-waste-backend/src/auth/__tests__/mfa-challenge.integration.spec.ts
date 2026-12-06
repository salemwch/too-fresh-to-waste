/**
 * Two-step verification at sign-in, against a real MongoDB replica set and a
 * real Redis, over HTTP. Only Google's own ID-token check is replaced.
 *
 * Owner decisions 2026-11-09:
 * - An account with TOTP on never gets a session without the code: not by
 *   password, not by any Google path. The sign-in answers a challenge
 *   (`requiresMFA`, an opaque single-use `mfaToken`) and sets no cookie;
 *   `POST /auth/mfa/verify` issues the session once the code is checked.
 * - The challenge lives five minutes, takes five codes, is spent by the first
 *   right one, and a code that opened a session cannot open another.
 * - Google sign-in is for customers and merchants only: staff get 403
 *   GOOGLE_SIGN_IN_STAFF before anything is written.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/mfa-challenge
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
import { Secret, TOTP } from 'otpauth';

import { DefaultBagListingService } from '../../availability/default-bag-listing.service';
import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { assertFetchContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import { KillSwitch } from '../../app-config/feature-flags';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { CacheService } from '../../common/services/cache.service';
import { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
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
import { TokenService } from '../services/token.service';
import { JwtStrategy } from '../strategies/jwt.strategie';
import { MfaSecretVault } from '../utils/mfa-secret-vault';
import { USER_PASSWORD_HASH_OPTIONS } from '../utils/password-hash';
import { ReauthenticationService } from '../services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `mfa_challenge_it_${process.pid}_${Date.now()}`;
const GOOGLE_CLIENT_ID = 'mfa-challenge-it.apps.googleusercontent.com';
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const CHALLENGE_PREFIX = 'mfa-challenge:';
const USED_CODE_PREFIX = 'mfa-used-code:';
const SWITCH_KEYS = Object.values(KillSwitch);
/** Routes whose 2xx bodies are held to packages/shared/openapi.json. */
const CONTRACT_PATHS = new Set([
  '/auth/google',
  '/auth/google/merchant-signup',
  '/auth/mfa/verify',
]);

/** A collaborator outside the sign-in path: every method is a no-op mock. */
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

/** The app's key, drawn per run (no key literal in the repository), and what it seals with. */
const MFA_KEY = randomBytes(32).toString('base64');
const vault = new MfaSecretVault(MFA_KEY);

const authCookieNames = [COOKIE_NAMES.ACCESS_TOKEN, COOKIE_NAMES.REFRESH_TOKEN];
/** Auth cookies the reply set with a value (a cleared cookie has none). */
const authCookiesSet = (reply: Reply): string[] =>
  reply.cookies.filter(c =>
    authCookieNames.some(name => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`)),
  );

describe('Two-step verification at sign-in (password and Google) on a replica set and Redis', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  let redisService: RedisService;
  let redis: Awaited<ReturnType<RedisService['getClient']>>;
  let verifyIdToken: jest.SpyInstance;

  const issued = new Map<string, TokenPayload>();
  /**
   * How `anAccount({ mfa: true })` stores two-step: the legacy form (what
   * the version before encryption, and this one with MFA_SECRETS_AT_REST off,
   * write) or sealed and peppered. The sign-in suite runs on both.
   */
  let mfaShape: 'legacy' | 'sealed' = 'legacy';
  const touchedKeys: string[] = [];
  const createdIds: string[] = [];
  let seq = 0;
  const run = randomBytes(3).toString('hex');
  const freshEmail = (): string => `mfa-${run}-${++seq}@example.com`;
  const freshSub = (): string => `google-${randomBytes(8).toString('hex')}`;

  const setSwitches = (): void => {
    for (const key of SWITCH_KEYS) {
      delete process.env[key];
    }
  };

  const call = async (
    method: HttpMethod,
    path: string,
    options: { body?: unknown; cookie?: string; bearer?: string } = {},
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.cookie !== undefined ? { cookie: options.cookie } : {}),
        ...(options.bearer !== undefined ? { authorization: `Bearer ${options.bearer}` } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    if (CONTRACT_PATHS.has(path)) {
      await assertFetchContract(method, path, res);
    }
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Json) : {};
    // 2xx bodies are enveloped (TransformInterceptor); errors are not.
    const body =
      res.status < 300 && typeof parsed['data'] === 'object' && parsed['data'] !== null
        ? (parsed['data'] as Json)
        : parsed;
    return { status: res.status, body, cookies: res.headers.getSetCookie() };
  };

  /** An ID token Google would sign for this person (no nonce: the mobile app's shape). */
  const googleToken = (email: string, sub: string, nonce?: string): string => {
    const token = `google-id-token-${randomBytes(6).toString('hex')}`;
    issued.set(token, {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub,
      email,
      email_verified: true,
      given_name: 'Amel',
      family_name: 'Ben Salah',
      ...(nonce !== undefined ? { nonce } : {}),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    return token;
  };

  interface Account {
    id: string;
    email: string;
    sub: string;
    secret: string;
    backupCodes: string[];
  }

  /**
   * An ACTIVE, verified account with a password, optionally linked to Google,
   * optionally with TOTP on (a fresh secret, so no two tests share a code).
   */
  const anAccount = async (
    options: { role?: UserRole; mfa?: boolean; googleLinked?: boolean } = {},
  ): Promise<Account> => {
    const email = freshEmail();
    const sub = freshSub();
    const secret = new Secret({ size: 20 }).base32;
    const backupCodes = ['BACKUP01', 'BACKUP02'];
    const _id = new Types.ObjectId();
    const sealed = mfaShape === 'sealed';
    const user = await userModel.create({
      _id,
      email,
      password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS),
      firstName: 'Amel',
      lastName: 'Ben Salah',
      role: options.role ?? UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      authProvider: options.googleLinked === true ? 'google' : 'local',
      ...(options.googleLinked === true ? { googleId: sub } : {}),
      ...(options.mfa === true
        ? {
            mfaSettings: {
              isEnabled: true,
              totpSecret: sealed ? vault.sealTotpSecret(secret, _id.toHexString()) : secret,
              backupCodes: backupCodes.map(code =>
                sealed ? vault.pepperCode(code) : sha256(code),
              ),
            },
          }
        : {}),
    });
    createdIds.push(user._id.toString());
    return { id: user._id.toString(), email, sub, secret, backupCodes };
  };

  const codeFor = (account: Account, offsetSeconds = 0): string =>
    TOTP.generate({
      secret: Secret.fromBase32(account.secret),
      timestamp: Date.now() + offsetSeconds * 1000,
    });
  /** Ten minutes ahead: outside the window of one 30-second step either side. */
  const wrongCodeFor = (account: Account): string => {
    const right = new Set([-60, -30, 0, 30, 60].map(o => codeFor(account, o)));
    let code = codeFor(account, 600);
    while (right.has(code)) {
      code = String((Number(code) + 1) % 1_000_000).padStart(6, '0');
    }
    return code;
  };

  const sessionsOf = async (userId: string): Promise<number> => {
    const count = await refreshTokenModel.countDocuments({ userId });
    return count;
  };
  const challengeKey = (mfaToken: string): string => `${CHALLENGE_PREFIX}${sha256(mfaToken)}`;

  const passwordLogin = async (email: string, extra: Json = {}): Promise<Reply> => {
    const reply = await call('POST', '/auth/login', {
      body: { email, password: PASSWORD, ...extra },
    });
    return reply;
  };
  const googleSignIn = async (
    account: Pick<Account, 'email' | 'sub'>,
    extra: Json = {},
  ): Promise<Reply> => {
    const reply = await call('POST', '/auth/google', {
      body: { idToken: googleToken(account.email, account.sub), ...extra },
    });
    return reply;
  };
  const verify = async (mfaToken: string, code: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/mfa/verify', { body: { mfaToken, code } });
    return reply;
  };

  /** A challenge, with nothing that could act as a session. */
  const expectChallenge = (reply: Reply, account: Account): string => {
    expect(reply.status).toBe(200);
    expect(reply.body['requiresMFA']).toBe(true);
    expect(typeof reply.body['mfaToken']).toBe('string');
    expect(reply.body['tokens']).toBeUndefined();
    expect(authCookiesSet(reply)).toEqual([]);
    expect((reply.body['user'] as Json | undefined)?.['userId']).toBe(account.id);
    touchedKeys.push(challengeKey(String(reply.body['mfaToken'])));
    return String(reply.body['mfaToken']);
  };

  /** A session: tokens in the body and both auth cookies. */
  const expectSession = (reply: Reply): void => {
    expect(reply.status).toBe(200);
    expect(reply.body['requiresMFA']).toBeUndefined();
    expect(typeof (reply.body['tokens'] as Json | undefined)?.['accessToken']).toBe('string');
    expect(authCookiesSet(reply)).toHaveLength(2);
  };

  const accessCookieOf = (reply: Reply): string => {
    const header = reply.cookies.find(c => c.startsWith(`${COOKIE_NAMES.ACCESS_TOKEN}=`)) ?? '';
    return header.split(';')[0] ?? '';
  };

  beforeAll(async () => {
    setSwitches();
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
      MFA_ENCRYPTION_KEY: MFA_KEY,
      MFA_SECRETS_AT_REST: 'true',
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
        // Real: the TOTP and backup-code checks are under test.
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
    redisService = moduleRef.get(RedisService);
    expect(redisService.isConnected()).toBe(true);
    redis = await redisService.getClient();
  });

  beforeEach(() => {
    setSwitches();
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
    setSwitches();
    if (redis?.isOpen) {
      // Only this run's keys: other suites may share the Redis.
      const keys = [...touchedKeys];
      for (const id of createdIds) {
        const match = `${USED_CODE_PREFIX}${id}:*`;
        for await (const batch of redis.scanIterator({ MATCH: match, COUNT: 500 })) {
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

  // ─── The sign-in answers a challenge, never a session ──────────────────────

  describe('an account with two-step verification on', () => {
    it('password login: a challenge, no tokens, no cookie, stored only hashed for five minutes', async () => {
      const account = await anAccount({ mfa: true });

      const reply = await passwordLogin(account.email);

      const mfaToken = expectChallenge(reply, account);
      expect(mfaToken).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(await redis.exists(`${CHALLENGE_PREFIX}${mfaToken}`)).toBe(0);
      expect(await redis.hGetAll(challengeKey(mfaToken))).toEqual({
        userId: account.id,
        attempts: '0',
        rememberMe: '0',
      });
      const ttl = await redis.ttl(challengeKey(mfaToken));
      expect(ttl).toBeGreaterThan(290);
      expect(ttl).toBeLessThanOrEqual(300);
      expect(await sessionsOf(account.id)).toBe(0);
    });

    it.each([
      ['a Google sign-in', false],
      ['a Google sign-in only (the web login page)', true],
    ])('%s of the linked account: a challenge, no tokens, no cookie', async (_l, signInOnly) => {
      const account = await anAccount({ mfa: true, googleLinked: true });
      const before = await userModel.findById(account.id).lean();

      const reply = await googleSignIn(account, { signInOnly });

      expectChallenge(reply, account);
      expect(await sessionsOf(account.id)).toBe(0);
      // No sign-in recorded either: that happens when the code opens the session.
      expect(await userModel.findById(account.id).lean()).toEqual(before);
    });

    it.each([
      ['a Google sign-in', false],
      ['a Google sign-in only', true],
    ])(
      '%s that links an existing email account: linked, then a challenge, no session',
      async (_l, signInOnly) => {
        const account = await anAccount({ mfa: true });

        const reply = await googleSignIn(account, { signInOnly });

        expectChallenge(reply, account);
        expect((await userModel.findById(account.id).lean())?.googleId).toBe(account.sub);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it('a staff account (admin) by password still gets a challenge, never tokens', async () => {
      const account = await anAccount({ mfa: true, role: UserRole.ADMIN });

      expectChallenge(await passwordLogin(account.email), account);
      expect(await sessionsOf(account.id)).toBe(0);
    });

    it('a client-sent mfaVerified flag is refused on login and Google, and opens no session', async () => {
      const account = await anAccount({ mfa: true, googleLinked: true });

      const login = await passwordLogin(account.email, { mfaVerified: true });
      const google = await googleSignIn(account, { mfaVerified: true });

      for (const reply of [login, google]) {
        expect(reply.status).toBe(400);
        expect(reply.body['tokens']).toBeUndefined();
        expect(authCookiesSet(reply)).toEqual([]);
      }
      expect(await sessionsOf(account.id)).toBe(0);
    });
  });

  // ─── POST /auth/mfa/verify ─────────────────────────────────────────────────

  describe.each(['legacy', 'sealed'] as const)('POST /auth/mfa/verify (%s data)', shape => {
    beforeAll(() => {
      mfaShape = shape;
    });
    afterAll(() => {
      mfaShape = 'legacy';
    });

    it('the account is stored in that shape', async () => {
      const account = await anAccount({ mfa: true });
      const stored = await userModel.collection.findOne({ _id: new Types.ObjectId(account.id) });
      const totpSecret = String((stored?.['mfaSettings'] as { totpSecret?: string }).totpSecret);
      expect(totpSecret.startsWith('enc:v1:')).toBe(shape === 'sealed');
    });

    it('the right code: the session, cookies that work on /auth/me, and the challenge spent', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      const reply = await verify(mfaToken, codeFor(account));

      expectSession(reply);
      expect((reply.body['user'] as Json)['userId']).toBe(account.id);
      expect(typeof reply.body['sessionId']).toBe('string');
      expect(await redis.exists(challengeKey(mfaToken))).toBe(0);
      expect(await sessionsOf(account.id)).toBe(1);
      const me = await call('GET', '/auth/me', { cookie: accessCookieOf(reply) });
      expect(me.status).toBe(200);
      expect(me.body['userId']).toBe(account.id);
    });

    it('completes a Google challenge the same way', async () => {
      const account = await anAccount({ mfa: true, googleLinked: true });
      const mfaToken = expectChallenge(await googleSignIn(account), account);

      expectSession(await verify(mfaToken, codeFor(account)));
      expect(await sessionsOf(account.id)).toBe(1);
    });

    it('a backup code works once', async () => {
      const account = await anAccount({ mfa: true });
      const first = expectChallenge(await passwordLogin(account.email), account);
      expectSession(await verify(first, 'BACKUP01'));

      const second = expectChallenge(await passwordLogin(account.email), account);
      const again = await verify(second, 'BACKUP01');

      expect(again.status).toBe(400);
      expect(again.body['code']).toBe('VERIFICATION_CODE_INVALID');
    });

    it('a wrong code: 400 VERIFICATION_CODE_INVALID, no cookie, and the same challenge still takes the right code', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      const wrong = await verify(mfaToken, wrongCodeFor(account));

      expect(wrong.status).toBe(400);
      expect(wrong.body['code']).toBe('VERIFICATION_CODE_INVALID');
      expect(authCookiesSet(wrong)).toEqual([]);
      expect(await sessionsOf(account.id)).toBe(0);
      expectSession(await verify(mfaToken, codeFor(account)));
    });

    it('an expired challenge (its key gone): 400 VERIFICATION_SESSION_EXPIRED', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);
      await redis.del(challengeKey(mfaToken));

      const reply = await verify(mfaToken, codeFor(account));

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
      expect(await sessionsOf(account.id)).toBe(0);
      // Never recreated by the attempt count (it would have no TTL).
      expect(await redis.exists(challengeKey(mfaToken))).toBe(0);
    });

    it('an unknown token: 400 VERIFICATION_SESSION_EXPIRED', async () => {
      const account = await anAccount({ mfa: true });
      const reply = await verify(randomBytes(32).toString('base64url'), codeFor(account));

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
    });

    it('the old JWT step token is not a challenge', async () => {
      const account = await anAccount({ mfa: true });
      const jwtShaped = `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: account.id, purpose: 'mfa' })).toString('base64url')}.sig`;

      const reply = await verify(jwtShaped.slice(0, 128), codeFor(account));

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
    });

    it('replay: the same challenge after success is VERIFICATION_SESSION_EXPIRED', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);
      expectSession(await verify(mfaToken, codeFor(account)));

      const replay = await verify(mfaToken, 'BACKUP02');

      expect(replay.status).toBe(400);
      expect(replay.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
      expect(await sessionsOf(account.id)).toBe(1);
    });

    it('replay: a TOTP code that opened a session is refused on a fresh challenge', async () => {
      const account = await anAccount({ mfa: true });
      const code = codeFor(account);
      const first = expectChallenge(await passwordLogin(account.email), account);
      expectSession(await verify(first, code));

      const fresh = expectChallenge(await passwordLogin(account.email), account);
      const replay = await verify(fresh, code);

      expect(replay.status).toBe(400);
      expect(replay.body['code']).toBe('VERIFICATION_CODE_INVALID');
      expect(await sessionsOf(account.id)).toBe(1);
      // The used-code mark outlives the code's validity (90 s with window 1): 150 s.
      const ttl = await redis.ttl(`${USED_CODE_PREFIX}${account.id}:${sha256(code)}`);
      expect(ttl).toBeGreaterThan(140);
      expect(ttl).toBeLessThanOrEqual(150);
      // The challenge survives a refused code: a later right one still works.
      expect(await redis.exists(challengeKey(fresh))).toBe(1);
    });

    it('attempt cap: after five wrong codes the sixth try is VERIFICATION_SESSION_EXPIRED, even with the right code', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      for (let i = 0; i < 5; i++) {
        const wrong = await verify(mfaToken, wrongCodeFor(account));
        expect(wrong.body['code']).toBe('VERIFICATION_CODE_INVALID');
      }
      const sixth = await verify(mfaToken, codeFor(account));

      expect(sixth.status).toBe(400);
      expect(sixth.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
      expect(authCookiesSet(sixth)).toEqual([]);
      expect(await redis.exists(challengeKey(mfaToken))).toBe(0);
      expect(await sessionsOf(account.id)).toBe(0);
    });

    it('concurrent right answers on one challenge (same code): exactly one session', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);
      const code = codeFor(account);

      const replies = await Promise.all(
        Array.from({ length: 5 }, async () => {
          const reply = await verify(mfaToken, code);
          return reply;
        }),
      );

      expect(replies.filter(r => r.status === 200)).toHaveLength(1);
      expect(replies.filter(r => r.status === 400)).toHaveLength(4);
      expect(await sessionsOf(account.id)).toBe(1);
    });

    it('concurrent right answers on one challenge (TOTP and a backup code): exactly one session', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      const replies = await Promise.all([
        verify(mfaToken, codeFor(account)),
        verify(mfaToken, 'BACKUP01'),
      ]);

      expect(replies.filter(r => r.status === 200)).toHaveLength(1);
      const loser = replies.find(r => r.status !== 200);
      expect(loser?.status).toBe(400);
      expect(loser?.body['code']).toBe('VERIFICATION_SESSION_EXPIRED');
      expect(await sessionsOf(account.id)).toBe(1);
    });

    it.each([
      [UserStatus.SUSPENDED, 'ACCOUNT_SUSPENDED'],
      [UserStatus.BLOCKED, 'ACCOUNT_INACTIVE'],
    ])(
      'an account made %s between challenge and code gets no session (%s)',
      async (status, code) => {
        const account = await anAccount({ mfa: true });
        const mfaToken = expectChallenge(await passwordLogin(account.email), account);
        await userModel.updateOne({ _id: account.id }, { $set: { status } });

        const reply = await verify(mfaToken, codeFor(account));

        expect(reply.status).toBe(401);
        expect(reply.body['code']).toBe(code);
        expect(authCookiesSet(reply)).toEqual([]);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it('an account locked between challenge and code gets no session (ACCOUNT_LOCKED)', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);
      await userModel.updateOne(
        { _id: account.id },
        { $set: { accountLockedUntil: new Date(Date.now() + 60 * 60 * 1000) } },
      );

      const reply = await verify(mfaToken, codeFor(account));

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('ACCOUNT_LOCKED');
      expect(await sessionsOf(account.id)).toBe(0);
    });

    it.each([
      ['a client-sent mfaVerified flag', { mfaVerified: true }],
      ['a five-digit code', { code: '12345' }],
      ['a lower-case backup code', { code: 'backup01' }],
      ['an over-long token', { mfaToken: 'x'.repeat(129) }],
    ])('%s is refused by the DTO and costs the challenge nothing', async (_l, override) => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      const refused = await call('POST', '/auth/mfa/verify', {
        body: { mfaToken, code: codeFor(account), ...override },
      });

      expect(refused.status).toBe(400);
      expect(refused.body['code']).toBe('VALIDATION_FAILED');
      expect(await redis.hGet(challengeKey(mfaToken), 'attempts')).toBe('0');
      expectSession(await verify(mfaToken, codeFor(account)));
    });
  });

  // ─── A challenge never authenticates ───────────────────────────────────────

  describe('a challenge is not a session', () => {
    it('sent as a Bearer token or as the access cookie, it gets 401 on a protected route', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);

      const bearer = await call('GET', '/auth/me', { bearer: mfaToken });
      const cookie = await call('GET', '/auth/me', {
        cookie: `${COOKIE_NAMES.ACCESS_TOKEN}=${mfaToken}`,
      });

      expect(bearer.status).toBe(401);
      expect(cookie.status).toBe(401);
    });
  });

  // ─── Redis down: fail closed ───────────────────────────────────────────────

  describe('Redis unavailable', () => {
    it('issuing a challenge (password and Google): 503, no tokens, no cookie', async () => {
      const account = await anAccount({ mfa: true, googleLinked: true });
      jest.spyOn(redisService, 'getClient').mockRejectedValue(new Error('Redis is down'));

      const login = await passwordLogin(account.email);
      const google = await googleSignIn(account);

      for (const reply of [login, google]) {
        expect(reply.status).toBe(503);
        expect(reply.body['code']).toBe('SERVICE_UNAVAILABLE');
        expect(reply.body['tokens']).toBeUndefined();
        expect(authCookiesSet(reply)).toEqual([]);
      }
      expect(await sessionsOf(account.id)).toBe(0);
    });

    it('verifying a code: 503, no session, and the challenge still works once Redis is back', async () => {
      const account = await anAccount({ mfa: true });
      const mfaToken = expectChallenge(await passwordLogin(account.email), account);
      const spy = jest.spyOn(redisService, 'getClient').mockRejectedValue(new Error('down'));

      const reply = await verify(mfaToken, codeFor(account));

      expect(reply.status).toBe(503);
      expect(reply.body['code']).toBe('SERVICE_UNAVAILABLE');
      expect(authCookiesSet(reply)).toEqual([]);
      expect(await sessionsOf(account.id)).toBe(0);
      spy.mockRestore();
      expectSession(await verify(mfaToken, codeFor(account)));
    });
  });

  // ─── Staff never sign in with Google ───────────────────────────────────────

  describe('staff on Google', () => {
    const cases: Array<[string, UserRole, boolean, boolean]> = [];
    for (const role of [UserRole.ADMIN, UserRole.DRIVER]) {
      for (const linked of [true, false]) {
        for (const signInOnly of [false, true]) {
          cases.push([
            `${role} ${linked ? 'linked to Google' : 'with a matching email'}${signInOnly ? ', sign-in only' : ''}`,
            role,
            linked,
            signInOnly,
          ]);
        }
      }
    }

    it.each(cases)(
      'an %s: 403 GOOGLE_SIGN_IN_STAFF, nothing written',
      async (_l, role, googleLinked, signInOnly) => {
        const account = await anAccount({ role, googleLinked });
        const before = await userModel.findById(account.id).lean();

        const reply = await googleSignIn(account, { signInOnly });

        expect(reply.status).toBe(403);
        expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_STAFF');
        expect(authCookiesSet(reply)).toEqual([]);
        expect(await userModel.findById(account.id).lean()).toEqual(before);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it.each([UserRole.MODERATOR, UserRole.LOCATION_MANAGER])(
      'a %s with a matching email: 403 GOOGLE_SIGN_IN_STAFF, no googleId saved',
      async role => {
        const account = await anAccount({ role });

        const reply = await googleSignIn(account);

        expect(reply.status).toBe(403);
        expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_STAFF');
        expect((await userModel.findById(account.id).lean())?.googleId).toBeUndefined();
      },
    );

    it.each([
      ['linked to Google', true],
      ['with a matching email', false],
    ])(
      'a merchant sign-up by an admin %s: 403 GOOGLE_SIGN_IN_STAFF, nothing written',
      async (_l, googleLinked) => {
        const account = await anAccount({ role: UserRole.ADMIN, googleLinked });
        const before = await userModel.findById(account.id).lean();
        const nonceReply = await call('GET', '/auth/google/nonce');
        const nonce = String(nonceReply.body['nonce']);

        const reply = await call('POST', '/auth/google/merchant-signup', {
          body: {
            idToken: googleToken(account.email, account.sub, nonce),
            phoneNumber: '20 123 456',
            businessInfo: {
              name: 'Boulangerie Essalem',
              googlePlaceId: `ChIJmfa${run}${++seq}`,
              latitude: 36.8065,
              longitude: 10.1815,
              formattedAddress: 'Avenue Habib Bourguiba, Tunis 1000, Tunisia',
              addressComponents: {
                street: 'Avenue Habib Bourguiba',
                city: 'Tunis',
                postalCode: '1000',
              },
              types: ['bakery'],
            },
          },
          cookie: `g_nonce=${nonce}`,
        });

        expect(reply.status).toBe(403);
        expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_STAFF');
        expect(await userModel.findById(account.id).lean()).toEqual(before);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );
  });

  // ─── Accounts without two-step verification: unchanged ─────────────────────

  describe('an account without two-step verification', () => {
    it.each([UserRole.CONSUMER, UserRole.MERCHANT])(
      'a %s signs in with Google and with a password: tokens and cookies, as before',
      async role => {
        const account = await anAccount({ role, googleLinked: true });

        expectSession(await googleSignIn(account));
        expectSession(await passwordLogin(account.email));
        expect(await sessionsOf(account.id)).toBe(2);
      },
    );

    it('a consumer whose email Google links: linked and signed in at once', async () => {
      const account = await anAccount();

      expectSession(await googleSignIn(account));
      expect((await userModel.findById(account.id).lean())?.googleId).toBe(account.sub);
    });
  });
});
