/**
 * Signed-in devices: the list, signing one device out and signing every other
 * device out - against a real MongoDB replica set and a real Redis, over HTTP,
 * through the global filter and the response envelope.
 *
 * Contract: `.claude/work/merchant-signup-followups.md`, T1 and T5.
 * - Every 2xx body is held to `packages/shared/openapi.json`
 *   (assertFetchContract). The routes had no documented body, so the apps
 *   typed them by hand and the mobile service read a shape the server never
 *   sent (`data.data`, `id`, `lastActivity`).
 * - OWASP ASVS 4.0.3 3.3.4: signing another device out, or every other one,
 *   re-authenticates first, so a stolen session cannot sign the owner out.
 *   The rule two-step setup uses: the password when the account has one
 *   (400 CURRENT_PASSWORD_INCORRECT), otherwise a sign-in less than ten
 *   minutes old (403 RECENT_SIGN_IN_REQUIRED). A refused check ends nothing.
 *   Signing out the device in hand needs none.
 *
 * The revocation itself (refresh and access tokens of an ended session stop
 * at once) is proven in access-token-revocation.integration.spec.ts.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   pnpm --filter @foodwaste/backend test:db:local src/auth/__tests__/signed-in-devices
 */

import { randomBytes, randomUUID } from 'crypto';
import type { AddressInfo } from 'net';

import { UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as argon2 from 'argon2';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';

import { assertFetchContract, type HttpMethod } from '../../../test/helpers/api-contract';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { RedisService } from '../../redis/redis.service';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersService } from '../../users/user.service';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { ACCOUNT_DELETION_REASON_MAX_LENGTH } from '../DTO/account-deletion.dto';
import {
  RefreshToken,
  RefreshTokenSchema,
  type RefreshTokenDocument,
} from '../schemas/refresh-token.schema';
import { AuthSecurityService } from '../services/auth-security.service';
import { CaptchaService } from '../services/captcha.service';
import { CsrfService } from '../services/csrf.service';
import { GoogleAuthService } from '../services/google-auth.service';
import { MerchantAccountService } from '../services/merchant-account.service';
import { MfaChallengeService } from '../services/mfa-challenge.service';
import { MfaService } from '../services/mfa.service';
import { PasswordHistoryService } from '../services/password-history.service';
import { PasswordPolicyService } from '../services/password-policy.service';
import {
  REAUTH_MAX_FAILURES,
  ReauthenticationService,
  reauthFailuresKey,
} from '../services/reauthentication.service';
import { ROTATION_REVOKE_REASON, SESSION_CONTINUING_REASONS } from '../services/session-reasons';
import { SessionRevocationService } from '../services/session-revocation.service';
import { type DeviceInfo, TokenService } from '../services/token.service';
import { JwtStrategy } from '../strategies/jwt.strategie';
import { accessTokenSignOptions } from '../utils/access-token-keys';
import { USER_PASSWORD_HASH_OPTIONS } from '../utils/password-hash';
import { RECENT_SIGN_IN_MS } from '../utils/recent-authentication';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `signed_in_devices_it_${process.pid}_${Date.now()}`;
const ENDED_SESSION_PREFIX = 'auth:ended-session:';
const ISO_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
/** Satisfies the shared password policy; contains no personal information. */
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const MINUTE_MS = 60 * 1000;
/** Routes whose 2xx bodies are held to packages/shared/openapi.json. */
const CONTRACT_PATH = /^\/auth\/(sessions(\/end-others)?|terminate-session\/[^/]+|logout-all|me)$/;

const CHROME_ON_WINDOWS =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';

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
  /** The whole envelope. */
  body: Json;
  /** The cookies the reply sets (a cleared cookie is set empty, already expired). */
  setCookies: string[];
}
interface ListedSession {
  sessionId: string;
  deviceInfo: Json;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  isCurrentSession: boolean;
}
interface Account {
  id: string;
  email: string;
}
interface Device {
  accessToken: string;
  refreshToken: string;
  sessionId: string;
}

