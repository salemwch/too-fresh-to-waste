/**
 * Who may choose a user's role - against a real MongoDB replica set, over HTTP.
 *
 * Public registration (`POST /auth/register`, `POST /users`) and profile
 * self-service (`PATCH /users/profile`) used to accept `role` from the request
 * body. `POST /users` and `PATCH /users/profile` accepted any `UserRole`;
 * `POST /auth/register` refused only `admin`, so `moderator`, `driver` and
 * `location_manager` could be self-assigned. A caller could register as an
 * administrator, have a verification email sent, verify, and act as an admin;
 * or promote their own account through the profile endpoint and pick the new
 * role up at the next refresh (refresh re-reads the role from the database).
 *
 * The contract now: public registration accepts `consumer` (the default) or
 * `merchant`, and self-service accepts no role, status or verification flag at
 * all. Privileged roles are granted only by authorised server-side workflows:
 * the admin bootstrap (`seeds/seed-admin.ts`), admin user management, team
 * invitations, driver onboarding and organisation invitations.
 *
 * The whole pipeline is real: the global ValidationPipe, AuthController,
 * UsersController, AuthService, UsersService, TokenService, JwtStrategy,
 * JwtAuthGuard and RolesGuard, writing to MongoDB. Only side channels are
 * stubbed (email capture, SMS, events, captcha, file storage). The
 * ended-session list is real but has no Redis here, so it runs on its
 * in-process copy; sign-out is covered with Redis in
 * auth/__tests__/access-token-revocation.integration.spec.ts.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { randomBytes } from 'crypto';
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
import cookieParser from 'cookie-parser';
import { LoginTicket, OAuth2Client } from 'google-auth-library';
import { Connection, Model } from 'mongoose';

import {
  AdminAuditLog,
  AdminAuditLogSchema,
  type AdminAuditLogDocument,
} from '../../admin/schemas/admin-audit-log.schema';
import { AdminAuditService } from '../../admin/services/admin-audit.service';
import { UserStatusController } from '../../admin/controllers/user-status.controller';
import { UserManagementService } from '../../admin/services/user-management.service';
import { AdminUserEventsListener } from '../../auth/listeners/admin-user-events.listener';
import { DefaultBagListingService } from '../../availability/default-bag-listing.service';
import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { AuthController } from '../../auth/auth.controller';
import { AuthService } from '../../auth/auth.service';
import {
  RefreshToken,
  RefreshTokenSchema,
  type RefreshTokenDocument,
} from '../../auth/schemas/refresh-token.schema';
import { AuthSecurityService } from '../../auth/services/auth-security.service';
import { CaptchaService } from '../../auth/services/captcha.service';
import { CsrfService } from '../../auth/services/csrf.service';
import { GoogleAuthService } from '../../auth/services/google-auth.service';
import { GoogleNonceService } from '../../auth/services/google-nonce.service';
import { MerchantAccountService } from '../../auth/services/merchant-account.service';
import { MfaChallengeService } from '../../auth/services/mfa-challenge.service';
import { MfaService } from '../../auth/services/mfa.service';
import { PasswordHistoryService } from '../../auth/services/password-history.service';
import { PasswordPolicyService } from '../../auth/services/password-policy.service';
import { SessionRevocationService } from '../../auth/services/session-revocation.service';
import { TokenService } from '../../auth/services/token.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategie';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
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
import { RedisService } from '../../redis/redis.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import type { CreateUserDto } from '../DTO/create-user.dto';
import { User, UserSchema, type UserDocument } from '../schemas/user.schema';
import { UsersController } from '../user.controller';
import { UsersService } from '../user.service';
import { ReauthenticationService } from '../../auth/services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `role_assignment_it_${process.pid}_${Date.now()}`;

/** Satisfies the shared password policy; contains no personal information. */
const PASSWORD = 'Kq7@vW2!mZp9$Lx';

const PRIVILEGED_ROLES = [
  UserRole.ADMIN,
  UserRole.MODERATOR,
  UserRole.DRIVER,
  UserRole.LOCATION_MANAGER,
] as const;

/** Role values that are not a valid role at all, in shapes a client could send. */
const MALFORMED_ROLES: unknown[] = ['superuser', 'ADMIN', ' admin', ['admin'], { $eq: 'admin' }, 7];

/**
 * Stub for a collaborator outside the role path: every method is a no-op mock,
 * except the plain functions in `overrides`, which survive Jest's mock resets.
 */
function sideChannel<T>(overrides: Record<PropertyKey, unknown> = {}): T {
  const fns = new Map<PropertyKey, jest.Mock>();
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, prop) => {
      // Never look like a promise or a lifecycle hook to Nest.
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
}

