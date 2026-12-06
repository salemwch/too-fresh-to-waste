/**
 * Merchant sign-up, Google and email, against a real MongoDB replica set and a
 * real Redis, over HTTP. Only Google's own ID-token check is replaced.
 *
 * - `GET /auth/google/nonce`: a single-use nonce, stored hashed in Redis and
 *   bound to an HttpOnly `g_nonce` cookie.
 * - A Google token that carries a nonce is accepted only with the matching
 *   cookie, once. A token with no nonce (the mobile app) keeps today's path on
 *   `POST /auth/google`.
 * - `POST /auth/google/merchant-signup`: every refusal of the server order in
 *   `.claude/work/merchant-social-signup.md` comes before any write; success
 *   writes the merchant and its PENDING establishment in one transaction.
 * - `POST /auth/register` as a merchant: phone and business required, place
 *   checked before any write, user and establishment in one transaction.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/merchant-signup
 */

import { createHash, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { EstablishmentStatus, EstablishmentType, UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication, Logger } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitter2, EventEmitterModule } from '@nestjs/event-emitter';
import { JwtModule } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { LoginTicket, OAuth2Client, type TokenPayload } from 'google-auth-library';
import { Connection, Model, Types } from 'mongoose';

import { DefaultBagListingService } from '../../availability/default-bag-listing.service';
import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { assertFetchContract } from '../../../test/helpers/api-contract';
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
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { EstablishmentsService } from '../../establishments/establishments.service';
import {
  Establishment,
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { RedisService } from '../../redis/redis.service';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { RefreshToken, RefreshTokenSchema } from '../schemas/refresh-token.schema';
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
import { ReauthenticationService } from '../services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `merchant_signup_it_${process.pid}_${Date.now()}`;
const GOOGLE_CLIENT_ID = 'merchant-signup-it.apps.googleusercontent.com';
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const NONCE_KEY_PREFIX = 'google-nonce:';
const SWITCH_KEYS = Object.values(KillSwitch);

/** A collaborator outside the sign-up path: every method is a no-op mock. */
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

describe('Merchant sign-up (Google and email) on a replica set and Redis', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let establishmentsService: EstablishmentsService;
  let usersService: UsersService;
  let redis: Awaited<ReturnType<RedisService['getClient']>>;
  let verifyIdToken: jest.SpyInstance;
  let domainEvents: EventEmitter2;
  const establishmentCreated = jest.fn();
  const touchedKeys: string[] = [];

  /** Google ID tokens this test has "issued": token text -> claims. */
  const issued = new Map<string, TokenPayload>();
  const emit = jest.fn(async () => {
    await Promise.resolve();
  });
  const sendVerificationEmail = jest.fn(async () => {
    const sent = await Promise.resolve(true);
    return sent;
  });

  let seq = 0;
  const run = randomBytes(3).toString('hex');
  const freshEmail = (): string => `merchant-${run}-${++seq}@example.com`;
  const freshPlaceId = (): string => `ChIJ${run}${++seq}place`;
  const freshSub = (): string => `google-${randomBytes(8).toString('hex')}`;

  const setSwitches = (values: Partial<Record<string, string>>): void => {
    for (const key of SWITCH_KEYS) {
      delete process.env[key];
    }
    Object.assign(process.env, values);
  };

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
    cookie?: string,
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(cookie !== undefined ? { cookie } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    await assertFetchContract(method, path.split('?')[0] ?? path, res);
    const text = await res.text();
    return {
      status: res.status,
      body: text ? (JSON.parse(text) as Json) : {},
      cookies: res.headers.getSetCookie(),
    };
  };

  /** What the browser gets from GET /auth/google/nonce. */
  const aNonce = async (): Promise<{ nonce: string; cookie: string; setCookie: string }> => {
    const reply = await call('GET', '/auth/google/nonce');
    expect(reply.status).toBe(200);
    const nonce = String((reply.body['data'] as Json)['nonce']);
    touchedKeys.push(`${NONCE_KEY_PREFIX}${sha256(nonce)}`);
    const setCookie = reply.cookies.find(c => c.startsWith('g_nonce=')) ?? '';
    return { nonce, cookie: `g_nonce=${nonce}`, setCookie };
  };

  const nonceIsLive = async (nonce: string): Promise<boolean> =>
    (await redis.exists(`${NONCE_KEY_PREFIX}${sha256(nonce)}`)) === 1;

  /** The reply cleared g_nonce: empty, already expired, on the path it was set on. */
  const expectNonceCookieExpired = (cookies: string[]): void => {
    const cleared = cookies.find(c => c.startsWith('g_nonce='));
    expect(cleared).toMatch(/^g_nonce=;/);
    expect(cleared).toMatch(/;\s*(?:Max-Age=0|Expires=Thu, 01 Jan 1970 00:00:00 GMT)(;|$)/i);
    expect(cleared).toMatch(/;\s*Path=\/api\/v1\/auth(;|$)/);
  };

  /** An ID token Google would sign for this person, optionally with a nonce. */
  const googleToken = (claims: {
    email?: string;
    sub?: string;
    nonce?: string;
    emailVerified?: boolean;
  }): string => {
    const token = `google-id-token-${randomBytes(6).toString('hex')}`;
    issued.set(token, {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub: claims.sub ?? freshSub(),
      ...(claims.email !== undefined ? { email: claims.email } : {}),
      email_verified: claims.emailVerified ?? true,
      given_name: 'Amel',
      family_name: 'Ben Salah',
      ...(claims.nonce !== undefined ? { nonce: claims.nonce } : {}),
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    return token;
  };

  const businessInfo = (googlePlaceId = freshPlaceId()) => ({
    name: 'Boulangerie Essalem',
    googlePlaceId,
    latitude: 36.8065,
    longitude: 10.1815,
    formattedAddress: 'Avenue Habib Bourguiba, Tunis 1000, Tunisia',
    addressComponents: { street: 'Avenue Habib Bourguiba', city: 'Tunis', postalCode: '1000' },
    types: ['bakery', 'food'],
  });

  const merchantSignup = async (body: Json, cookie?: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/google/merchant-signup', body, cookie);
    return reply;
  };

  /** A full, valid Google merchant sign-up for a fresh person. */
  const aValidSignup = async (overrides: Json = {}) => {
    const email = freshEmail();
    const sub = freshSub();
    const { nonce, cookie } = await aNonce();
    const idToken = googleToken({ email, sub, nonce });
    const body = {
      idToken,
      phoneNumber: '20 123 456',
      businessInfo: businessInfo(),
      ...overrides,
    };
    return { email, sub, nonce, cookie, idToken, body };
  };

  const usersWith = async (email: string): Promise<number> => {
    const count = await userModel.countDocuments({ email });
    return count;
  };
  const establishmentsAt = async (googlePlaceId: string): Promise<number> => {
    const count = await establishmentModel.countDocuments({ googlePlaceId });
    return count;
  };

  /** An approved establishment already holding this place. */
  const aTakenPlace = async (): Promise<string> => {
    const googlePlaceId = freshPlaceId();
    await establishmentModel.create({
      name: 'Already Here',
      description: 'An approved shop',
      ownerId: new Types.ObjectId(),
      type: EstablishmentType.BAKERY,
      status: EstablishmentStatus.ACTIVE,
      isVerified: true,
      googlePlaceId,
      address: {
        street: 'Rue de Marseille',
        city: 'Tunis',
        postalCode: '1000',
        country: 'Tunisia',
        coordinates: { type: 'Point', coordinates: [10.18, 36.8] },
      },
      phoneNumber: '+21671000000',
      email: 'owner@example.com',
    });
    return googlePlaceId;
  };

  /** A merchant who registered by email and never verified the address. */
  const aPendingMerchant = async (
    establishmentStatus?: EstablishmentStatus,
    extra: Json = {},
  ): Promise<{ email: string; id: Types.ObjectId; establishmentId?: Types.ObjectId }> => {
    const email = freshEmail();
    const user = await userModel.create({
      email,
      password: 'not-a-real-hash',
      firstName: 'Pending',
      role: UserRole.MERCHANT,
      status: UserStatus.PENDING,
      isEmailVerified: false,
      authProvider: 'local',
      tokenRevocationVersion: 3,
      ...extra,
    });
    if (establishmentStatus === undefined) {
      return { email, id: user._id };
    }
    const establishment = await establishmentModel.create({
      name: 'Old Shop Name',
      description: 'Establishment pending profile completion',
      ownerId: user._id,
      type: EstablishmentType.OTHER,
      status: establishmentStatus,
      googlePlaceId: freshPlaceId(),
      address: {
        street: 'Old street',
        city: 'Sousse',
        postalCode: '4000',
        country: 'Tunisia',
        coordinates: { type: 'Point', coordinates: [10.6, 35.8] },
      },
      phoneNumber: '+21673000000',
      email,
    });
    return { email, id: user._id, establishmentId: establishment._id };
  };

  beforeAll(async () => {
    setSwitches({});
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
        {
          provide: CacheService,
          // No cache: each place check reads MongoDB.
          useValue: sideChannel({
            getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
              const value = await factory();
              return value;
            },
          }),
        },
        { provide: EmailService, useValue: sideChannel({ sendVerificationEmail }) },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel({ emit }) },
        {
          provide: AuthSecurityService,
          useValue: sideChannel({
            checkLoginAttempts: async () => {
              const verdict = await Promise.resolve({ allowed: true });
              return verdict;
            },
          }),
        },
        { provide: CaptchaService, useValue: sideChannel() },
        { provide: CsrfService, useValue: sideChannel() },
        { provide: MfaService, useValue: sideChannel() },
        // Real: the sign-in gate (two-step verification off here, so it issues nothing).
        MfaChallengeService,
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
    establishmentModel = moduleRef.get<Model<EstablishmentDocument>>(
      getModelToken(Establishment.name),
    );
    establishmentsService = moduleRef.get(EstablishmentsService);
    usersService = moduleRef.get(UsersService);
    domainEvents = moduleRef.get(EventEmitter2);
    domainEvents.on('establishment.created', establishmentCreated);
    const redisService = moduleRef.get(RedisService);
    expect(redisService.isConnected()).toBe(true);
    redis = await redisService.getClient();
  });

  beforeEach(() => {
    setSwitches({});
    emit.mockClear();
    establishmentCreated.mockClear();
    sendVerificationEmail.mockClear();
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
    setSwitches({});
    if (redis?.isOpen && touchedKeys.length > 0) {
      await redis.del(touchedKeys);
    }
    await connection?.dropDatabase();
    await app?.close();
  });

  // ─── GET /auth/google/nonce ────────────────────────────────────────────────

  describe('GET /auth/google/nonce', () => {
    it('returns 32 random bytes in base64url, stored only as a hash, with a one-hour life (the ID token lifetime)', async () => {
      const { nonce } = await aNonce();

      expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(Buffer.from(nonce, 'base64url')).toHaveLength(32);
      expect(await nonceIsLive(nonce)).toBe(true);
      expect(await redis.exists(`${NONCE_KEY_PREFIX}${nonce}`)).toBe(0);
      const ttl = await redis.ttl(`${NONCE_KEY_PREFIX}${sha256(nonce)}`);
      expect(ttl).toBeGreaterThan(3590);
      expect(ttl).toBeLessThanOrEqual(3600);
    });

    it('sets the nonce as an HttpOnly, SameSite=Lax cookie scoped to the auth routes', async () => {
      const { nonce, setCookie } = await aNonce();

      expect(setCookie.startsWith(`g_nonce=${nonce};`)).toBe(true);
      expect(setCookie).toMatch(/;\s*HttpOnly/i);
      expect(setCookie).toMatch(/;\s*SameSite=Lax/i);
      expect(setCookie).toMatch(/;\s*Path=\/api\/v1\/auth(;|$)/);
      expect(setCookie).toMatch(/;\s*Max-Age=3600(;|$)/);
    });

    it('gives a different nonce each time', async () => {
      const a = await aNonce();
      const b = await aNonce();
      expect(a.nonce).not.toBe(b.nonce);
    });
  });

  // ─── POST /auth/google and the nonce ───────────────────────────────────────

  describe('POST /auth/google with a nonce', () => {
    it('accepts a token whose nonce matches the cookie once, and refuses the replay', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();
      const idToken = googleToken({ email, nonce });

      const first = await call('POST', '/auth/google', { idToken }, cookie);
      expect(first.status).toBe(200);
      expect(await nonceIsLive(nonce)).toBe(false);

      const replay = await call('POST', '/auth/google', { idToken }, cookie);
      expect(replay.status).toBe(401);
      expect(replay.body['code']).toBe('GOOGLE_TOKEN_INVALID');
    });

    it('refuses a token carrying a nonce when the request has no cookie, creating nothing', async () => {
      const email = freshEmail();
      const { nonce } = await aNonce();

      const reply = await call('POST', '/auth/google', { idToken: googleToken({ email, nonce }) });

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
    });

    it('refuses a token whose nonce is not the cookie, and burns the cookie nonce', async () => {
      const email = freshEmail();
      const mine = await aNonce();
      const other = await aNonce();

      const reply = await call(
        'POST',
        '/auth/google',
        { idToken: googleToken({ email, nonce: other.nonce }) },
        mine.cookie,
      );

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
      expect(await nonceIsLive(mine.nonce)).toBe(false);
    });

    it('refuses a nonce Redis does not hold (expired or never issued)', async () => {
      const email = freshEmail();
      const forged = randomBytes(32).toString('base64url');

      const reply = await call(
        'POST',
        '/auth/google',
        { idToken: googleToken({ email, nonce: forged }) },
        `g_nonce=${forged}`,
      );

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
    });

    it('keeps the mobile path: a token with no nonce claim and no cookie signs in', async () => {
      const email = freshEmail();

      const reply = await call('POST', '/auth/google', { idToken: googleToken({ email }) });

      expect(reply.status).toBe(200);
      expect(await usersWith(email)).toBe(1);
      expect((await userModel.findOne({ email }))?.role).toBe(UserRole.CONSUMER);
    });

    it('an existing Google account that is locked: 401 ACCOUNT_LOCKED, no session', async () => {
      const email = freshEmail();
      const sub = freshSub();
      await userModel.create({
        email,
        googleId: sub,
        firstName: 'Locked',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'google',
        accountLockedUntil: new Date(Date.now() + 60 * 60 * 1000),
      });

      const reply = await call('POST', '/auth/google', { idToken: googleToken({ email, sub }) });

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('ACCOUNT_LOCKED');
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(false);
    });

    it('a token with no nonce claim sent with a g_nonce cookie signs in and burns that cookie nonce', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();

      const reply = await call('POST', '/auth/google', { idToken: googleToken({ email }) }, cookie);

      expect(reply.status).toBe(200);
      expect(await nonceIsLive(nonce)).toBe(false);
    });

    it('a successful sign-in expires the g_nonce cookie on its own path', async () => {
      const { nonce, cookie } = await aNonce();

      const reply = await call(
        'POST',
        '/auth/google',
        { idToken: googleToken({ email: freshEmail(), nonce }) },
        cookie,
      );

      expect(reply.status).toBe(200);
      expectNonceCookieExpired(reply.cookies);
    });

    it('the same token and cookie sent six times at once: exactly one passes the nonce (GETDEL)', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();
      const idToken = googleToken({ email, nonce });

      const replies = await Promise.all(
        Array.from({ length: 6 }, async () => {
          const reply = await call('POST', '/auth/google', { idToken }, cookie);
          return reply;
        }),
      );

      expect(replies.filter(r => r.status === 200)).toHaveLength(1);
      const refused = replies.filter(r => r.status !== 200);
      expect(refused.map(r => [r.status, r.body['code']])).toEqual(
        Array.from({ length: 5 }, () => [401, 'GOOGLE_TOKEN_INVALID']),
      );
      expect(await usersWith(email)).toBe(1);
    });

    // google-auth-library 10.7.0 puts the whole JWT, or JSON.stringify(payload)
    // with the email and the nonce, in the message of the error it throws.
    it.each([
      ['an expired token', 'Token used too late, 2 > 1: ', 'expired'],
      ['a bad signature', 'Invalid token signature: ', 'signature'],
    ])(
      '%s: 401, and the log carries a fixed reason, never the token, email or nonce',
      async (_label, prefix, reason) => {
        const email = freshEmail();
        const { nonce, cookie } = await aNonce();
        const idToken = googleToken({ email, nonce });
        verifyIdToken.mockImplementationOnce(async () => {
          await Promise.resolve();
          throw new Error(`${prefix}${idToken} ${JSON.stringify(issued.get(idToken))}`);
        });
        const logged = [
          jest.spyOn(Logger.prototype, 'warn'),
          jest.spyOn(Logger.prototype, 'error'),
          jest.spyOn(Logger.prototype, 'log'),
          jest.spyOn(Logger.prototype, 'debug'),
        ];

        const reply = await call('POST', '/auth/google', { idToken }, cookie);

        expect(reply.status).toBe(401);
        expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
        const text = JSON.stringify(logged.flatMap(spy => spy.mock.calls));
        expect(text).toContain(reason);
        expect(text).not.toContain(idToken);
        expect(text).not.toContain(email);
        expect(text).not.toContain(nonce);
      },
    );
  });

  describe('POST /auth/google with signInOnly (the web login page)', () => {
    /** Someone typed this email at sign-up and never verified it. */
    const aSquattedConsumer = async (): Promise<{ email: string; id: Types.ObjectId }> => {
      const email = freshEmail();
      const user = await userModel.create({
        email,
        password: 'not-a-real-hash',
        firstName: 'Squatter',
        role: UserRole.CONSUMER,
        status: UserStatus.PENDING,
        isEmailVerified: false,
        authProvider: 'local',
        tokenRevocationVersion: 2,
      });
      return { email, id: user._id };
    };

    it('refuses an email with no account (404 GOOGLE_ACCOUNT_NOT_FOUND) and creates nothing', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();

      const reply = await call(
        'POST',
        '/auth/google',
        { idToken: googleToken({ email, nonce }), signInOnly: true },
        cookie,
      );

      expect(reply.status).toBe(404);
      expect(reply.body['code']).toBe('GOOGLE_ACCOUNT_NOT_FOUND');
      expect(await usersWith(email)).toBe(0);
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(false);
      expect(emit).not.toHaveBeenCalledWith('user.registered', expect.anything());
    });

    it('refuses to recover an unverified squatted account and leaves the row as it was', async () => {
      const { email, id } = await aSquattedConsumer();
      const before = await userModel.findById(id).select('+password').lean();

      const reply = await call('POST', '/auth/google', {
        idToken: googleToken({ email }),
        signInOnly: true,
      });

      expect(reply.status).toBe(404);
      expect(reply.body['code']).toBe('GOOGLE_ACCOUNT_NOT_FOUND');
      const after = await userModel.findById(id).select('+password').lean();
      expect(after).toEqual(before);
      expect(after?.googleId).toBeUndefined();
      expect(after?.status).toBe(UserStatus.PENDING);
    });

    it('signs in an existing Google account', async () => {
      const email = freshEmail();
      const sub = freshSub();
      const created = await call('POST', '/auth/google', { idToken: googleToken({ email, sub }) });
      expect(created.status).toBe(200);

      const reply = await call('POST', '/auth/google', {
        idToken: googleToken({ email, sub }),
        signInOnly: true,
      });

      expect(reply.status).toBe(200);
      expect(((reply.body['data'] as Json)['user'] as Json)['email']).toBe(email);
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(true);
      expect(await usersWith(email)).toBe(1);
    });

    it('links a verified email account and signs in, as without the flag', async () => {
      const email = freshEmail();
      const sub = freshSub();
      const user = await userModel.create({
        email,
        password: 'not-a-real-hash',
        firstName: 'Verified',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'local',
      });

      const reply = await call('POST', '/auth/google', {
        idToken: googleToken({ email, sub }),
        signInOnly: true,
      });

      expect(reply.status).toBe(200);
      expect((await userModel.findById(user._id).lean())?.googleId).toBe(sub);
    });

    it('still creates a consumer for an unknown email when signInOnly is false', async () => {
      const email = freshEmail();

      const reply = await call('POST', '/auth/google', {
        idToken: googleToken({ email }),
        signInOnly: false,
      });

      expect(reply.status).toBe(200);
      expect((await userModel.findOne({ email }).lean())?.role).toBe(UserRole.CONSUMER);
    });

    it('refuses a signInOnly that is not a boolean (400) and creates nothing', async () => {
      const email = freshEmail();

      const reply = await call('POST', '/auth/google', {
        idToken: googleToken({ email }),
        signInOnly: 'yes',
      });

      expect(reply.status).toBe(400);
      expect(await usersWith(email)).toBe(0);
    });
  });

  // ─── POST /auth/google/merchant-signup ─────────────────────────────────────

  describe('POST /auth/google/merchant-signup: success', () => {
    it('creates the merchant and its PENDING establishment, signs in and consumes the nonce', async () => {
      const { email, sub, nonce, cookie, body } = await aValidSignup();

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(200);
      const data = reply.body['data'] as Json;
      expect(data['success']).toBe(true);
      expect(data['tokens']).toEqual(
        expect.objectContaining({
          accessToken: expect.any(String),
          refreshToken: expect.any(String),
          tokenType: 'Bearer',
        }),
      );
      expect((data['user'] as Json)['role']).toBe(UserRole.MERCHANT);
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(true);
      expect(reply.cookies.some(c => c.startsWith('refresh_token='))).toBe(true);
      expectNonceCookieExpired(reply.cookies);

      const user = await userModel.findOne({ email }).lean();
      expect(user).toEqual(
        expect.objectContaining({
          role: UserRole.MERCHANT,
          authProvider: 'google',
          googleId: sub,
          status: UserStatus.ACTIVE,
          isEmailVerified: true,
          phoneNumber: '+21620123456',
        }),
      );
      expect(user?.lastLoginAt).toBeInstanceOf(Date);

      const placeId = (body.businessInfo as { googlePlaceId: string }).googlePlaceId;
      const establishments = await establishmentModel.find({ ownerId: user?._id }).lean();
      expect(establishments).toHaveLength(1);
      expect(establishments[0]).toEqual(
        expect.objectContaining({
          status: EstablishmentStatus.PENDING,
          googlePlaceId: placeId,
          name: 'Boulangerie Essalem',
          type: EstablishmentType.BAKERY,
          phoneNumber: '+21620123456',
          email,
        }),
      );
      expect(await nonceIsLive(nonce)).toBe(false);
      expect(emit).toHaveBeenCalledWith(
        'user.registered',
        expect.objectContaining({ userId: String(user?._id), role: UserRole.MERCHANT }),
      );
      // Published after the commit, once.
      expect(establishmentCreated).toHaveBeenCalledTimes(1);
      // The token is checked against this app's client id, not any Google app's.
      expect(verifyIdToken).toHaveBeenCalledWith(
        expect.objectContaining({ idToken: body.idToken, audience: GOOGLE_CLIENT_ID }),
      );
    });
  });

  describe('POST /auth/google/merchant-signup: a long top-level domain', () => {
    it('signs up a Google Workspace address on a long TLD (the establishment stores it)', async () => {
      const email = `owner-${run}-${++seq}@boulangerie.store`;
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(200);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(1);
    });
  });

  describe('POST /auth/google/merchant-signup: the nonce is required', () => {
    it('refuses a token with no nonce claim (the mobile shape), writing nothing', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
      expect(await nonceIsLive(nonce)).toBe(false);
    });

    it('refuses a missing cookie, writing nothing', async () => {
      const { email, body } = await aValidSignup();

      const reply = await merchantSignup(body);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
    });

    it('refuses a mismatched cookie, writing nothing', async () => {
      const { email, body } = await aValidSignup();
      const other = await aNonce();

      const reply = await merchantSignup(body, other.cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
      expect(await nonceIsLive(other.nonce)).toBe(false);
    });

    it('refuses a reused nonce: a submit refused after the token was verified consumed it', async () => {
      const { email, body, cookie } = await aValidSignup();
      // A verified account holds the email: refused after the identity check.
      await userModel.create({
        email,
        password: 'not-a-real-hash',
        firstName: 'Holder',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'local',
      });

      const first = await merchantSignup(body, cookie);
      expect(first.status).toBe(409);
      expect(first.body['code']).toBe('EMAIL_ALREADY_REGISTERED');

      await userModel.deleteOne({ email });
      const again = await merchantSignup(body, cookie);
      expect(again.status).toBe(401);
      expect(again.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await usersWith(email)).toBe(0);
    });
  });

  describe('POST /auth/google/merchant-signup: every refusal comes before any write', () => {
    it('FEATURE_GOOGLE_SIGN_IN off: 403 before the token is checked; the nonce stays usable', async () => {
      setSwitches({ [KillSwitch.GOOGLE_SIGN_IN]: 'false' });
      const { email, nonce, cookie, body } = await aValidSignup();

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_UNAVAILABLE');
      expect(verifyIdToken).not.toHaveBeenCalled();
      expect(await usersWith(email)).toBe(0);
      expect(await nonceIsLive(nonce)).toBe(true);
    });

    it.each([
      [KillSwitch.NEW_SIGNUPS, 'SIGNUPS_PAUSED'],
      [KillSwitch.GOOGLE_SIGNUP, 'GOOGLE_SIGNUP_UNAVAILABLE'],
    ])('%s off: 403 %s before the token is checked', async (key, code) => {
      setSwitches({ [key]: 'false' });
      const { email, nonce, cookie, body } = await aValidSignup();

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe(code);
      expect(verifyIdToken).not.toHaveBeenCalled();
      expect(await usersWith(email)).toBe(0);
      expect(await nonceIsLive(nonce)).toBe(true);
    });

    it('a token Google does not vouch for: 401 GOOGLE_TOKEN_INVALID', async () => {
      const { nonce, cookie } = await aNonce();
      const body = { idToken: 'forged', phoneNumber: '20123456', businessInfo: businessInfo() };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_TOKEN_INVALID');
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
      expect(await nonceIsLive(nonce)).toBe(true);
    });

    it('an unverified Google email: 401 GOOGLE_EMAIL_UNVERIFIED', async () => {
      const email = freshEmail();
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email, nonce, emailVerified: false }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_EMAIL_UNVERIFIED');
      expect(await usersWith(email)).toBe(0);
    });

    it('a Google account with no email: 401 GOOGLE_EMAIL_MISSING', async () => {
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('GOOGLE_EMAIL_MISSING');
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
    });

    it('a Google account already linked to a user: 409 GOOGLE_ACCOUNT_EXISTS', async () => {
      const sub = freshSub();
      const existing = await userModel.create({
        email: freshEmail(),
        googleId: sub,
        firstName: 'Linked',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'google',
      });
      const { nonce, cookie } = await aNonce();
      const email = freshEmail();
      const body = {
        idToken: googleToken({ email, sub, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('GOOGLE_ACCOUNT_EXISTS');
      expect(await usersWith(email)).toBe(0);
      expect((await userModel.findById(existing._id).lean())?.role).toBe(UserRole.CONSUMER);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
    });

    it('the same person coming back (Google account and email on one user): 409 GOOGLE_ACCOUNT_EXISTS, not the email answer', async () => {
      const sub = freshSub();
      const email = freshEmail();
      await userModel.create({
        email,
        googleId: sub,
        firstName: 'Returning',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'google',
      });
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email, sub, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('GOOGLE_ACCOUNT_EXISTS');
      expect(await usersWith(email)).toBe(1);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
    });

    it.each([
      ['a verified merchant', UserRole.MERCHANT, true, UserStatus.ACTIVE],
      ['a verified consumer', UserRole.CONSUMER, true, UserStatus.ACTIVE],
      ['an unverified consumer', UserRole.CONSUMER, false, UserStatus.PENDING],
      ['an unverified suspended merchant', UserRole.MERCHANT, false, UserStatus.SUSPENDED],
    ])(
      'the email belongs to %s: 409 EMAIL_ALREADY_REGISTERED, that account untouched',
      async (_label, role, isEmailVerified, status) => {
        const email = freshEmail();
        const existing = await userModel.create({
          email,
          password: 'not-a-real-hash',
          firstName: 'Holder',
          role,
          status,
          isEmailVerified,
          authProvider: 'local',
        });
        const { nonce, cookie } = await aNonce();
        const body = {
          idToken: googleToken({ email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        };

        const reply = await merchantSignup(body, cookie);

        expect(reply.status).toBe(409);
        expect(reply.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
        const after = await userModel.findById(existing._id).lean();
        expect(after).toEqual(
          expect.objectContaining({ role, status, isEmailVerified, password: 'not-a-real-hash' }),
        );
        expect(after?.googleId).toBeUndefined();
        expect(await usersWith(email)).toBe(1);
        expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
      },
    );

    it('a phone that is not a number: 400 INVALID_PHONE', async () => {
      const { email, cookie, body } = await aValidSignup({ phoneNumber: '12' });

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('INVALID_PHONE');
      expect(await usersWith(email)).toBe(0);
    });

    // As POST /auth/register (UsersService.create) refuses it; checked before
    // the token, like INVALID_PHONE, so the corrected resubmit keeps the nonce.
    it('a phone another account holds verified: 409 PHONE_ALREADY_REGISTERED, before the token is checked', async () => {
      const holder = await userModel.create({
        email: freshEmail(),
        password: 'not-a-real-hash',
        firstName: 'Holder',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'local',
        phoneNumber: '+21698111222',
        isPhoneVerified: true,
      });
      try {
        const { email, nonce, cookie, body } = await aValidSignup({ phoneNumber: '98 111 222' });

        const reply = await merchantSignup(body, cookie);

        expect(reply.status).toBe(409);
        expect(reply.body['code']).toBe('PHONE_ALREADY_REGISTERED');
        expect(verifyIdToken).not.toHaveBeenCalled();
        expect(await usersWith(email)).toBe(0);
        expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
        expect(await nonceIsLive(nonce)).toBe(true);
      } finally {
        await userModel.deleteOne({ _id: holder._id });
      }
    });

    it('a place an approved establishment holds: 409 LOCATION_ALREADY_REGISTERED', async () => {
      const takenPlace = await aTakenPlace();
      const { email, cookie, body } = await aValidSignup({
        businessInfo: businessInfo(takenPlace),
      });

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('LOCATION_ALREADY_REGISTERED');
      expect(await usersWith(email)).toBe(0);
      expect(await establishmentsAt(takenPlace)).toBe(1);
    });

    // The two input checks run before the token is verified, so fixing the
    // field needs no second trip through Google.
    it('INVALID_PHONE keeps the nonce: the corrected resubmit with the same token and cookie signs up', async () => {
      const { email, nonce, cookie, body } = await aValidSignup({ phoneNumber: '12' });

      const refused = await merchantSignup(body, cookie);
      expect(refused.status).toBe(400);
      expect(refused.body['code']).toBe('INVALID_PHONE');
      expect(await nonceIsLive(nonce)).toBe(true);

      const fixed = await merchantSignup({ ...body, phoneNumber: '20 123 456' }, cookie);

      expect(fixed.status).toBe(200);
      expect(await usersWith(email)).toBe(1);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(1);
      expect(await nonceIsLive(nonce)).toBe(false);
    });

    it('LOCATION_ALREADY_REGISTERED keeps the nonce: the resubmit with a free place and the same token signs up', async () => {
      const takenPlace = await aTakenPlace();
      const { email, nonce, cookie, body } = await aValidSignup({
        businessInfo: businessInfo(takenPlace),
      });

      const refused = await merchantSignup(body, cookie);
      expect(refused.status).toBe(409);
      expect(refused.body['code']).toBe('LOCATION_ALREADY_REGISTERED');
      expect(await nonceIsLive(nonce)).toBe(true);

      const freePlace = freshPlaceId();
      const fixed = await merchantSignup(
        { ...body, businessInfo: businessInfo(freePlace) },
        cookie,
      );

      expect(fixed.status).toBe(200);
      expect(await usersWith(email)).toBe(1);
      expect(await establishmentsAt(freePlace)).toBe(1);
      expect(await establishmentsAt(takenPlace)).toBe(1);
      expect(await nonceIsLive(nonce)).toBe(false);
    });

    it.each([
      ['no phone', { phoneNumber: undefined }],
      ['no business', { businessInfo: undefined }],
      ['a business with no place id', { businessInfo: { ...businessInfo(), googlePlaceId: '' } }],
    ])('%s: 400 from validation, nothing written, nonce untouched', async (_label, override) => {
      const { email, nonce, cookie, body } = await aValidSignup(override);

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(400);
      expect(await usersWith(email)).toBe(0);
      expect(await nonceIsLive(nonce)).toBe(true);
    });
  });

  describe('POST /auth/google/merchant-signup: take-over of an unverified merchant', () => {
    it('takes over the account, ends its sessions and gives its PENDING establishment the new business', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const sub = freshSub();
      const { nonce, cookie } = await aNonce();
      const newPlace = freshPlaceId();
      const body = {
        idToken: googleToken({ email: pending.email, sub, nonce }),
        phoneNumber: '+216 98 765 432',
        businessInfo: { ...businessInfo(newPlace), name: 'Patisserie Nouvelle' },
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(200);
      const user = await userModel.findById(pending.id).lean();
      expect(user).toEqual(
        expect.objectContaining({
          googleId: sub,
          authProvider: 'google',
          isEmailVerified: true,
          status: UserStatus.ACTIVE,
          role: UserRole.MERCHANT,
          tokenRevocationVersion: 4,
          phoneNumber: '+21698765432',
        }),
      );
      expect(user?.password).toBeUndefined();
      expect(user?.lastTokenInvalidation).toBeInstanceOf(Date);
      expect(await usersWith(pending.email)).toBe(1);

      const establishments = await establishmentModel.find({ ownerId: pending.id }).lean();
      expect(establishments).toHaveLength(1);
      expect(String(establishments[0]?._id)).toBe(String(pending.establishmentId));
      expect(establishments[0]).toEqual(
        expect.objectContaining({
          status: EstablishmentStatus.PENDING,
          googlePlaceId: newPlace,
          name: 'Patisserie Nouvelle',
          phoneNumber: '+21698765432',
          address: expect.objectContaining({ city: 'Tunis' }),
        }),
      );
      // The token returned is issued at the bumped version.
      const tokens = (reply.body['data'] as Json)['tokens'] as Json;
      expect(tokens['accessToken']).toEqual(expect.any(String));
      // The same never-used sign-up: its events already went out at the time.
      expect(emit).not.toHaveBeenCalledWith('user.registered', expect.anything());
      expect(establishmentCreated).not.toHaveBeenCalled();
    });

    it('creates the establishment when the unverified merchant has none', async () => {
      const pending = await aPendingMerchant();
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email: pending.email, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(200);
      expect(await establishmentModel.countDocuments({ ownerId: pending.id })).toBe(1);
    });

    it("takes the owner's name from Google; the referral code the sign-up already named is kept", async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING, {
        lastName: 'Squatter',
        referredByCode: 'OLDREF1',
      });
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
          referralCode: 'NEWREF1',
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      expect(await userModel.findById(pending.id).lean()).toEqual(
        expect.objectContaining({
          firstName: 'Amel',
          lastName: 'Ben Salah',
          // Loyalty credited OLDREF1 with the sign-up's user.registered: a
          // second code would leave the stored and the credited referrer apart.
          referredByCode: 'OLDREF1',
        }),
      );
      expect((reply.body['data'] as Json)['user']).toEqual(
        expect.objectContaining({ firstName: 'Amel', lastName: 'Ben Salah' }),
      );
    });

    // Nothing issueSession can refuse may be found after the commit: the row
    // would be left ACTIVE and Google-linked with no session, and a retry
    // would answer GOOGLE_ACCOUNT_EXISTS.
    it('a locked account: 401 ACCOUNT_LOCKED before any write, the row as it was', async () => {
      const lockedUntil = new Date(Date.now() + 60 * 60 * 1000);
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING, {
        accountLockedUntil: lockedUntil,
      });
      const before = await userModel.findById(pending.id).select('+password').lean();
      const establishmentBefore = await establishmentModel.findById(pending.establishmentId).lean();
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        },
        cookie,
      );

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('ACCOUNT_LOCKED');
      expect(await userModel.findById(pending.id).select('+password').lean()).toEqual(before);
      expect(await establishmentModel.findById(pending.establishmentId).lean()).toEqual(
        establishmentBefore,
      );
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(false);
    });

    it('an owner with two establishments: 409 EMAIL_ALREADY_REGISTERED, neither touched', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const second = await establishmentModel.create({
        name: 'Second Shop',
        description: 'Establishment pending profile completion',
        ownerId: pending.id,
        type: EstablishmentType.OTHER,
        status: EstablishmentStatus.PENDING,
        googlePlaceId: freshPlaceId(),
        address: {
          street: 'Second street',
          city: 'Sfax',
          postalCode: '3000',
          country: 'Tunisia',
          coordinates: { type: 'Point', coordinates: [10.76, 34.74] },
        },
        phoneNumber: '+21674000000',
        email: pending.email,
      });
      const before = await establishmentModel.find({ ownerId: pending.id }).sort({ _id: 1 }).lean();
      const userBefore = await userModel.findById(pending.id).select('+password').lean();
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email: pending.email, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
      expect(
        await establishmentModel.find({ ownerId: pending.id }).sort({ _id: 1 }).lean(),
      ).toEqual(before);
      expect(String(before[1]?._id)).toBe(String(second._id));
      expect(await userModel.findById(pending.id).select('+password').lean()).toEqual(userBefore);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
    });

    it.each([
      [KillSwitch.GOOGLE_SIGN_IN, 'GOOGLE_SIGN_IN_UNAVAILABLE'],
      [KillSwitch.NEW_SIGNUPS, 'SIGNUPS_PAUSED'],
      [KillSwitch.GOOGLE_SIGNUP, 'GOOGLE_SIGNUP_UNAVAILABLE'],
    ])('%s off: the take-over is refused too (403 %s), the row unchanged', async (key, code) => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const before = await userModel.findById(pending.id).select('+password').lean();
      const establishmentBefore = await establishmentModel.findById(pending.establishmentId).lean();
      setSwitches({ [key]: 'false' });
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        },
        cookie,
      );

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe(code);
      expect(await userModel.findById(pending.id).select('+password').lean()).toEqual(before);
      expect(await establishmentModel.findById(pending.establishmentId).lean()).toEqual(
        establishmentBefore,
      );
    });

    it.each([EstablishmentStatus.ACTIVE, EstablishmentStatus.REJECTED])(
      'an establishment already %s: 409 EMAIL_ALREADY_REGISTERED, nothing written',
      async status => {
        const pending = await aPendingMerchant(status);
        const before = await establishmentModel.findById(pending.establishmentId).lean();
        const { nonce, cookie } = await aNonce();
        const body = {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        };

        const reply = await merchantSignup(body, cookie);

        expect(reply.status).toBe(409);
        expect(reply.body['code']).toBe('EMAIL_ALREADY_REGISTERED');
        const user = await userModel.findById(pending.id).lean();
        expect(user).toEqual(
          expect.objectContaining({
            password: 'not-a-real-hash',
            status: UserStatus.PENDING,
            isEmailVerified: false,
            tokenRevocationVersion: 3,
          }),
        );
        expect(user?.googleId).toBeUndefined();
        const after = await establishmentModel.findById(pending.establishmentId).lean();
        expect(after?.googlePlaceId).toBe(before?.googlePlaceId);
        expect(after?.status).toBe(status);
      },
    );
  });

  describe('POST /auth/google/merchant-signup: concurrency and atomicity', () => {
    /** Two submits at once, each with its own nonce, place and person. */
    const twoAtOnce = async (
      people: [{ email: string; sub: string }, { email: string; sub: string }],
    ): Promise<{ replies: Reply[]; places: [string, string] }> => {
      const places: [string, string] = [freshPlaceId(), freshPlaceId()];
      const nonces = [await aNonce(), await aNonce()];
      const replies = await Promise.all(
        people.map(async (person, i) => {
          const reply = await merchantSignup(
            {
              idToken: googleToken({ ...person, nonce: nonces[i]?.nonce ?? '' }),
              phoneNumber: '20123456',
              businessInfo: businessInfo(places[i]),
            },
            nonces[i]?.cookie,
          );
          return reply;
        }),
      );
      return { replies, places };
    };

    const outcome = (replies: Reply[]): unknown[][] =>
      replies
        .map(r => [r.status, r.status === 200 ? null : r.body['code']])
        .sort((a, b) => Number(a[0]) - Number(b[0]));

    it('one Google account, two emails, at once: one 200, one 409 GOOGLE_ACCOUNT_EXISTS, one account', async () => {
      const sub = freshSub();
      const emails = [freshEmail(), freshEmail()];

      const { replies, places } = await twoAtOnce([
        { email: emails[0] ?? '', sub },
        { email: emails[1] ?? '', sub },
      ]);

      expect(outcome(replies)).toEqual([
        [200, null],
        [409, 'GOOGLE_ACCOUNT_EXISTS'],
      ]);
      expect(await userModel.countDocuments({ googleId: sub })).toBe(1);
      expect((await establishmentsAt(places[0])) + (await establishmentsAt(places[1]))).toBe(1);
    });

    it('one email, two Google accounts, at once: one 200, one 409 EMAIL_ALREADY_REGISTERED, one account', async () => {
      const email = freshEmail();

      const { replies, places } = await twoAtOnce([
        { email, sub: freshSub() },
        { email, sub: freshSub() },
      ]);

      expect(outcome(replies)).toEqual([
        [200, null],
        [409, 'EMAIL_ALREADY_REGISTERED'],
      ]);
      expect(await usersWith(email)).toBe(1);
      const user = await userModel.findOne({ email }).lean();
      expect(await establishmentModel.countDocuments({ ownerId: user?._id })).toBe(1);
      expect((await establishmentsAt(places[0])) + (await establishmentsAt(places[1]))).toBe(1);
    });

    // The race's loser past the pre-checks: the unique index refuses the
    // write, and its keyPattern decides the answer. The pre-check is made to
    // read before the winner's commit, so the index is what answers.
    it.each([
      ['googleId', 'GOOGLE_ACCOUNT_EXISTS', 'findByGoogleId'],
      ['email', 'EMAIL_ALREADY_REGISTERED', 'findByEmail'],
    ] as const)(
      'the unique %s index refusing the write: 409 %s, nothing else written',
      async (field, code, preCheck) => {
        const email = freshEmail();
        const sub = freshSub();
        const winner = await userModel.create({
          email: field === 'email' ? email : freshEmail(),
          googleId: field === 'googleId' ? sub : freshSub(),
          firstName: 'Winner',
          role: UserRole.MERCHANT,
          status: UserStatus.ACTIVE,
          isEmailVerified: true,
          authProvider: 'google',
        });
        jest.spyOn(usersService, preCheck).mockResolvedValueOnce(null);
        const { nonce, cookie } = await aNonce();
        const body = {
          idToken: googleToken({ email, sub, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        };

        const reply = await merchantSignup(body, cookie);

        expect(reply.status).toBe(409);
        expect(reply.body['code']).toBe(code);
        expect(await userModel.countDocuments({ [field]: field === 'email' ? email : sub })).toBe(
          1,
        );
        expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
        expect(await establishmentModel.countDocuments({ ownerId: winner._id })).toBe(0);
      },
    );

    it('rolls the user back when the establishment write fails', async () => {
      jest
        .spyOn(establishmentsService, 'createFromSignup')
        .mockRejectedValueOnce(new Error('establishment write failed'));
      const { email, cookie, body } = await aValidSignup();

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBeGreaterThanOrEqual(500);
      expect(await usersWith(email)).toBe(0);
      expect(
        await establishmentsAt((body.businessInfo as { googlePlaceId: string }).googlePlaceId),
      ).toBe(0);
      expect(emit).not.toHaveBeenCalled();
    });
  });

  // ─── What the establishment schema refused inside the transaction ──────────

  /** One merchant sign-up through either route, for this email and business. */
  type Submit = (email: string, business: Json) => Promise<Reply>;
  const viaGoogle: Submit = async (email, business) => {
    const { nonce, cookie } = await aNonce();
    const reply = await merchantSignup(
      { idToken: googleToken({ email, nonce }), phoneNumber: '20123456', businessInfo: business },
      cookie,
    );
    return reply;
  };
  const viaEmail: Submit = async (email, business) => {
    const reply = await call('POST', '/auth/register', {
      email,
      password: PASSWORD,
      role: UserRole.MERCHANT,
      phoneNumber: '20123456',
      businessInfo: business,
    });
    return reply;
  };

  describe.each([
    ['POST /auth/google/merchant-signup', viaGoogle, 200],
    ['POST /auth/register', viaEmail, 201],
  ] as const)('%s: inputs the schema used to answer with a 500', (_route, submit, created) => {
    it('a plus address (Gmail +tag): signs up, the establishment stores it', async () => {
      const email = `merchant+shop-${run}-${++seq}@example.com`;
      const business = businessInfo();

      const reply = await submit(email, business);

      expect(reply.status).toBe(created);
      const establishment = await establishmentModel
        .findOne({ googlePlaceId: business.googlePlaceId })
        .lean();
      expect(establishment?.email).toBe(email);
    });

    it('an apostrophe in the address: signs up', async () => {
      const email = `o'brien-${run}-${++seq}@example.com`;
      const business = businessInfo();

      const reply = await submit(email, business);

      expect(reply.status).toBe(created);
      expect(await establishmentsAt(business.googlePlaceId)).toBe(1);
    });

    it('address components sent empty count as absent: the fallbacks are stored', async () => {
      const business = {
        ...businessInfo(),
        addressComponents: { street: '', city: '', postalCode: '', country: '' },
      };

      const reply = await submit(freshEmail(), business);

      expect(reply.status).toBe(created);
      const establishment = await establishmentModel
        .findOne({ googlePlaceId: business.googlePlaceId })
        .lean();
      expect(establishment?.address).toEqual(
        expect.objectContaining({
          street: business.formattedAddress,
          city: 'Unknown',
          postalCode: '0000',
          country: 'Tunisia',
        }),
      );
    });

    it('a name of one letter inside spaces: 400 VALIDATION_FAILED, nothing written', async () => {
      const email = freshEmail();
      const business = { ...businessInfo(), name: '   B   ' };

      const reply = await submit(email, business);

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('VALIDATION_FAILED');
      expect(await usersWith(email)).toBe(0);
      expect(await establishmentsAt(business.googlePlaceId)).toBe(0);
    });

    it('any other schema refusal in the transaction: 400 VALIDATION_FAILED, never 500, nothing written', async () => {
      const refusal = new establishmentModel({}).validateSync();
      expect(refusal?.name).toBe('ValidationError');
      jest.spyOn(establishmentsService, 'createFromSignup').mockRejectedValueOnce(refusal);
      const email = freshEmail();
      const business = businessInfo();

      const reply = await submit(email, business);

      expect(reply.status).toBe(400);
      expect(reply.body['code']).toBe('VALIDATION_FAILED');
      expect(await usersWith(email)).toBe(0);
      expect(await establishmentsAt(business.googlePlaceId)).toBe(0);
    });
  });

  // ─── A closed account still in its restore window ──────────────────────────

  describe('a closed account within its 30 days keeps its Google id', () => {
    /** Closed yesterday (UsersService.softDelete): restorable, not anonymised. */
    const aClosedGoogleAccount = async (): Promise<{
      email: string;
      sub: string;
      id: Types.ObjectId;
    }> => {
      const email = freshEmail();
      const sub = freshSub();
      const user = await userModel.create({
        email,
        googleId: sub,
        firstName: 'Closed',
        role: UserRole.CONSUMER,
        status: UserStatus.DELETED,
        deletedAt: new Date(Date.now() - 24 * 60 * 60 * 1000),
        isEmailVerified: true,
        authProvider: 'google',
      });
      return { email, sub, id: user._id };
    };

    it.each([
      ['a sign-in', false],
      ['a sign-in only (the web login page)', true],
    ])(
      '%s with that Google account: 401 ACCOUNT_INACTIVE, nothing created',
      async (_l, signInOnly) => {
        const closed = await aClosedGoogleAccount();
        const before = await userModel.findById(closed.id).lean();

        const reply = await call('POST', '/auth/google', {
          idToken: googleToken({ email: closed.email, sub: closed.sub }),
          signInOnly,
        });

        expect(reply.status).toBe(401);
        expect(reply.body['code']).toBe('ACCOUNT_INACTIVE');
        expect(await userModel.findById(closed.id).lean()).toEqual(before);
        expect(await usersWith(closed.email)).toBe(1);
      },
    );

    it('a merchant sign-up with that Google account: 401 ACCOUNT_INACTIVE, nothing written', async () => {
      const closed = await aClosedGoogleAccount();
      const before = await userModel.findById(closed.id).lean();
      const { nonce, cookie } = await aNonce();
      const body = {
        idToken: googleToken({ email: freshEmail(), sub: closed.sub, nonce }),
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
      };

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(401);
      expect(reply.body['code']).toBe('ACCOUNT_INACTIVE');
      expect(await userModel.findById(closed.id).lean()).toEqual(before);
      expect(await establishmentsAt(body.businessInfo.googlePlaceId)).toBe(0);
    });
  });

  // ─── POST /auth/register as a merchant ─────────────────────────────────────

  describe('POST /auth/register as a merchant', () => {
    const registerMerchant = async (
      overrides: Json = {},
    ): Promise<{ reply: Reply; email: string }> => {
      const email = freshEmail();
      const reply = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        role: UserRole.MERCHANT,
        phoneNumber: '20123456',
        businessInfo: businessInfo(),
        ...overrides,
      });
      return { reply, email };
    };

    it('creates the merchant and one PENDING establishment with the given phone', async () => {
      const place = freshPlaceId();
      const { reply, email } = await registerMerchant({ businessInfo: businessInfo(place) });

      expect(reply.status).toBe(201);
      const user = await userModel.findOne({ email }).lean();
      expect(user).toEqual(
        expect.objectContaining({
          role: UserRole.MERCHANT,
          status: UserStatus.PENDING,
          phoneNumber: '+21620123456',
        }),
      );
      const establishments = await establishmentModel.find({ ownerId: user?._id }).lean();
      expect(establishments).toHaveLength(1);
      expect(establishments[0]).toEqual(
        expect.objectContaining({
          status: EstablishmentStatus.PENDING,
          googlePlaceId: place,
          phoneNumber: '+21620123456',
          email,
        }),
      );
      expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['no phone', { phoneNumber: undefined }],
      ['no business', { businessInfo: undefined }],
    ])('%s: 400, nothing written', async (_label, override) => {
      const { reply, email } = await registerMerchant(override);

      expect(reply.status).toBe(400);
      expect(await usersWith(email)).toBe(0);
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('a place an approved establishment holds: 409 LOCATION_ALREADY_REGISTERED, nothing written', async () => {
      const takenPlace = await aTakenPlace();

      const { reply, email } = await registerMerchant({ businessInfo: businessInfo(takenPlace) });

      expect(reply.status).toBe(409);
      expect(reply.body['code']).toBe('LOCATION_ALREADY_REGISTERED');
      expect(await usersWith(email)).toBe(0);
      expect(await establishmentsAt(takenPlace)).toBe(1);
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('rolls the user back when the establishment write fails', async () => {
      jest
        .spyOn(establishmentsService, 'createFromSignup')
        .mockRejectedValueOnce(new Error('establishment write failed'));

      const { reply, email } = await registerMerchant();

      expect(reply.status).toBeGreaterThanOrEqual(500);
      expect(await usersWith(email)).toBe(0);
      expect(sendVerificationEmail).not.toHaveBeenCalled();
    });

    it('a consumer still registers with no phone and no establishment', async () => {
      const email = freshEmail();
      const reply = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        firstName: 'Consumer',
      });

      expect(reply.status).toBe(201);
      const user = await userModel.findOne({ email }).lean();
      expect(await establishmentModel.countDocuments({ ownerId: user?._id })).toBe(0);
    });
  });

  // ─── A business Google Maps does not list (locationSource: manual) ─────────

  describe('a manual business (locationSource: manual)', () => {
    /** Name, street, city, map pin and type: what the "not on Google Maps" form sends. */
    const manualBusiness = (overrides: Json = {}): Json => ({
      locationSource: 'manual',
      name: 'Fruits Chez Hedi',
      latitude: 35.8256,
      longitude: 10.6084,
      formattedAddress: 'Rue de la Medina 12',
      addressComponents: { city: 'Sousse', postalCode: '4000' },
      establishmentType: EstablishmentType.GROCERY_STORE,
      ...overrides,
    });
    const withoutKey = (key: string, extra: Json = {}): Json => {
      const { [key]: _dropped, ...rest } = manualBusiness(extra);
      return rest;
    };
    const registerMerchant = async (business: Json): Promise<{ reply: Reply; email: string }> => {
      const email = freshEmail();
      const reply = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        role: UserRole.MERCHANT,
        phoneNumber: '20123456',
        businessInfo: business,
      });
      return { reply, email };
    };
    const googleMerchant = async (
      business: Json,
    ): Promise<{ reply: Reply; email: string; nonce: string }> => {
      const signup = await aValidSignup({ businessInfo: business });
      const reply = await merchantSignup(signup.body, signup.cookie);
      return { reply, email: signup.email, nonce: signup.nonce };
    };
    const establishmentsOf = async (email: string) => {
      const user = await userModel.findOne({ email }).lean();
      const found = await establishmentModel.find({ ownerId: user?._id }).lean();
      return found;
    };
    const expectManualEstablishment = (stored: unknown): void => {
      expect(stored).toEqual(
        expect.objectContaining({
          locationSource: 'manual',
          status: EstablishmentStatus.PENDING,
          name: 'Fruits Chez Hedi',
          type: EstablishmentType.GROCERY_STORE,
          address: expect.objectContaining({
            street: 'Rue de la Medina 12',
            city: 'Sousse',
            postalCode: '4000',
            country: 'Tunisia',
            coordinates: { type: 'Point', coordinates: [10.6084, 35.8256] },
          }),
          phoneNumber: '+21620123456',
        }),
      );
      expect(stored).not.toHaveProperty('googlePlaceId');
    };

    it('email path: creates the merchant and a PENDING establishment marked manual, with no place id', async () => {
      const { reply, email } = await registerMerchant(manualBusiness());

      expect(reply.status).toBe(201);
      const establishments = await establishmentsOf(email);
      expect(establishments).toHaveLength(1);
      expectManualEstablishment(establishments[0]);
      expect(sendVerificationEmail).toHaveBeenCalledTimes(1);
    });

    it('Google path: creates the merchant, signs in, and the establishment is manual and PENDING', async () => {
      const { reply, email } = await googleMerchant(manualBusiness());

      expect(reply.status).toBe(200);
      expect(reply.cookies.some(c => c.startsWith('access_token='))).toBe(true);
      const establishments = await establishmentsOf(email);
      expect(establishments).toHaveLength(1);
      expectManualEstablishment(establishments[0]);
      expect(establishmentCreated).toHaveBeenCalledTimes(1);
    });

    it('a pin on the corner of the Tunisia box is accepted', async () => {
      const { reply } = await registerMerchant(manualBusiness({ latitude: 37.6, longitude: 11.7 }));

      expect(reply.status).toBe(201);
    });

    it('a manual business is not compared with the approved places (it has no place id)', async () => {
      const taken = await aTakenPlace();
      const { reply, email } = await registerMerchant(manualBusiness());

      expect(reply.status).toBe(201);
      expect(await establishmentsAt(taken)).toBe(1);
      expect(await establishmentsOf(email)).toHaveLength(1);
    });

    /**
     * Label, business, status, code, and the fields the API names in
     * `errors[]` (what the web form maps to an input): a city problem is
     * reported on `businessInfo.addressComponents`, where its rule sits.
     */
    const refusals: Array<[string, Json, number, string, string[]]> = [
      [
        'a place id sent with manual',
        manualBusiness({ googlePlaceId: 'ChIJsentanyway' }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.googlePlaceId'],
      ],
      [
        'a null place id sent with manual',
        manualBusiness({ googlePlaceId: null }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.googlePlaceId'],
      ],
      [
        'Google types sent with manual',
        manualBusiness({ types: ['bakery'] }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.types'],
      ],
      [
        'null Google types sent with manual',
        manualBusiness({ types: null }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.types'],
      ],
      [
        'no city',
        manualBusiness({ addressComponents: { postalCode: '4000' } }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.addressComponents'],
      ],
      [
        'no address components',
        withoutKey('addressComponents'),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.addressComponents'],
      ],
      [
        'a city of one letter',
        manualBusiness({ addressComponents: { city: 'S' } }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.addressComponents'],
      ],
      [
        'a city of one letter between spaces',
        manualBusiness({ addressComponents: { city: '   S   ' } }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.addressComponents'],
      ],
      [
        'a city of 101 characters',
        manualBusiness({ addressComponents: { city: 'S'.repeat(101) } }),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.addressComponents.city'],
      ],
      [
        'no business type',
        withoutKey('establishmentType'),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.establishmentType'],
      ],
      [
        'no street line',
        withoutKey('formattedAddress'),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.formattedAddress'],
      ],
      [
        'a pin in Algiers',
        manualBusiness({ latitude: 36.7538, longitude: 3.0588 }),
        400,
        'LOCATION_OUTSIDE_TUNISIA',
        [],
      ],
      [
        'a pin just north of the box',
        manualBusiness({ latitude: 37.61, longitude: 10.2 }),
        400,
        'LOCATION_OUTSIDE_TUNISIA',
        [],
      ],
      [
        'google_places with no place id',
        { ...withoutKey('locationSource'), locationSource: 'google_places' },
        400,
        'VALIDATION_FAILED',
        ['businessInfo.googlePlaceId'],
      ],
      [
        'no locationSource and no place id (read as google_places)',
        withoutKey('locationSource'),
        400,
        'VALIDATION_FAILED',
        ['businessInfo.googlePlaceId'],
      ],
      [
        'an unknown locationSource',
        manualBusiness({ locationSource: 'osm' }),
        400,
        'VALIDATION_FAILED',
        // Not manual, so read as a Places business: its place id is required too.
        ['businessInfo.googlePlaceId', 'businessInfo.locationSource'],
      ],
    ];

    /** The distinct fields a refusal names, sorted. */
    const refusedFields = (reply: Reply): string[] => {
      const errors = (reply.body['errors'] as Array<{ field: string }> | undefined) ?? [];
      return [...new Set(errors.map(error => error.field))].sort();
    };

    it.each(refusals)(
      'email path, %s: refused, nothing written',
      async (_label, business, status, code, fields) => {
        const { reply, email } = await registerMerchant(business);

        expect(reply.status).toBe(status);
        expect(reply.body['code']).toBe(code);
        expect(refusedFields(reply)).toEqual(fields);
        expect(await usersWith(email)).toBe(0);
        expect(sendVerificationEmail).not.toHaveBeenCalled();
      },
    );

    it.each(refusals)(
      'Google path, %s: refused, nothing written, the nonce kept',
      async (_label, business, status, code, fields) => {
        const { reply, email, nonce } = await googleMerchant(business);

        expect(reply.status).toBe(status);
        expect(reply.body['code']).toBe(code);
        expect(refusedFields(reply)).toEqual(fields);
        expect(await usersWith(email)).toBe(0);
        expect(await nonceIsLive(nonce)).toBe(true);
        expect(establishmentCreated).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['email', 201],
      ['Google', 200],
    ] as const)(
      '%s path: a city sent with spaces around it is checked and stored trimmed',
      async (path, status) => {
        // 100 characters once trimmed: the maximum, not over it.
        const city = `  ${'S'.repeat(100)}  `;
        const business = manualBusiness({ addressComponents: { city, postalCode: '4000' } });
        const { reply, email } =
          path === 'email' ? await registerMerchant(business) : await googleMerchant(business);

        expect(reply.status).toBe(status);
        const [stored] = await establishmentsOf(email);
        expect(stored?.address.city).toBe('S'.repeat(100));
      },
    );

    it('a Places business may still send null types (read as none)', async () => {
      const { reply } = await registerMerchant({ ...businessInfo(freshPlaceId()), types: null });

      expect(reply.status).toBe(201);
    });

    it('no locationSource with a place id: stored as before, marked google_places', async () => {
      const place = freshPlaceId();
      const { reply, email } = await registerMerchant(businessInfo(place));

      expect(reply.status).toBe(201);
      const [stored] = await establishmentsOf(email);
      expect(stored).toEqual(
        expect.objectContaining({ googlePlaceId: place, locationSource: 'google_places' }),
      );
    });

    it('an establishment stored before the field existed reads as google_places', async () => {
      const place = await aTakenPlace();
      await establishmentModel.collection.updateOne(
        { googlePlaceId: place },
        { $unset: { locationSource: '' } },
      );

      const stored = await establishmentModel.findOne({ googlePlaceId: place }).exec();

      expect((stored as unknown as { locationSource?: string } | null)?.locationSource).toBe(
        'google_places',
      );
    });

    it('a take-over with a manual business removes the place id the pending establishment had', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: manualBusiness(),
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      const stored = await establishmentModel.findById(pending.establishmentId).lean();
      expectManualEstablishment(stored);
    });

    it('a take-over with a Google place over a manual pending establishment marks it google_places', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      await establishmentModel.updateOne(
        { _id: pending.establishmentId },
        { $set: { locationSource: 'manual' }, $unset: { googlePlaceId: '' } },
      );
      const { nonce, cookie } = await aNonce();
      const place = freshPlaceId();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(place),
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      expect(await establishmentModel.findById(pending.establishmentId).lean()).toEqual(
        expect.objectContaining({ googlePlaceId: place, locationSource: 'google_places' }),
      );
    });
  });

  // ─── Take-over referral ─────────────────────────────────────────────────────

  describe('a take-over with a referral code', () => {
    const referralEvents = (): unknown[][] =>
      (emit.mock.calls as unknown[][]).filter(([name]) => name === 'user.referral-submitted');

    it('sends user.referral-submitted once, with the code, the account and its phone; no user.registered', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
          referralCode: 'FRIEND42',
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      expect(referralEvents()).toEqual([
        [
          'user.referral-submitted',
          expect.objectContaining({
            userId: String(pending.id),
            email: pending.email,
            role: UserRole.MERCHANT,
            phoneNumber: '+21620123456',
            referralCode: 'FRIEND42',
          }),
        ],
      ]);
      expect(emit).not.toHaveBeenCalledWith('user.registered', expect.anything());
    });

    it('a take-over of a sign-up that already named a code keeps that code, and sends no event', async () => {
      // Its registration already went out with FIRST1 (and loyalty credited it).
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING, {
        referredByCode: 'FIRST1',
      });
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
          referralCode: 'SECOND2',
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      const stored = await userModel.findById(pending.id).lean();
      expect(stored?.referredByCode).toBe('FIRST1');
      expect(referralEvents()).toEqual([]);
    });

    it('a take-over with no referral code sends no referral event, only its status write once committed', async () => {
      const pending = await aPendingMerchant(EstablishmentStatus.PENDING);
      const { nonce, cookie } = await aNonce();

      const reply = await merchantSignup(
        {
          idToken: googleToken({ email: pending.email, nonce }),
          phoneNumber: '20123456',
          businessInfo: businessInfo(),
        },
        cookie,
      );

      expect(reply.status).toBe(200);
      // The account is ACTIVE now: the owner hold hears it
      // (`user.status_written`), after the take-over committed.
      expect(emit.mock.calls).toEqual([
        ['user.status_written', { userId: pending.id.toHexString() }],
      ]);
    });

    it('a new merchant (no take-over) with a code goes through user.registered only', async () => {
      const { cookie, body } = await aValidSignup({ referralCode: 'FRIEND42' });

      const reply = await merchantSignup(body, cookie);

      expect(reply.status).toBe(200);
      expect(emit).toHaveBeenCalledWith(
        'user.registered',
        expect.objectContaining({ referralCode: 'FRIEND42' }),
      );
      expect(referralEvents()).toEqual([]);
    });
  });
});