describe('Signed-in devices: list, sign one out, sign the others out (replica set and Redis)', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  let tokenService: TokenService;
  let redisService: RedisService;
  let jwtService: JwtService;
  let configService: ConfigService;
  /** Every account made here: their re-authentication counts are cleared from Redis after the run. */
  const accountIds: string[] = [];

  let seq = 0;
  const run = randomBytes(3).toString('hex');

  const call = async (
    method: HttpMethod,
    path: string,
    options: { bearer?: string; body?: unknown } = {},
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(options.bearer !== undefined ? { authorization: `Bearer ${options.bearer}` } : {}),
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
    if (CONTRACT_PATH.test(path)) {
      await assertFetchContract(method, path, res);
    }
    const text = await res.text();
    return {
      status: res.status,
      body: text ? (JSON.parse(text) as Json) : {},
      setCookies: res.headers.getSetCookie(),
    };
  };

  /**
   * An ACTIVE, verified consumer: `password: true` a local account with
   * PASSWORD, otherwise a Google account with no password.
   */
  const anAccount = async (options: { password: boolean }): Promise<Account> => {
    const email = `signed-in-devices-${run}-${++seq}@example.com`;
    const user = await userModel.create({
      _id: new Types.ObjectId(),
      email,
      firstName: 'Amel',
      lastName: 'Ben Salah',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      ...(options.password
        ? {
            authProvider: 'local',
            password: await argon2.hash(PASSWORD, USER_PASSWORD_HASH_OPTIONS),
          }
        : { authProvider: 'google', googleId: `google-${randomBytes(8).toString('hex')}` }),
    });
    accountIds.push(user._id.toString());
    return { id: user._id.toString(), email };
  };

  /** A session opened now, as a sign-in from `device` would open it (its sign-in time is now). */
  const signIn = async (account: Account, device?: DeviceInfo): Promise<Device> => {
    const pair = await tokenService.generateTokenPair(
      account.id,
      account.email,
      UserRole.CONSUMER,
      device,
    );
    return {
      accessToken: pair.accessToken,
      refreshToken: pair.refreshToken,
      sessionId: pair.familyId,
    };
  };

  /** The session's sign-in time set `minutes` ago, or removed (a token from before authTime). */
  const signedInAgo = async (device: Device, minutes: number | 'never'): Promise<void> => {
    await refreshTokenModel.collection.updateMany(
      { familyId: device.sessionId },
      minutes === 'never'
        ? { $unset: { authTime: '' } }
        : { $set: { authTime: new Date(Date.now() - minutes * MINUTE_MS) } },
    );
  };

  const list = async (accessToken: string): Promise<ListedSession[]> => {
    const reply = await call('GET', '/auth/sessions', { bearer: accessToken });
    expect(reply.status).toBe(200);
    const data = reply.body['data'] as Json;
    expect(data['success']).toBe(true);
    return data['sessions'] as ListedSession[];
  };
  const listedIds = async (accessToken: string): Promise<string[]> => {
    const ids = (await list(accessToken)).map(s => s.sessionId).sort();
    return ids;
  };

  const signOut = async (
    caller: Device,
    target: Device | string,
    currentPassword?: string,
  ): Promise<Reply> => {
    const sessionId = typeof target === 'string' ? target : target.sessionId;
    const reply = await call('POST', `/auth/terminate-session/${sessionId}`, {
      bearer: caller.accessToken,
      body: currentPassword === undefined ? {} : { currentPassword },
    });
    return reply;
  };

  const signOutOthers = async (caller: Device, currentPassword?: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/sessions/end-others', {
      bearer: caller.accessToken,
      body: currentPassword === undefined ? {} : { currentPassword },
    });
    return reply;
  };

  const signOutAll = async (caller: Device | string, currentPassword?: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/logout-all', {
      bearer: typeof caller === 'string' ? caller : caller.accessToken,
      body: currentPassword === undefined ? {} : { currentPassword },
    });
    return reply;
  };

  const closeAccount = async (caller: Device, currentPassword?: string): Promise<Reply> => {
    const reply = await call('DELETE', '/auth/me', {
      bearer: caller.accessToken,
      body: currentPassword === undefined ? {} : { currentPassword },
    });
    return reply;
  };

  const statusOf = async (account: Account): Promise<unknown> => {
    const user = await userModel.findById(account.id).select({ status: 1 }).lean();
    return user?.status;
  };

  /**
   * The device's access token signed again without `sid`: a token from
   * before sessions were named, for the same account and version.
   */
  const withoutSessionId = (device: Device): string => {
    const {
      sid: _sid,
      exp: _exp,
      iat: _iat,
      ...claims
    } = jwtService.decode<Record<string, unknown>>(device.accessToken);
    return jwtService.sign(claims, accessTokenSignOptions(configService, '15m'));
  };

  const refresh = async (refreshToken: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/refresh', { body: { refreshToken } });
    return reply;
  };

  /** Refresh tokens of the session that could still keep it signed in. */
  const usableTokens = async (sessionId: string): Promise<number> => {
    const count = await refreshTokenModel.countDocuments({
      familyId: sessionId,
      $or: [{ isRevoked: false }, { revokedReason: { $in: SESSION_CONTINUING_REASONS } }],
    });
    return count;
  };

  const expectRefused = (reply: Reply, status: number, code: string): void => {
    expect({ status: reply.status, code: reply.body['code'] }).toEqual({ status, code });
  };

  beforeAll(async () => {
    const config = {
      NODE_ENV: 'test',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      JWT_EXPIRES_IN: '15m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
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
        ]),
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
        // Real, on a real Redis: what ending a session writes and JwtStrategy reads.
        RedisService,
        SessionRevocationService,
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        MfaChallengeService,
        { provide: MfaService, useValue: sideChannel() },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: EmailService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel() },
        { provide: AuthSecurityService, useValue: sideChannel() },
        { provide: CaptchaService, useValue: sideChannel() },
        { provide: CsrfService, useValue: sideChannel() },
        { provide: GoogleAuthService, useValue: sideChannel() },
        { provide: MerchantAccountService, useValue: sideChannel() },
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
    jwtService = moduleRef.get(JwtService);
    configService = moduleRef.get(ConfigService);
    redisService = moduleRef.get(RedisService);
    // Fail rather than pass on the in-process fallback.
    expect(redisService.isConnected()).toBe(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(async () => {
    if (redisService?.isConnected() && refreshTokenModel) {
      const families = await refreshTokenModel.distinct('familyId');
      if (families.length > 0) {
        const redis = await redisService.getClient();
        await redis.del(families.map(family => `${ENDED_SESSION_PREFIX}${String(family)}`));
      }
      if (accountIds.length > 0) {
        const redis = await redisService.getClient();
        await redis.del(accountIds.map(reauthFailuresKey));
      }
    }
    await connection?.dropDatabase();
    await app?.close();
  });

  // ─── The list ──────────────────────────────────────────────────────────────

  describe('the list', () => {
    it('lists every device with the documented fields, and marks only the one asking', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      const laptop = await signIn(account, {
        userAgent: CHROME_ON_WINDOWS,
        ipAddress: '197.0.0.10',
        deviceName: 'Office laptop',
      });

      const sessions = await list(phone.accessToken);

      expect(sessions.map(s => s.sessionId).sort()).toEqual(
        [phone.sessionId, laptop.sessionId].sort(),
      );
      const own = sessions.find(s => s.sessionId === phone.sessionId);
      const other = sessions.find(s => s.sessionId === laptop.sessionId);
      expect(own?.isCurrentSession).toBe(true);
      expect(other?.isCurrentSession).toBe(false);
      // A sign-in that recorded nothing lists an empty device: the app shows its own label.
      expect(own?.deviceInfo).toEqual({});
      expect(other?.deviceInfo).toEqual({
        deviceName: 'Office laptop',
        platform: 'Windows',
        browser: 'Chrome',
        ipAddress: '197.0.0.10',
      });
      for (const session of sessions) {
        expect(session.createdAt).toMatch(ISO_DATE_TIME);
        expect(session.lastActivityAt).toMatch(ISO_DATE_TIME);
        expect(session.expiresAt).toMatch(ISO_DATE_TIME);
        expect(Date.parse(session.expiresAt)).toBeGreaterThan(Date.now());
      }
    });

    it('an account signed in nowhere else lists only this device', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);

      const sessions = await list(phone.accessToken);

      expect(sessions).toHaveLength(1);
      expect(sessions[0]).toEqual(
        expect.objectContaining({ sessionId: phone.sessionId, isCurrentSession: true }),
      );
    });
  });

  // ─── Signing one device out ────────────────────────────────────────────────

  describe('signing one device out', () => {
    describe('a local account (re-authenticates with its password)', () => {
      it('the right password signs the other device out, with the documented body', async () => {
        const account = await anAccount({ password: true });
        const phone = await signIn(account);
        const laptop = await signIn(account);

        const reply = await signOut(phone, laptop, PASSWORD);

        expect(reply.status).toBe(200);
        expect(reply.body['data']).toEqual({ success: true });
        expect(await listedIds(phone.accessToken)).toEqual([phone.sessionId]);
        expect((await refresh(laptop.refreshToken)).status).toBe(401);
      });

      it.each([
        ['a wrong password', 'Wr0ng!Password#1'],
        ['no password', undefined],
      ])('%s is refused and signs nothing out', async (_label, password) => {
        const account = await anAccount({ password: true });
        const phone = await signIn(account);
        const laptop = await signIn(account);

        const reply = await signOut(phone, laptop, password);

        expectRefused(reply, 400, 'CURRENT_PASSWORD_INCORRECT');
        expect(await listedIds(phone.accessToken)).toEqual(
          [phone.sessionId, laptop.sessionId].sort(),
        );
        expect(await usableTokens(laptop.sessionId)).toBe(1);
      });

      it('signing out the device in hand needs no password', async () => {
        const account = await anAccount({ password: true });
        const phone = await signIn(account);
        const laptop = await signIn(account);

        const reply = await signOut(phone, phone);

        expect(reply.status).toBe(200);
        expect((await refresh(phone.refreshToken)).status).toBe(401);
        expect(await listedIds(laptop.accessToken)).toEqual([laptop.sessionId]);
      });
    });

    describe('an account without a password (re-authenticates with a recent sign-in)', () => {
      it('a sign-in under ten minutes old signs the other device out', async () => {
        const account = await anAccount({ password: false });
        const phone = await signIn(account);
        const laptop = await signIn(account);
        await signedInAgo(phone, 9);

        const reply = await signOut(phone, laptop);

        expect(reply.status).toBe(200);
        expect(await listedIds(phone.accessToken)).toEqual([phone.sessionId]);
      });

      it.each([
        ['ten minutes old', RECENT_SIGN_IN_MS / MINUTE_MS],
        ['older', 60],
        ['unknown (a token from before sign-in times)', 'never' as const],
      ])('a sign-in %s is refused and signs nothing out', async (_label, age) => {
        const account = await anAccount({ password: false });
        const phone = await signIn(account);
        const laptop = await signIn(account);
        await signedInAgo(phone, age);

        const reply = await signOut(phone, laptop);

        expectRefused(reply, 403, 'RECENT_SIGN_IN_REQUIRED');
        expect(await usableTokens(laptop.sessionId)).toBe(1);
        expect(await listedIds(phone.accessToken)).toEqual(
          [phone.sessionId, laptop.sessionId].sort(),
        );
      });

      it('an old sign-in still signs out the device in hand', async () => {
        const account = await anAccount({ password: false });
        const phone = await signIn(account);
        await signedInAgo(phone, 60);

        const reply = await signOut(phone, phone);

        expect(reply.status).toBe(200);
        expect((await refresh(phone.refreshToken)).status).toBe(401);
      });
    });

    it('a session already gone answers 403 SESSION_NOT_FOUND before any re-authentication', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      expect((await signOut(phone, laptop, PASSWORD)).status).toBe(200);

      for (const sessionId of [laptop.sessionId, randomUUID()]) {
        // No password: the answer is still "not found", not a password refusal.
        expectRefused(await signOut(phone, sessionId), 403, 'SESSION_NOT_FOUND');
      }
      expect(await listedIds(phone.accessToken)).toEqual([phone.sessionId]);
    });
  });

  // ─── Signing every other device out ────────────────────────────────────────

  describe('signing every other device out', () => {
    it('ends every other session, a refresh in its grace period too, and keeps this one', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      const tablet = await signIn(account);
      // The laptop refreshed: its first token is revoked by rotation, still in
      // its grace period, and a second one is live.
      const refreshed = await refresh(laptop.refreshToken);
      expect(refreshed.status).toBe(200);
      const laptopNow = ((refreshed.body['data'] as Json)['tokens'] as Json)[
        'refreshToken'
      ] as string;
      expect(await usableTokens(laptop.sessionId)).toBe(2);

      const reply = await signOutOthers(phone, PASSWORD);

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ endedCount: 2 });
      expect(await usableTokens(laptop.sessionId)).toBe(0);
      expect(await usableTokens(tablet.sessionId)).toBe(0);
      expect((await refresh(laptop.refreshToken)).status).toBe(401);
      expect((await refresh(laptopNow)).status).toBe(401);
      expect((await refresh(tablet.refreshToken)).status).toBe(401);
      expectRefused(
        await call('GET', '/auth/sessions', { bearer: tablet.accessToken }),
        401,
        'SESSION_EXPIRED',
      );
      // This device stays signed in.
      expect(await listedIds(phone.accessToken)).toEqual([phone.sessionId]);
      expect(await usableTokens(phone.sessionId)).toBe(1);
      expect((await refresh(phone.refreshToken)).status).toBe(200);
    });

    it('with no other device it ends nothing and says so', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);

      const reply = await signOutOthers(phone, PASSWORD);

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ endedCount: 0 });
      expect(await listedIds(phone.accessToken)).toEqual([phone.sessionId]);
    });

    it('an account without a password and a recent sign-in needs no password', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      const laptop = await signIn(account);

      const reply = await signOutOthers(phone);

      expect(reply.body['data']).toEqual({ endedCount: 1 });
      expect(await usableTokens(laptop.sessionId)).toBe(0);
    });

    it.each([
      [
        'a wrong password',
        { password: true },
        'Wr0ng!Password#1',
        400,
        'CURRENT_PASSWORD_INCORRECT',
      ],
      ['no password', { password: true }, undefined, 400, 'CURRENT_PASSWORD_INCORRECT'],
      ['an old sign-in', { password: false }, undefined, 403, 'RECENT_SIGN_IN_REQUIRED'],
      ['an unknown sign-in time', { password: false }, undefined, 403, 'RECENT_SIGN_IN_REQUIRED'],
    ] as const)('%s is refused and ends nothing', async (label, kind, password, status, code) => {
      const account = await anAccount(kind);
      const phone = await signIn(account);
      const laptop = await signIn(account);
      if (!kind.password) {
        await signedInAgo(phone, label === 'an old sign-in' ? 11 : 'never');
      }

      const reply = await signOutOthers(phone, password);

      expectRefused(reply, status, code);
      expect(await usableTokens(laptop.sessionId)).toBe(1);
      expect((await refresh(laptop.refreshToken)).status).toBe(200);
    });

    it('a revocation that could not be stored answers 500, never a success', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      await signIn(account);
      jest
        .spyOn(refreshTokenModel, 'updateMany')
        .mockRejectedValueOnce(new Error('primary stepped down'));

      const reply = await signOutOthers(phone, PASSWORD);

      expectRefused(reply, 500, 'INTERNAL_ERROR');
    });
  });
  // ─── The caller's own session (E1, E2, E3) ─────────────────────────────────

  describe('the session the access token names', () => {
    it('a token that names no session cannot list, sign itself out or sign all out: 401 SESSION_EXPIRED, nothing ended', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      const legacy = withoutSessionId(phone);

      expectRefused(
        await call('GET', '/auth/sessions', { bearer: legacy }),
        401,
        'SESSION_EXPIRED',
      );
      expectRefused(
        await call('POST', `/auth/terminate-session/${phone.sessionId}`, {
          bearer: legacy,
          body: { currentPassword: PASSWORD },
        }),
        401,
        'SESSION_EXPIRED',
      );
      expectRefused(await signOutAll(legacy, PASSWORD), 401, 'SESSION_EXPIRED');

      expect(await usableTokens(phone.sessionId)).toBe(1);
      expect(await usableTokens(laptop.sessionId)).toBe(1);
    });

    it('a session inside a refresh (its old token rotated, the new one not stored yet) still reads its sign-in time', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      expect((await refresh(phone.refreshToken)).status).toBe(200);
      // The instant between revoking the old token and storing the new one.
      await refreshTokenModel.deleteMany({ familyId: phone.sessionId, isRevoked: false });

      const reply = await signOut(phone, laptop);

      expect(reply.status).toBe(200);
      expect(await usableTokens(laptop.sessionId)).toBe(0);
    });

    it('a rotated token past its grace period is not a sign-in time: 403 RECENT_SIGN_IN_REQUIRED', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      expect((await refresh(phone.refreshToken)).status).toBe(200);
      await refreshTokenModel.deleteMany({ familyId: phone.sessionId, isRevoked: false });
      await refreshTokenModel.collection.updateMany(
        { familyId: phone.sessionId },
        { $set: { revokedAt: new Date(Date.now() - 5 * MINUTE_MS) } },
      );

      expectRefused(await signOut(phone, laptop), 403, 'RECENT_SIGN_IN_REQUIRED');
      expect(await usableTokens(laptop.sessionId)).toBe(1);
    });

    it('endedCount counts only the sessions the list showed', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      const expired = await signIn(account);
      const rotatedLongAgo = await signIn(account);
      const belowVersion = await signIn(account);
      await refreshTokenModel.collection.updateMany(
        { familyId: expired.sessionId },
        { $set: { expiresAt: new Date(Date.now() - MINUTE_MS) } },
      );
      await refreshTokenModel.collection.updateMany(
        { familyId: rotatedLongAgo.sessionId },
        {
          $set: {
            isRevoked: true,
            revokedReason: ROTATION_REVOKE_REASON,
            revokedAt: new Date(Date.now() - 120 * MINUTE_MS),
          },
        },
      );
      await refreshTokenModel.collection.updateMany(
        { familyId: belowVersion.sessionId },
        { $set: { tokenVersion: -1 } },
      );
      expect(await listedIds(phone.accessToken)).toEqual(
        [phone.sessionId, laptop.sessionId].sort(),
      );

      const reply = await signOutOthers(phone, PASSWORD);

      expect(reply.body['data']).toEqual({ endedCount: 1 });
      // The hidden ones are ended all the same.
      for (const hidden of [expired, rotatedLongAgo, belowVersion]) {
        expect(await usableTokens(hidden.sessionId)).toBe(0);
      }
    });
  });

  // ─── Signing every device out (V8) ─────────────────────────────────────────

  describe('signing every device out, this one too', () => {
    it('a local account with its password: every session ends, cookies cleared, documented body', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);

      const reply = await signOutAll(phone, PASSWORD);

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ success: true });
      expect(reply.setCookies.length).toBeGreaterThan(0);
      expect((await refresh(phone.refreshToken)).status).toBe(401);
      expect((await refresh(laptop.refreshToken)).status).toBe(401);
    });

    it.each([
      [
        'a wrong password',
        { password: true },
        'Wr0ng!Password#1',
        400,
        'CURRENT_PASSWORD_INCORRECT',
      ],
      ['no password', { password: true }, undefined, 400, 'CURRENT_PASSWORD_INCORRECT'],
      ['an old sign-in', { password: false }, undefined, 403, 'RECENT_SIGN_IN_REQUIRED'],
    ] as const)(
      '%s is refused: nothing ends and no cookie is cleared',
      async (label, kind, password, status, code) => {
        const account = await anAccount(kind);
        const phone = await signIn(account);
        const laptop = await signIn(account);
        if (label === 'an old sign-in') {
          await signedInAgo(phone, 11);
        }

        const reply = await signOutAll(phone, password);

        expectRefused(reply, status, code);
        expect(reply.setCookies).toEqual([]);
        expect(await usableTokens(phone.sessionId)).toBe(1);
        expect(await usableTokens(laptop.sessionId)).toBe(1);
        expect(await listedIds(phone.accessToken)).toEqual(
          [phone.sessionId, laptop.sessionId].sort(),
        );
      },
    );

    it('an account without a password and a recent sign-in needs none', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      const laptop = await signIn(account);

      const reply = await signOutAll(phone);

      expect(reply.status).toBe(200);
      expect((await refresh(laptop.refreshToken)).status).toBe(401);
      expect((await refresh(phone.refreshToken)).status).toBe(401);
    });
  });

  // ─── Closing the account (T8) ──────────────────────────────────────────────

  describe('closing the account', () => {
    it('a local account with its password: closed, every session ended, cookies cleared', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);

      const reply = await closeAccount(phone, PASSWORD);

      expect(reply.status).toBe(200);
      expect(reply.body['data']).toEqual({ success: true });
      expect(reply.setCookies.length).toBeGreaterThan(0);
      expect(await statusOf(account)).toBe(UserStatus.DELETED);
      // A closed account cannot refresh: 403 ACCOUNT_INACTIVE.
      expect((await refresh(laptop.refreshToken)).status).toBe(403);
    });

    it('an account without a password and a recent sign-in needs none', async () => {
      const account = await anAccount({ password: false });
      const phone = await signIn(account);
      await signedInAgo(phone, 9);

      const reply = await closeAccount(phone);

      expect(reply.status).toBe(200);
      expect(await statusOf(account)).toBe(UserStatus.DELETED);
    });

    it.each([
      [
        'a wrong password',
        { password: true },
        'Wr0ng!Password#1',
        400,
        'CURRENT_PASSWORD_INCORRECT',
      ],
      ['no password', { password: true }, undefined, 400, 'CURRENT_PASSWORD_INCORRECT'],
      ['an old sign-in', { password: false }, undefined, 403, 'RECENT_SIGN_IN_REQUIRED'],
      ['an unknown sign-in time', { password: false }, undefined, 403, 'RECENT_SIGN_IN_REQUIRED'],
    ] as const)(
      '%s is refused: the account stays ACTIVE, its sessions alive, no cookie cleared',
      async (label, kind, password, status, code) => {
        const account = await anAccount(kind);
        const phone = await signIn(account);
        const laptop = await signIn(account);
        if (!kind.password) {
          await signedInAgo(phone, label === 'an old sign-in' ? 11 : 'never');
        }

        const reply = await closeAccount(phone, password);

        expectRefused(reply, status, code);
        expect(reply.setCookies).toEqual([]);
        expect(await statusOf(account)).toBe(UserStatus.ACTIVE);
        expect((await refresh(laptop.refreshToken)).status).toBe(200);
        expect(await usableTokens(phone.sessionId)).toBe(1);
      },
    );

    it('a reason one character over the limit is refused before anything is checked', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);

      const reply = await call('DELETE', '/auth/me', {
        bearer: phone.accessToken,
        body: {
          currentPassword: PASSWORD,
          reason: 'x'.repeat(ACCOUNT_DELETION_REASON_MAX_LENGTH + 1),
        },
      });

      expect(reply.status).toBe(400);
      expect(await statusOf(account)).toBe(UserStatus.ACTIVE);
    });

    it('a reason exactly at the limit is kept, and the account is closed', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);

      const reply = await call('DELETE', '/auth/me', {
        bearer: phone.accessToken,
        body: { currentPassword: PASSWORD, reason: 'x'.repeat(ACCOUNT_DELETION_REASON_MAX_LENGTH) },
      });

      expect(reply.status).toBe(200);
      expect(await statusOf(account)).toBe(UserStatus.DELETED);
    });
  });

  // ─── No body at all (the body is optional on every route that asks for a password) ──

  describe('a request with no body: read as no password, never a validation error', () => {
    /** The route, sent with no body, with or without a JSON content type. */
    const sendBare = async (
      method: HttpMethod,
      path: string,
      bearer: string,
      contentType: boolean,
    ): Promise<Reply> => {
      const res = await fetch(`${baseUrl}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${bearer}`,
          ...(contentType ? { 'content-type': 'application/json' } : {}),
        },
      });
      const text = await res.text();
      return {
        status: res.status,
        body: text ? (JSON.parse(text) as Json) : {},
        setCookies: res.headers.getSetCookie(),
      };
    };

    const routes: Array<[string, HttpMethod, (phone: Device, laptop: Device) => string]> = [
      [
        'signing one device out',
        'POST',
        (_phone, laptop) => `/auth/terminate-session/${laptop.sessionId}`,
      ],
      ['signing the others out', 'POST', () => '/auth/sessions/end-others'],
      ['signing every device out', 'POST', () => '/auth/logout-all'],
      ['closing the account', 'DELETE', () => '/auth/me'],
    ];

    describe.each([
      ['a JSON content type', true],
      ['no content type', false],
    ])('with %s', (_label, contentType) => {
      it.each(routes)(
        '%s: an account without a password and a recent sign-in goes ahead',
        async (_route, method, pathOf) => {
          const account = await anAccount({ password: false });
          const phone = await signIn(account);
          const laptop = await signIn(account);
          await signedInAgo(phone, 9);

          const reply = await sendBare(
            method,
            pathOf(phone, laptop),
            phone.accessToken,
            contentType,
          );

          expect(reply.status).toBe(200);
        },
      );

      it.each(routes)(
        '%s: an account with a password is asked for it (400 CURRENT_PASSWORD_INCORRECT), nothing ended',
        async (_route, method, pathOf) => {
          const account = await anAccount({ password: true });
          const phone = await signIn(account);
          const laptop = await signIn(account);

          const reply = await sendBare(
            method,
            pathOf(phone, laptop),
            phone.accessToken,
            contentType,
          );

          expectRefused(reply, 400, 'CURRENT_PASSWORD_INCORRECT');
          expect(await usableTokens(laptop.sessionId)).toBe(1);
          expect(await statusOf(account)).toBe(UserStatus.ACTIVE);
        },
      );
    });
  });

  // ─── Wrong passwords, per account (E5) ─────────────────────────────────────

  describe('wrong passwords count per account, on every route that asks for one', () => {
    const failuresOf = async (account: Account): Promise<string | null> => {
      const redis = await redisService.getClient();
      const count = await redis.get(reauthFailuresKey(account.id));
      return count;
    };

    it('ten wrong passwords lock every route, even for the right one; another account is unaffected', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      const routes: ReadonlyArray<(password: string) => Promise<Reply>> = [
        async password => {
          const reply = await signOut(phone, laptop, password);
          return reply;
        },
        async password => {
          const reply = await signOutOthers(phone, password);
          return reply;
        },
        async password => {
          const reply = await signOutAll(phone, password);
          return reply;
        },
        async password => {
          const reply = await closeAccount(phone, password);
          return reply;
        },
      ];
      for (let i = 0; i < REAUTH_MAX_FAILURES; i += 1) {
        for (const route of routes.slice(i % routes.length, (i % routes.length) + 1)) {
          expectRefused(await route(`Wr0ng!Password#${i}`), 400, 'CURRENT_PASSWORD_INCORRECT');
        }
      }

      for (const route of routes) {
        expectRefused(await route(PASSWORD), 429, 'REAUTH_TEMPORARILY_LOCKED');
      }
      expect(await usableTokens(laptop.sessionId)).toBe(1);
      expect(await usableTokens(phone.sessionId)).toBe(1);
      expect(await statusOf(account)).toBe(UserStatus.ACTIVE);

      const other = await anAccount({ password: true });
      const otherPhone = await signIn(other);
      const otherLaptop = await signIn(other);
      expect((await signOut(otherPhone, otherLaptop, PASSWORD)).status).toBe(200);
    });

    it('a right password clears the count', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      await signIn(account);
      for (let i = 0; i < REAUTH_MAX_FAILURES - 1; i += 1) {
        expectRefused(
          await signOutOthers(phone, 'Wr0ng!Password#1'),
          400,
          'CURRENT_PASSWORD_INCORRECT',
        );
      }
      expect(await failuresOf(account)).toBe(String(REAUTH_MAX_FAILURES - 1));

      expect((await signOutOthers(phone, PASSWORD)).status).toBe(200);

      expect(await failuresOf(account)).toBeNull();
    });

    it('no password at all is not a guess, nor a password sent for an account without one', async () => {
      const local = await anAccount({ password: true });
      const localPhone = await signIn(local);
      const social = await anAccount({ password: false });
      const socialPhone = await signIn(social);
      await signedInAgo(socialPhone, 60);

      for (let i = 0; i <= REAUTH_MAX_FAILURES; i += 1) {
        expectRefused(await signOutOthers(localPhone), 400, 'CURRENT_PASSWORD_INCORRECT');
        expectRefused(
          await signOutOthers(socialPhone, 'Wr0ng!Password#1'),
          403,
          'RECENT_SIGN_IN_REQUIRED',
        );
      }

      expect(await failuresOf(local)).toBeNull();
      expect(await failuresOf(social)).toBeNull();
      expect((await signOutOthers(localPhone, PASSWORD)).status).toBe(200);
    });

    it('Redis down: 503 SERVICE_UNAVAILABLE on every route, nothing ended, never a pass', async () => {
      const account = await anAccount({ password: true });
      const phone = await signIn(account);
      const laptop = await signIn(account);
      jest.spyOn(redisService, 'getClient').mockRejectedValue(new Error('Redis is down'));

      const replies = [
        await signOut(phone, laptop, PASSWORD),
        await signOutOthers(phone, PASSWORD),
        await signOutAll(phone, PASSWORD),
        await closeAccount(phone, PASSWORD),
      ];

      jest.restoreAllMocks();
      for (const reply of replies) {
        expectRefused(reply, 503, 'SERVICE_UNAVAILABLE');
      }
      expect(await usableTokens(laptop.sessionId)).toBe(1);
      expect(await usableTokens(phone.sessionId)).toBe(1);
      expect(await statusOf(account)).toBe(UserStatus.ACTIVE);
    });
  });
});