describe('Role assignment - public registration and self-service cannot grant privileges', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let refreshTokenModel: Model<RefreshTokenDocument>;
  let auditLogModel: Model<AdminAuditLogDocument>;
  let usersService: UsersService;
  let authService: AuthService;
  let tokenService: TokenService;
  let usersController: UsersController;
  let listener: AdminUserEventsListener;

  /** Verification tokens captured from the outgoing email, by address. */
  const mailed = new Map<string, string>();
  const emailService = {
    sendVerificationEmail: jest.fn(async (user: { email: string }, token: string) => {
      mailed.set(user.email, token);
      const sent = await Promise.resolve(true);
      return sent;
    }),
    // Google sign-in notifies the owner when it links an existing verified account.
    sendGoogleLinkedEmail: jest.fn(async () => {
      const sent = await Promise.resolve(true);
      return sent;
    }),
    // The welcome, once an account becomes usable (`sendWelcomeInBackground`).
    sendWelcomeEmail: jest.fn(async (_user: { email: string }) => {
      const sent = await Promise.resolve(true);
      return sent;
    }),
  };

  /** How many welcomes went to `email`, after the background send had time to run. */
  const welcomesTo = async (email: string): Promise<number> => {
    await new Promise(resolve => setTimeout(resolve, 300));
    return emailService.sendWelcomeEmail.mock.calls.filter(([user]) => user.email === email).length;
  };

  let seq = 0;
  const freshEmail = (): string => `role-it-${process.pid}-${Date.now()}-${++seq}@example.test`;

  const call = async (
    method: string,
    path: string,
    body?: unknown,
    accessToken?: string,
  ): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        'content-type': 'application/json',
        ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    const parsed = text ? (JSON.parse(text) as Json) : {};
    return { status: res.status, body: parsed };
  };

  const stored = async (email: string) => {
    const doc = await userModel.findOne({ email }).lean().exec();
    return doc;
  };

  const register = async (extra: Json): Promise<Reply & { email: string }> => {
    const email = freshEmail();
    const reply = await call('POST', '/auth/register', {
      email,
      password: PASSWORD,
      firstName: 'Role',
      lastName: 'Tester',
      ...extra,
    });
    return { ...reply, email };
  };

  const createViaUsers = async (extra: Json): Promise<Reply & { email: string }> => {
    const email = freshEmail();
    const reply = await call('POST', '/users', {
      email,
      password: PASSWORD,
      firstName: 'Role',
      lastName: 'Tester',
      ...extra,
    });
    return { ...reply, email };
  };

  /**
   * The verification email captured for an address. Resending sends it in the
   * background (`sendAuthEmailInBackground`), after the HTTP reply, so this
   * waits up to `ms` for it. `undefined` means none was sent in that window.
   */
  const mailFor = async (email: string, ms = 2_000): Promise<string | undefined> => {
    const deadline = Date.now() + ms;
    while (!mailed.has(email) && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    return mailed.get(email);
  };

  /** Completes email verification exactly as the emailed link does. */
  const verify = async (email: string): Promise<{ accessToken: string; refreshToken: string }> => {
    const token = await mailFor(email);
    if (token === undefined) {
      throw new Error(`no verification email was sent to ${email}`);
    }
    const reply = await call('POST', '/auth/verify-email', { token });
    expect(reply.status).toBe(200);
    const tokens = reply.body['tokens'] as { accessToken: string; refreshToken: string };
    return tokens;
  };

  /** An ordinary, verified, active consumer - the target of admin-only operations. */
  const aConsumer = async (): Promise<{ id: string; email: string }> => {
    const { status, email } = await register({});
    expect(status).toBe(201);
    await verify(email);
    const doc = await stored(email);
    return { id: String(doc?._id), email };
  };

  /** The legitimate bootstrap path: seeds/seed-admin.ts calls usersService.create with ADMIN. */
  const bootstrapAdmin = async (): Promise<{ id: string; accessToken: string }> => {
    const email = freshEmail();
    const admin = await usersService.create({
      email,
      password: PASSWORD,
      firstName: 'Bootstrap',
      lastName: 'Admin',
      role: UserRole.ADMIN,
    });
    await usersService.verifyEmail(admin._id.toString());
    const pair = await tokenService.generateTokenPair(admin._id.toString(), email, UserRole.ADMIN);
    return { id: admin._id.toString(), accessToken: pair.accessToken };
  };

  beforeAll(async () => {
    const config = {
      NODE_ENV: 'test',
      JWT_SECRET: randomBytes(32).toString('hex'),
      JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
      // Not the 15-minute fallback, so a hardcoded 900 cannot pass for it.
      JWT_EXPIRES_IN: '20m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
      GOOGLE_CLIENT_ID: 'role-assignment-it.apps.googleusercontent.com',
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
        MongooseModule.forRoot(MONGO_URI, { dbName: DB_NAME }),
        MongooseModule.forFeature([
          { name: User.name, schema: UserSchema },
          { name: RefreshToken.name, schema: RefreshTokenSchema },
          { name: Establishment.name, schema: EstablishmentSchema },
          { name: AdminAuditLog.name, schema: AdminAuditLogSchema },
        ]),
        // A merchant sign-up writes its establishment (EstablishmentsService emits).
        EventEmitterModule.forRoot(),
        PassportModule,
        JwtModule.register({ secret: config.JWT_SECRET }),
        // Rate limits are not under test; every route keeps its guards.
        ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 1 }], skipIf: () => true }),
      ],
      controllers: [AuthController, UsersController, UserStatusController],
      providers: [
        AuthService,
        ReauthenticationService,
        UsersService,
        TokenService,
        JwtStrategy,
        SessionRevocationService,
        {
          provide: RedisService,
          // A Redis that is never up: no reconnection will ever be reported.
          useValue: { isConnected: () => false, onReconnect: () => () => undefined },
        },
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        { provide: EmailService, useValue: emailService },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        // Real: a status change is audited, and its events end the account's sessions.
        EventBusService,
        UserManagementService,
        // Read only by the order statistics, which no test here reaches.
        { provide: getModelToken('Order'), useValue: {} },
        AdminAuditService,
        AdminUserEventsListener,
        {
          provide: AuthSecurityService,
          // Login reads the attempt-limit verdict; the limit is not under test here.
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
        // Real: its account decision tree is under test. Only Google's own
        // ID-token check is replaced, per test, through googleVouchesFor().
        GoogleAuthService,
        GoogleNonceService,
        MerchantAccountService,
        EstablishmentsService,
        { provide: StorePageRevalidationService, useValue: storePageRevalidationStub() },
        { provide: DefaultBagListingService, useValue: defaultBagListingStub() },
        {
          provide: CacheService,
          useValue: sideChannel({
            getOrSet: async (_key: string, factory: () => Promise<unknown>) => {
              const value = await factory();
              return value;
            },
          }),
        },
        { provide: SupabaseStorageService, useValue: sideChannel() },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    // As main.ts does: the session cookie set by sign-in routes is signed.
    app.use(cookieParser(randomBytes(32).toString('hex')));
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    refreshTokenModel = moduleRef.get<Model<RefreshTokenDocument>>(
      getModelToken(RefreshToken.name),
    );
    auditLogModel = moduleRef.get<Model<AdminAuditLogDocument>>(getModelToken(AdminAuditLog.name));
    listener = moduleRef.get(AdminUserEventsListener);
    usersService = moduleRef.get(UsersService);
    authService = moduleRef.get(AuthService);
    tokenService = moduleRef.get(TokenService);
    usersController = moduleRef.get(UsersController);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await app?.close();
  });

  // ─── POST /auth/register ────────────────────────────────────────────────────

  describe('POST /auth/register', () => {
    it.each(PRIVILEGED_ROLES)('refuses role %s and creates no account', async role => {
      const { status, email } = await register({ role });

      expect(status).toBe(400);
      expect(await userModel.countDocuments({ email })).toBe(0);
      expect(mailed.has(email)).toBe(false);
    });

    it.each(MALFORMED_ROLES)('refuses the malformed role %p and creates no account', async role => {
      const { status, email } = await register({ role });

      expect(status).toBe(400);
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it.each([{ status: UserStatus.ACTIVE }, { isEmailVerified: true }, { isAdmin: true }])(
      'refuses the unexpected field %p and creates no account',
      async extra => {
        const { status, email } = await register(extra);

        expect(status).toBe(400);
        expect(await userModel.countDocuments({ email })).toBe(0);
      },
    );

    it('stores consumer when no role is sent (released mobile and web consumer signup)', async () => {
      const { status, email } = await register({});

      expect(status).toBe(201);
      expect((await stored(email))?.role).toBe(UserRole.CONSUMER);
    });

    it('stores consumer when consumer is sent explicitly (mobile sends it)', async () => {
      const { status, email } = await register({ role: UserRole.CONSUMER });

      expect(status).toBe(201);
      expect((await stored(email))?.role).toBe(UserRole.CONSUMER);
    });

    it('stores a consumer who gives only a first name (mobile sign-up since 2026-10-17)', async () => {
      // The DTO and UsersService.create both used to require a last name for
      // every non-merchant; relaxing only the DTO still refused this request.
      const email = freshEmail();
      const { status } = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        firstName: 'Salma',
        role: UserRole.CONSUMER,
      });

      expect(status).toBe(201);
      const doc = await stored(email);
      expect(doc?.role).toBe(UserRole.CONSUMER);
      expect(doc?.firstName).toBe('Salma');
      expect(doc?.lastName ?? '').toBe('');
    });

    it('still checks a last name that is sent, and creates no account when it fails', async () => {
      const email = freshEmail();
      const { status } = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        firstName: 'Salma',
        lastName: 'B',
      });

      expect(status).toBe(400);
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it('stores merchant for the web merchant signup, which needs no personal names', async () => {
      const email = freshEmail();
      const { status } = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        role: UserRole.MERCHANT,
        // A merchant brings its business and a phone (merchant-signup.integration.spec.ts).
        phoneNumber: '20123456',
        businessInfo: {
          name: 'Cafe De Tunis',
          googlePlaceId: `ChIJrole${Date.now()}`,
          latitude: 36.8065,
          longitude: 10.1815,
          formattedAddress: 'Avenue Habib Bourguiba, Tunis 1000, Tunisia',
        },
      });

      expect(status).toBe(201);
      const doc = await stored(email);
      expect(doc?.role).toBe(UserRole.MERCHANT);
      expect(doc?.status).toBe(UserStatus.PENDING);
    });

    it('email verification activates a consumer without changing its role or granting admin access', async () => {
      const victim = await aConsumer();
      const { status, email } = await register({});
      expect(status).toBe(201);

      const { accessToken } = await verify(email);
      const doc = await stored(email);
      expect(doc?.role).toBe(UserRole.CONSUMER);
      expect(doc?.status).toBe(UserStatus.ACTIVE);

      const attempt = await call(
        'PATCH',
        `/users/${victim.id}/status`,
        { status: UserStatus.BLOCKED },
        accessToken,
      );
      expect(attempt.status).toBe(403);
      expect((await stored(victim.email))?.status).toBe(UserStatus.ACTIVE);
    });

    // `{ emailVerificationToken: undefined }` was a Mongoose no-op, so the used
    // token's hash and expiry stayed on the account after verification.
    it('verifying removes the link token from the account, and the link cannot be used again', async () => {
      const { status, email } = await register({});
      expect(status).toBe(201);
      const token = await mailFor(email);
      expect(token).toBeDefined();

      const first = await call('POST', '/auth/verify-email', { token });
      expect(first.status).toBe(200);

      const raw = await userModel.collection.findOne({ email });
      expect(raw).not.toBeNull();
      expect(raw).not.toHaveProperty('emailVerificationToken');
      expect(raw).not.toHaveProperty('emailVerificationExpires');
      expect(raw?.['isEmailVerified']).toBe(true);

      const second = await call('POST', '/auth/verify-email', { token });
      expect(second.status).toBe(400);
      expect(second.body['tokens']).toBeUndefined();
    });

    it('verifying a consumer sends one welcome; the used link again sends none', async () => {
      const { status, email } = await register({});
      expect(status).toBe(201);
      const token = await mailFor(email);

      expect((await call('POST', '/auth/verify-email', { token })).status).toBe(200);
      expect((await call('POST', '/auth/verify-email', { token })).status).toBe(400);

      expect(await welcomesTo(email)).toBe(1);
      expect((await stored(email))?.welcomeEmailSentAt).toBeInstanceOf(Date);
    });

    // The link was read, then written unconditionally: every request that read
    // it before the first write landed verified again and got its own sessions.
    it('two simultaneous verifications of one link issue at most one token pair', async () => {
      const { status, email } = await register({});
      expect(status).toBe(201);
      const token = await mailFor(email);
      expect(token).toBeDefined();
      const id = String((await stored(email))?._id);

      const replies = await Promise.all([
        call('POST', '/auth/verify-email', { token }),
        call('POST', '/auth/verify-email', { token }),
      ]);

      const won = replies.filter(r => r.status === 200);
      const lost = replies.filter(r => r.status !== 200);
      expect(won).toHaveLength(1);
      expect(won[0]?.body['tokens']).toEqual(
        expect.objectContaining({ accessToken: expect.any(String) }),
      );
      // The status the verification wrote, not the PENDING read before it.
      expect((won[0]?.body['user'] as Json | undefined)?.['status']).toBe(UserStatus.ACTIVE);
      // The loser reads exactly as a link that was already used.
      expect(lost).toHaveLength(1);
      expect(lost[0]?.status).toBe(400);
      expect(lost[0]?.body['code']).toBe('VERIFICATION_TOKEN_INVALID');
      expect(lost[0]?.body['tokens']).toBeUndefined();
      expect(await refreshTokenModel.countDocuments({ userId: id })).toBe(1);
      const doc = await stored(email);
      expect(doc?.status).toBe(UserStatus.ACTIVE);
      expect(doc?.isEmailVerified).toBe(true);
    });

    // Verifying used to write `status: ACTIVE` whatever the account held, so an
    // unverified account an admin had suspended or blocked was revived by its
    // outstanding link and signed in.
    it.each([
      [UserStatus.SUSPENDED, 'ACCOUNT_SUSPENDED'],
      [UserStatus.BLOCKED, 'ACCOUNT_INACTIVE'],
    ])(
      'an unverified %s account is verified but keeps its status, and gets no session',
      async (accountStatus, code) => {
        const { status, email } = await register({});
        expect(status).toBe(201);
        const token = await mailFor(email);
        expect(token).toBeDefined();
        await userModel.updateOne({ email }, { $set: { status: accountStatus } }).exec();
        const id = String((await stored(email))?._id);

        const reply = await call('POST', '/auth/verify-email', { token });

        // The same answer login gives a proven owner of an account in that state.
        expect(reply.status).toBe(401);
        expect(reply.body['code']).toBe(code);
        expect(reply.body['details']).toEqual({ type: code });
        expect(reply.body['tokens']).toBeUndefined();
        expect(await refreshTokenModel.countDocuments({ userId: id })).toBe(0);
        const raw = await userModel.collection.findOne({ email });
        expect(raw?.['status']).toBe(accountStatus);
        expect(raw?.['isEmailVerified']).toBe(true);
        expect(raw).not.toHaveProperty('emailVerificationToken');
        expect(raw).not.toHaveProperty('emailVerificationExpires');

        const login = await call('POST', '/auth/login', { email, password: PASSWORD });
        expect(login.status).toBe(401);
        expect(login.body).toEqual(reply.body);
      },
    );

    // The write is conditional on the token, not only on the account being
    // unverified: a link replaced since it was read (a newer one was asked
    // for) verifies nothing. The window between read and write cannot be hit
    // over HTTP on demand, so this drives the write itself.
    it('the verification write matches only the link token the account still holds', async () => {
      const { status, email } = await register({});
      expect(status).toBe(201);
      const token = await mailFor(email);
      expect(token).toBeDefined();
      const id = String((await stored(email))?._id);

      expect(await usersService.verifyEmail(id, `${String(token)}-replaced`)).toBeNull();
      const untouched = await stored(email);
      expect(untouched?.isEmailVerified).toBe(false);
      expect(untouched?.status).toBe(UserStatus.PENDING);
      expect(untouched?.emailVerificationToken).toEqual(expect.any(String));

      expect(await usersService.verifyEmail(id, String(token))).toBe(UserStatus.ACTIVE);
      expect(await usersService.verifyEmail(id, String(token))).toBeNull();
    });
  });

  // ─── POST /users ────────────────────────────────────────────────────────────

  describe('POST /users', () => {
    it.each(PRIVILEGED_ROLES)('refuses role %s and creates no account', async role => {
      const { status, email } = await createViaUsers({ role });

      expect(status).toBe(400);
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it.each(MALFORMED_ROLES)('refuses the malformed role %p and creates no account', async role => {
      const { status, email } = await createViaUsers({ role });

      expect(status).toBe(400);
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it.each([{ status: UserStatus.ACTIVE }, { isEmailVerified: 'true' }, { isAdmin: true }])(
      'refuses the unexpected field %p and creates no account',
      async extra => {
        const { status, email } = await createViaUsers(extra);

        expect(status).toBe(400);
        expect(await userModel.countDocuments({ email })).toBe(0);
      },
    );

    it('stores consumer when no role is sent', async () => {
      const { status, email } = await createViaUsers({});

      expect(status).toBe(201);
      const doc = await stored(email);
      expect(doc?.role).toBe(UserRole.CONSUMER);
      expect(doc?.status).toBe(UserStatus.PENDING);
    });

    it.each(PRIVILEGED_ROLES)(
      'assigns consumer on the server even if a %s role gets past validation',
      async role => {
        // Defence in depth behind the DTO: drive the real controller without the
        // ValidationPipe, as if validation were misconfigured. The cast is the point.
        const email = freshEmail();
        const res = { status: () => res, json: (body: unknown) => body };
        await usersController.create(
          {
            email,
            password: PASSWORD,
            firstName: 'Role',
            lastName: 'Tester',
            role,
          } as unknown as CreateUserDto,
          undefined,
          res as never,
        );

        expect((await stored(email))?.role).toBe(UserRole.CONSUMER);
      },
    );

    it('stores merchant when merchant is requested', async () => {
      const { status, email } = await createViaUsers({ role: UserRole.MERCHANT });

      expect(status).toBe(201);
      expect((await stored(email))?.role).toBe(UserRole.MERCHANT);
    });

    it('closes the R-AUTHZ-1 chain: register as admin, request verification, verify, act as admin', async () => {
      const victim = await aConsumer();

      // 1. Anonymous sign-up asking for the admin role.
      const signup = await createViaUsers({ role: UserRole.ADMIN });
      expect(signup.status).toBe(400);

      // 2. Ask for a verification email for that address: nothing exists to mail.
      const resend = await call('POST', '/auth/resend-verification', { email: signup.email });
      expect(resend.status).toBe(200);
      expect(await mailFor(signup.email)).toBeUndefined();

      // 3. No administrator account exists, and the victim is untouched.
      expect(await userModel.countDocuments({ email: signup.email })).toBe(0);
      expect((await stored(victim.email))?.status).toBe(UserStatus.ACTIVE);
    });
  });

  // ─── PATCH /users/profile ───────────────────────────────────────────────────

  describe('PATCH /users/profile', () => {
    it.each(PRIVILEGED_ROLES)(
      'a verified consumer cannot give itself role %s, now or after a refresh',
      async role => {
        const victim = await aConsumer();
        const { email } = await register({});
        const { accessToken, refreshToken } = await verify(email);

        const attempt = await call('PATCH', '/users/profile', { role }, accessToken);
        expect(attempt.status).toBe(400);
        expect((await stored(email))?.role).toBe(UserRole.CONSUMER);

        // Refresh re-reads the role from the database, so it is the real test.
        const doc = await stored(email);
        const refreshed = await authService.refreshTokens(String(doc?._id), refreshToken);
        const admin = await call(
          'PATCH',
          `/users/${victim.id}/status`,
          { status: UserStatus.BLOCKED },
          refreshed.accessToken,
        );
        expect(admin.status).toBe(403);
        expect((await stored(victim.email))?.status).toBe(UserStatus.ACTIVE);
      },
    );

    it.each([{ status: UserStatus.ACTIVE }, { isEmailVerified: 'true' }])(
      'refuses the account-state field %p',
      async extra => {
        const { email } = await register({});
        const { accessToken } = await verify(email);
        const before = await stored(email);

        const attempt = await call('PATCH', '/users/profile', extra, accessToken);

        expect(attempt.status).toBe(400);
        const after = await stored(email);
        expect(after?.status).toBe(before?.status);
        expect(after?.isEmailVerified).toBe(before?.isEmailVerified);
      },
    );

    it('still updates ordinary profile fields', async () => {
      const { email } = await register({});
      const { accessToken } = await verify(email);

      const reply = await call('PATCH', '/users/profile', { firstName: 'Renamed' }, accessToken);

      expect(reply.status).toBe(200);
      const doc = await stored(email);
      expect(doc?.firstName).toBe('Renamed');
      expect(doc?.role).toBe(UserRole.CONSUMER);
    });
  });

  // ─── Authorised role assignment ─────────────────────────────────────────────

  describe('authorised role assignment still works', () => {
    it('the admin bootstrap creates an administrator', async () => {
      const admin = await bootstrapAdmin();

      const doc = await userModel.findById(admin.id).lean().exec();
      expect(doc?.role).toBe(UserRole.ADMIN);
      expect(doc?.status).toBe(UserStatus.ACTIVE);
    });

    it('an administrator can assign a role through PATCH /users/:id', async () => {
      const admin = await bootstrapAdmin();
      const target = await aConsumer();

      const reply = await call(
        'PATCH',
        `/users/${target.id}`,
        { role: UserRole.MODERATOR },
        admin.accessToken,
      );

      expect(reply.status).toBe(200);
      expect((await stored(target.email))?.role).toBe(UserRole.MODERATOR);
    });

    it('a consumer cannot assign a role through PATCH /users/:id', async () => {
      const attacker = await register({});
      const { accessToken } = await verify(attacker.email);
      const attackerId = String((await stored(attacker.email))?._id);

      const reply = await call(
        'PATCH',
        `/users/${attackerId}`,
        { role: UserRole.ADMIN },
        accessToken,
      );

      expect(reply.status).toBe(403);
      expect((await stored(attacker.email))?.role).toBe(UserRole.CONSUMER);
    });

    it('an administrator can block a user through the admin-only status route', async () => {
      const admin = await bootstrapAdmin();
      const target = await aConsumer();

      const reply = await call(
        'PATCH',
        `/users/${target.id}/status`,
        { status: UserStatus.BLOCKED, reason: 'Repeated no-shows' },
        admin.accessToken,
      );

      expect(reply.status).toBe(200);
      expect((await stored(target.email))?.status).toBe(UserStatus.BLOCKED);
    });
  });

  // ─── Account status: one path ───────────────────────────────────────────────
  //
  // A status is set only through the administrator's status change
  // (UserManagementService.updateUserStatus): PATCH /admin/users/:userId/status
  // and PATCH /users/:id/status. It refuses DELETED / ANONYMIZED (closing and
  // erasing go through softDelete / eraseAccount) and any status on a closed
  // account, writes the audit row, and emits the events that end the
  // account's sessions. PATCH /users/:id takes no status at all.

  describe('account status: one path', () => {
    const REASON = 'Support ticket 4411';

    /** Closes the account as softDelete leaves it, without its side effects. */
    const closeDirectly = async (id: string): Promise<void> => {
      await userModel
        .updateOne({ _id: id }, { $set: { status: UserStatus.DELETED, deletedAt: new Date() } })
        .exec();
    };

    /** A verified consumer and the session it signed in with. */
    const aSignedInConsumer = async (): Promise<{
      id: string;
      email: string;
      accessToken: string;
      refreshToken: string;
    }> => {
      const { status, email } = await register({});
      expect(status).toBe(201);
      const { accessToken, refreshToken } = await verify(email);
      return { id: String((await stored(email))?._id), email, accessToken, refreshToken };
    };

    const revocationVersion = async (id: string): Promise<number> => {
      const doc = await userModel.findById(id).select('tokenRevocationVersion').lean().exec();
      return doc?.tokenRevocationVersion ?? 0;
    };

    /**
     * Waits until the account has no unrevoked refresh token left: the
     * listener of the status event ends the old families, after the reply.
     */
    const familiesEnded = async (id: string, ms = 3_000): Promise<boolean> => {
      const deadline = Date.now() + ms;
      while (Date.now() < deadline) {
        if ((await refreshTokenModel.countDocuments({ userId: id, isRevoked: false })) === 0) {
          return true;
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      return false;
    };

    it.each([
      [UserStatus.SUSPENDED, 'user_suspended'],
      [UserStatus.BLOCKED, 'user_blocked'],
    ])(
      'a status set to %s through PATCH /users/:id/status ends the old sessions and is audited',
      async (status, action) => {
        const admin = await bootstrapAdmin();
        const target = await aSignedInConsumer();
        const before = await revocationVersion(target.id);

        const set = await call(
          'PATCH',
          `/users/${target.id}/status`,
          { status, reason: REASON },
          admin.accessToken,
        );
        expect(set.status).toBe(200);
        // One bump, the status write's own; the listener then ends the old
        // refresh families without bumping again.
        expect(await familiesEnded(target.id)).toBe(true);
        expect(await revocationVersion(target.id)).toBe(before + 1);
        // Reopened: a session from before must not come back with it.
        const reopened = await call(
          'PATCH',
          `/users/${target.id}/status`,
          { status: UserStatus.ACTIVE, reason: REASON },
          admin.accessToken,
        );
        expect(reopened.status).toBe(200);

        const refreshed = await call('POST', '/auth/refresh', {
          refreshToken: target.refreshToken,
        });
        expect(refreshed.status).toBe(401);
        // A sign-in after the listener has run works.
        const login = await call('POST', '/auth/login', {
          email: target.email,
          password: PASSWORD,
        });
        expect(login.status).toBe(200);
        const fresh = login.body['tokens'] as { accessToken: string; refreshToken: string };
        expect((await call('GET', '/auth/me', undefined, fresh.accessToken)).status).toBe(200);
        expect(
          (await call('POST', '/auth/refresh', { refreshToken: fresh.refreshToken })).status,
        ).toBe(200);
        const audit = await auditLogModel
          .find({ targetType: 'user', targetId: target.id })
          .sort({ timestamp: 1 })
          .lean()
          .exec();
        expect(audit.map(row => [row.action, row.reason, String(row.adminId)])).toEqual([
          [action, REASON, admin.id],
          ['user_activated', REASON, admin.id],
        ]);
      },
    );

    // The listener runs after the reply. Held back here until the account is
    // set back to ACTIVE and signed in again, it must end only the sessions the
    // status write ended: the new one keeps working, the old ones stay ended.
    it.each([
      [UserStatus.SUSPENDED, 'handleUserSuspendedLegacy'],
      [UserStatus.BLOCKED, 'handleUserBlockedLegacy'],
      [UserStatus.PENDING, 'handleUserStatusChangedLegacy'],
    ] as const)(
      'set to %s, reopened and signed in before the listener runs: the new session survives it',
      async (status, handler) => {
        const admin = await bootstrapAdmin();
        const target = await aSignedInConsumer();

        let release: () => void = () => undefined;
        const gate = new Promise<void>(resolve => {
          release = resolve;
        });
        const late: Array<Promise<void>> = [];
        const original = listener[handler].bind(listener);
        const held = jest.spyOn(listener, handler).mockImplementation(async event => {
          const run = (async (): Promise<void> => {
            await gate;
            await original(event as never);
          })();
          late.push(run);
          await run;
        });
        try {
          for (const next of [status, UserStatus.ACTIVE]) {
            const set = await call(
              'PATCH',
              `/users/${target.id}/status`,
              { status: next, reason: REASON },
              admin.accessToken,
            );
            expect(set.status).toBe(200);
          }
          const login = await call('POST', '/auth/login', {
            email: target.email,
            password: PASSWORD,
          });
          expect(login.status).toBe(200);
          const fresh = login.body['tokens'] as { accessToken: string; refreshToken: string };

          release();
          expect(late.length).toBeGreaterThan(0);
          await Promise.all(late);

          expect((await call('GET', '/auth/me', undefined, fresh.accessToken)).status).toBe(200);
          expect(
            (await call('POST', '/auth/refresh', { refreshToken: fresh.refreshToken })).status,
          ).toBe(200);
          expect((await call('GET', '/auth/me', undefined, target.accessToken)).status).toBe(401);
          expect(
            (await call('POST', '/auth/refresh', { refreshToken: target.refreshToken })).status,
          ).toBe(401);
        } finally {
          release();
          held.mockRestore();
        }
      },
    );

    it.each([UserStatus.DELETED, UserStatus.ANONYMIZED])(
      'refuses status %s (USER_STATUS_USE_DELETE), and the account is unchanged',
      async status => {
        const admin = await bootstrapAdmin();
        const target = await aConsumer();

        const reply = await call(
          'PATCH',
          `/users/${target.id}/status`,
          { status, reason: REASON },
          admin.accessToken,
        );

        expect([reply.status, reply.body['code']]).toEqual([400, 'USER_STATUS_USE_DELETE']);
        const doc = await stored(target.email);
        expect(doc?.status).toBe(UserStatus.ACTIVE);
        expect(doc?.deletedAt ?? null).toBeNull();
        expect(await auditLogModel.countDocuments({ targetId: target.id })).toBe(0);
      },
    );

    it('refuses a status change on a closed account (USER_ACCOUNT_CLOSED)', async () => {
      const admin = await bootstrapAdmin();
      const target = await aConsumer();
      await closeDirectly(target.id);

      const reply = await call(
        'PATCH',
        `/users/${target.id}/status`,
        { status: UserStatus.ACTIVE, reason: REASON },
        admin.accessToken,
      );

      expect([reply.status, reply.body['code']]).toEqual([400, 'USER_ACCOUNT_CLOSED']);
      expect((await stored(target.email))?.status).toBe(UserStatus.DELETED);
      expect(await auditLogModel.countDocuments({ targetId: target.id })).toBe(0);
    });

    it.each(['superuser', 'ACTIVE', 7, ['active'], null])(
      'PATCH /users/:id/status refuses the status %p before any write',
      async status => {
        const admin = await bootstrapAdmin();
        const target = await aConsumer();

        const reply = await call(
          'PATCH',
          `/users/${target.id}/status`,
          { status, reason: REASON },
          admin.accessToken,
        );

        expect(reply.status).toBe(400);
        expect((await stored(target.email))?.status).toBe(UserStatus.ACTIVE);
        expect(await auditLogModel.countDocuments({ targetId: target.id })).toBe(0);
      },
    );

    it('PATCH /users/:id/status needs a reason, as the admin route does', async () => {
      const admin = await bootstrapAdmin();
      const target = await aConsumer();

      const reply = await call(
        'PATCH',
        `/users/${target.id}/status`,
        { status: UserStatus.SUSPENDED },
        admin.accessToken,
      );

      expect(reply.status).toBe(400);
      expect((await stored(target.email))?.status).toBe(UserStatus.ACTIVE);
    });

    it('a consumer cannot set a status through PATCH /users/:id/status', async () => {
      const attacker = await register({});
      const { accessToken } = await verify(attacker.email);
      const target = await aConsumer();

      const reply = await call(
        'PATCH',
        `/users/${target.id}/status`,
        { status: UserStatus.BLOCKED, reason: REASON },
        accessToken,
      );

      expect(reply.status).toBe(403);
      expect((await stored(target.email))?.status).toBe(UserStatus.ACTIVE);
    });

    it.each([UserStatus.SUSPENDED, UserStatus.ACTIVE, UserStatus.DELETED, 'superuser'])(
      'PATCH /users/:id takes no status (%p): 400, nothing written',
      async status => {
        const admin = await bootstrapAdmin();
        const target = await aConsumer();
        await userModel
          .updateOne({ _id: target.id }, { $set: { status: UserStatus.PENDING } })
          .exec();

        const reply = await call('PATCH', `/users/${target.id}`, { status }, admin.accessToken);

        expect(reply.status).toBe(400);
        expect((await stored(target.email))?.status).toBe(UserStatus.PENDING);
      },
    );

    it.each([false, true])('sets isEmailVerified to the boolean %p', async value => {
      const admin = await bootstrapAdmin();
      const target = await aConsumer();

      const reply = await call(
        'PATCH',
        `/users/${target.id}`,
        { isEmailVerified: value },
        admin.accessToken,
      );

      expect(reply.status).toBe(200);
      expect((await stored(target.email))?.isEmailVerified).toBe(value);
    });

    it.each(['false', 'true', 0])(
      'refuses isEmailVerified %p, which is not a boolean, and stores nothing',
      async value => {
        const admin = await bootstrapAdmin();
        const target = await aConsumer();

        const reply = await call(
          'PATCH',
          `/users/${target.id}`,
          { isEmailVerified: value },
          admin.accessToken,
        );

        expect(reply.status).toBe(400);
        expect((await stored(target.email))?.isEmailVerified).toBe(true);
      },
    );
  });

  // ─── Privileged accounts stored before the fix ──────────────────────────────
  //
  // The routes above no longer create privileged accounts, but the database can
  // still hold PENDING ones that public sign-up created before. Every authorised
  // workflow creates a privileged account already ACTIVE and verified, so a
  // pending one can only have come from that sign-up. Self-service activation -
  // the verification link, asking for a new one, Google recovery of an
  // unverified account - must never complete for it.

  describe('privileged accounts stored before the fix', () => {
    /** The document pre-fix public sign-up stored: PENDING, unverified, role as requested. */
    const storedPendingAccount = async (
      role: UserRole,
      verificationToken?: string,
    ): Promise<{ id: string; email: string }> => {
      const email = freshEmail();
      const user = await usersService.create({
        email,
        password: PASSWORD,
        firstName: 'Stored',
        lastName: 'Signup',
        role,
        ...(verificationToken
          ? {
              emailVerificationToken: verificationToken,
              emailVerificationExpires: new Date(Date.now() + 60 * 60 * 1000),
            }
          : {}),
      });
      return { id: user._id.toString(), email };
    };

    /**
     * Google's own ID-token check, answered as Google would for this address.
     * Only the network call to Google is replaced; GoogleAuthService and
     * everything after it are real. Restored after each test (restoreMocks).
     */
    const googleVouchesFor = (email: string): string => {
      const sub = `google-${randomBytes(8).toString('hex')}`;
      const ticket = new LoginTicket(undefined, {
        iss: 'https://accounts.google.com',
        aud: 'role-assignment-it.apps.googleusercontent.com',
        sub,
        iat: 0,
        exp: 0,
        email,
        email_verified: true,
      });
      // verifyIdToken is overloaded with a callback form returning void;
      // signIn awaits the promise form, which is what this resolves.
      jest.spyOn(OAuth2Client.prototype, 'verifyIdToken').mockResolvedValue(ticket as never);
      return sub;
    };

    /** Refresh-token sessions issued to a user: an issued session is a usable token. */
    const sessionsOf = async (userId: string): Promise<number> => {
      const count = await refreshTokenModel.countDocuments({ userId });
      return count;
    };

    it.each(PRIVILEGED_ROLES)(
      'a pending %s account cannot be activated by its outstanding verification link',
      async role => {
        const token = randomBytes(32).toString('hex');
        const account = await storedPendingAccount(role, token);

        const reply = await call('POST', '/auth/verify-email', { token });

        expect(reply.status).toBe(400);
        expect(reply.body['tokens']).toBeUndefined();
        const doc = await stored(account.email);
        expect(doc?.role).toBe(role);
        expect(doc?.status).toBe(UserStatus.PENDING);
        expect(doc?.isEmailVerified).toBe(false);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it.each(PRIVILEGED_ROLES)(
      'asking for a new verification email sends nothing to a pending %s account',
      async role => {
        const account = await storedPendingAccount(role);
        const unknown = await call('POST', '/auth/resend-verification', { email: freshEmail() });

        const reply = await call('POST', '/auth/resend-verification', { email: account.email });

        // Same neutral answer as for an address with no account: no oracle.
        expect(reply.status).toBe(200);
        expect(reply.body).toEqual(unknown.body);
        expect(await mailFor(account.email)).toBeUndefined();
        const doc = await stored(account.email);
        expect(doc?.emailVerificationToken).toBeUndefined();
        expect(doc?.status).toBe(UserStatus.PENDING);
        expect(doc?.isEmailVerified).toBe(false);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it.each(PRIVILEGED_ROLES)(
      'Google sign-in refuses to recover a pending %s account and leaves it untouched',
      async role => {
        const account = await storedPendingAccount(role);
        const before = await stored(account.email);
        googleVouchesFor(account.email);

        const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });

        expect(reply.status).toBe(401);
        expect(reply.body['tokens']).toBeUndefined();
        const after = await stored(account.email);
        expect(after?.role).toBe(role);
        expect(after?.status).toBe(UserStatus.PENDING);
        expect(after?.isEmailVerified).toBe(false);
        expect(after?.googleId).toBeUndefined();
        expect(after?.authProvider).toBe(before?.authProvider);
        expect(after?.password).toBe(before?.password);
        expect(after?.tokenRevocationVersion).toBe(before?.tokenRevocationVersion);
        expect(await sessionsOf(account.id)).toBe(0);
      },
    );

    it.each([UserRole.CONSUMER, UserRole.MERCHANT])(
      'a pending %s account still verifies through a freshly requested link and signs in',
      async role => {
        const account = await storedPendingAccount(role);

        const resend = await call('POST', '/auth/resend-verification', { email: account.email });
        expect(resend.status).toBe(200);
        const { accessToken } = await verify(account.email);

        expect(accessToken).toEqual(expect.any(String));
        const doc = await stored(account.email);
        expect(doc?.role).toBe(role);
        expect(doc?.status).toBe(UserStatus.ACTIVE);
        expect(doc?.isEmailVerified).toBe(true);
        expect(await sessionsOf(account.id)).toBeGreaterThan(0);
      },
    );

    it.each([UserRole.CONSUMER, UserRole.MERCHANT])(
      'Google sign-in still recovers a pending %s account for the owner of the address',
      async role => {
        const account = await storedPendingAccount(role);
        const sub = googleVouchesFor(account.email);

        const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });

        expect(reply.status).toBe(200);
        expect(reply.body['tokens']).toEqual(
          expect.objectContaining({ accessToken: expect.any(String) }),
        );
        const doc = await stored(account.email);
        expect(doc?.role).toBe(role);
        expect(doc?.status).toBe(UserStatus.ACTIVE);
        expect(doc?.isEmailVerified).toBe(true);
        expect(doc?.googleId).toBe(sub);
        expect(await sessionsOf(account.id)).toBeGreaterThan(0);
        // Recovery bumps the revocation version; the token it returns must be
        // issued at the new one, or the account is signed out at once.
        const issued = reply.body['tokens'] as { accessToken: string };
        expect((await call('GET', '/users/profile', undefined, issued.accessToken)).status).toBe(
          200,
        );
      },
    );

    it('Google sign-up of a new consumer sends one welcome; signing in again sends none', async () => {
      const email = freshEmail();
      googleVouchesFor(email);

      expect((await call('POST', '/auth/google', { idToken: 'google-id-token' })).status).toBe(200);
      expect((await call('POST', '/auth/google', { idToken: 'google-id-token' })).status).toBe(200);

      expect(await welcomesTo(email)).toBe(1);
    });

    it('Google recovering a pending consumer is its sign-up: one welcome', async () => {
      const account = await storedPendingAccount(UserRole.CONSUMER);
      googleVouchesFor(account.email);

      expect((await call('POST', '/auth/google', { idToken: 'google-id-token' })).status).toBe(200);

      expect(await welcomesTo(account.email)).toBe(1);
    });

    it('verifying a merchant sends no welcome: its copy is for shoppers', async () => {
      const account = await storedPendingAccount(UserRole.MERCHANT);
      expect(
        (await call('POST', '/auth/resend-verification', { email: account.email })).status,
      ).toBe(200);

      await verify(account.email);

      expect(await welcomesTo(account.email)).toBe(0);
    });

    it('Google sign-in still creates a consumer for an address with no account', async () => {
      const email = freshEmail();
      googleVouchesFor(email);

      const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });

      expect(reply.status).toBe(200);
      const doc = await stored(email);
      expect(doc?.role).toBe(UserRole.CONSUMER);
      expect(doc?.status).toBe(UserStatus.ACTIVE);
    });

    it('Google sign-in stores the language the app was in as the account email language', async () => {
      const email = freshEmail();
      googleVouchesFor(email);

      const res = await fetch(`${baseUrl}/auth/google`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'accept-language': 'ar' },
        body: JSON.stringify({ idToken: 'google-id-token' }),
      });
      expect(res.status).toBe(200);

      // Stored after the reply, without delaying it.
      let language: string | undefined;
      for (let attempt = 0; attempt < 40 && language !== 'ar'; attempt += 1) {
        const doc = (await stored(email)) as { preferences?: { language?: string } } | null;
        language = doc?.preferences?.language;
        if (language !== 'ar') {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
      }
      expect(language).toBe('ar');
    });

    it('Google sign-in tells a linked account about it in the account language', async () => {
      const email = freshEmail();
      await usersService.create({
        email,
        password: PASSWORD,
        firstName: 'Stored',
        lastName: 'Signup',
        role: UserRole.CONSUMER,
        language: 'fr',
      });
      await userModel
        .updateOne({ email }, { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } })
        .exec();
      googleVouchesFor(email);
      emailService.sendGoogleLinkedEmail.mockClear();

      const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });

      expect(reply.status).toBe(200);
      expect(emailService.sendGoogleLinkedEmail).toHaveBeenCalledWith(email, 'Stored', 'fr');
    });

    it('Google sign-in records the device it signed in from, as a password sign-in does', async () => {
      // It used to record only the address and user agent, so the sessions
      // list showed a Google user's device as unknown.
      const androidChrome =
        'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Mobile Safari/537.36';
      const email = freshEmail();
      googleVouchesFor(email);

      const res = await fetch(`${baseUrl}/auth/google`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'user-agent': androidChrome },
        body: JSON.stringify({ idToken: 'google-id-token' }),
      });

      expect(res.status).toBe(200);
      const body = (await res.json()) as { sessionId?: string };
      const doc = await stored(email);
      const token = await refreshTokenModel
        .findOne({ userId: String(doc?._id) })
        .lean()
        .exec();
      expect(token?.deviceInfo).toEqual(
        expect.objectContaining({
          platform: 'Android',
          browser: 'Chrome',
          userAgent: androidChrome,
        }),
      );
      expect(token?.tokenVersion).toBe(doc?.tokenRevocationVersion ?? 0);
      // The session id in the response is that refresh family.
      expect(body.sessionId).toBe(token?.familyId);
      // Login history and lastLoginAt, as every other sign-in path records
      // them; Google sign-ins never updated lastLoginAt.
      expect(doc?.loginHistory).toHaveLength(1);
      expect(doc?.loginHistory?.[0]?.userAgent).toBe(androidChrome);
      expect(doc?.lastLoginAt).toBeInstanceOf(Date);
    });

    it('Google sign-in and the refresh after it report the configured access lifetime', async () => {
      // Both responses, and the access cookie, said 900 s whatever
      // JWT_EXPIRES_IN was; the app schedules its refresh from expiresIn.
      const email = freshEmail();
      googleVouchesFor(email);

      const res = await fetch(`${baseUrl}/auth/google`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ idToken: 'google-id-token' }),
      });
      const signIn = (await res.json()) as { tokens: { refreshToken: string; expiresIn: number } };

      expect(signIn.tokens.expiresIn).toBe(1_200);
      const accessCookie = res.headers.getSetCookie().find(h => /access_token=/.test(h));
      expect(accessCookie).toMatch(/Max-Age=1200/);

      const refreshed = await call('POST', '/auth/refresh', {
        refreshToken: signIn.tokens.refreshToken,
      });
      expect(refreshed.status).toBe(200);
      expect((refreshed.body['tokens'] as { expiresIn: number }).expiresIn).toBe(1_200);
    });

    // Owner decision 2026-11-09: Google sign-in is for customers and merchants.
    // Staff sign in with their password (and two-step code), so Google can
    // never stand in for either. It used to link the admin and sign them in.
    it('an administrator from the authorised bootstrap is refused Google: nothing linked, no session', async () => {
      const admin = await bootstrapAdmin();
      const adminDoc = await userModel.findById(admin.id).lean().exec();
      googleVouchesFor(String(adminDoc?.email));
      const sessionsBefore = await sessionsOf(admin.id);

      const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_STAFF');
      const doc = await userModel.findById(admin.id).lean().exec();
      expect(doc?.role).toBe(UserRole.ADMIN);
      expect(doc?.status).toBe(UserStatus.ACTIVE);
      expect(doc?.googleId).toBeUndefined();
      expect(await sessionsOf(admin.id)).toBe(sessionsBefore);
    });
  });
});
