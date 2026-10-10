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
 * stubbed (email capture, SMS, events, captcha, file storage, sessions).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import { Connection, Model } from 'mongoose';

import { AuthController } from '../../auth/auth.controller';
import { AuthService } from '../../auth/auth.service';
import { RefreshToken, RefreshTokenSchema } from '../../auth/schemas/refresh-token.schema';
import { AuthSecurityService } from '../../auth/services/auth-security.service';
import { CaptchaService } from '../../auth/services/captcha.service';
import { CsrfService } from '../../auth/services/csrf.service';
import { GoogleAuthService } from '../../auth/services/google-auth.service';
import { MfaService } from '../../auth/services/mfa.service';
import { PasswordHistoryService } from '../../auth/services/password-history.service';
import { PasswordPolicyService } from '../../auth/services/password-policy.service';
import { SessionManagementService } from '../../auth/services/session-management.service';
import { TokenService } from '../../auth/services/token.service';
import { JwtStrategy } from '../../auth/strategies/jwt.strategie';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import type { CreateUserDto } from '../DTO/create-user.dto';
import { User, UserSchema, type UserDocument } from '../schemas/user.schema';
import { UsersController } from '../user.controller';
import { UsersService } from '../user.service';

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

/** Stub for a collaborator outside the role path: every method is a no-op mock. */
function sideChannel<T>(): T {
  const fns = new Map<PropertyKey, jest.Mock>();
  return new Proxy({} as Record<PropertyKey, unknown>, {
    get: (_target, prop) => {
      // Never look like a promise or a lifecycle hook to Nest.
      if (prop === 'then' || prop === 'onModuleInit' || prop === 'onModuleDestroy') {
        return undefined;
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
  let usersService: UsersService;
  let authService: AuthService;
  let tokenService: TokenService;
  let usersController: UsersController;

  /** Verification tokens captured from the outgoing email, by address. */
  const mailed = new Map<string, string>();
  const emailService = {
    sendVerificationEmail: jest.fn(async (user: { email: string }, token: string) => {
      mailed.set(user.email, token);
      const sent = await Promise.resolve(true);
      return sent;
    }),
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
      JWT_EXPIRES_IN: '15m',
      JWT_REFRESH_EXPIRES_IN: '30d',
      JWT_REFRESH_REMEMBER_ME_EXPIRES_IN: '365d',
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
        // Rate limits are not under test; every route keeps its guards.
        ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 1 }], skipIf: () => true }),
      ],
      controllers: [AuthController, UsersController],
      providers: [
        AuthService,
        UsersService,
        TokenService,
        JwtStrategy,
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        { provide: EmailService, useValue: emailService },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel() },
        { provide: AuthSecurityService, useValue: sideChannel() },
        { provide: CaptchaService, useValue: sideChannel() },
        { provide: CsrfService, useValue: sideChannel() },
        { provide: SessionManagementService, useValue: sideChannel() },
        { provide: MfaService, useValue: sideChannel() },
        { provide: GoogleAuthService, useValue: sideChannel() },
        { provide: SupabaseStorageService, useValue: sideChannel() },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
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

    it('stores merchant for the web merchant signup, which needs no personal names', async () => {
      const email = freshEmail();
      const { status } = await call('POST', '/auth/register', {
        email,
        password: PASSWORD,
        role: UserRole.MERCHANT,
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
        { status: UserStatus.BLOCKED },
        admin.accessToken,
      );

      expect(reply.status).toBe(200);
      expect((await stored(target.email))?.status).toBe(UserStatus.BLOCKED);
    });
  });
});
