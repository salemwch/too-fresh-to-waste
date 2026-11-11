/**
 * The sign-up and Google switches on the real sign-up paths - against a real
 * MongoDB replica set, over HTTP, as a direct API call (an app of any version,
 * or none) sends them.
 *
 * - FEATURE_NEW_SIGNUPS off: `POST /auth/register`, `POST /users`, a new
 *   Google account and a Google takeover of a never-verified account are all
 *   refused with nothing written and nothing mailed or uploaded. Existing
 *   accounts still sign in, and server-side creation (the admin bootstrap, an
 *   accepted invitation) still works.
 * - FEATURE_GOOGLE_SIGNUP off: only new Google accounts are refused; an
 *   existing Google-only customer, who has no password to fall back on, still
 *   signs in.
 * - FEATURE_GOOGLE_SIGN_IN off: every Google sign-in is refused before the
 *   token is checked; password sign-in is untouched.
 *
 * Where the switches are read is `kill-switch-sites.spec.ts`; their values and
 * `GET /config/features` are `kill-switches.spec.ts`.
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
import cookieParser from 'cookie-parser';
import { LoginTicket, OAuth2Client } from 'google-auth-library';
import { Connection, Model, Types } from 'mongoose';

import { AuthController } from '../../auth/auth.controller';
import { AuthService } from '../../auth/auth.service';
import { RefreshToken, RefreshTokenSchema } from '../../auth/schemas/refresh-token.schema';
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
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { RedisService } from '../../redis/redis.service';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersController } from '../../users/user.controller';
import { UsersService } from '../../users/user.service';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { KillSwitch } from '../feature-flags';
import { ReauthenticationService } from '../../auth/services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `kill_switches_it_${process.pid}_${Date.now()}`;
const GOOGLE_CLIENT_ID = 'kill-switches-it.apps.googleusercontent.com';

/** Satisfies the shared password policy; contains no personal information. */
const PASSWORD = 'Kq7@vW2!mZp9$Lx';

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
}

const SWITCH_KEYS = Object.values(KillSwitch);

describe('Kill switches on the real sign-up and Google paths', () => {
  let app: INestApplication;
  let baseUrl: string;
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let usersService: UsersService;
  let verifyIdToken: jest.SpyInstance;

  const sendVerificationEmail = jest.fn(async () => {
    const sent = await Promise.resolve(true);
    return sent;
  });
  const uploadFile = jest.fn(async () => {
    const uploaded = await Promise.resolve({ downloadURL: 'https://storage.test/p.webp' });
    return uploaded;
  });

  let seq = 0;
  const freshEmail = (): string => `switch-it-${process.pid}-${Date.now()}-${++seq}@example.test`;

  const call = async (method: string, path: string, body?: unknown): Promise<Reply> => {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await res.text();
    return { status: res.status, body: text ? (JSON.parse(text) as Json) : {} };
  };

  const setSwitches = (values: Partial<Record<string, string>>): void => {
    for (const key of SWITCH_KEYS) {
      delete process.env[key];
    }
    Object.assign(process.env, values);
  };

  /** Google's own ID-token check, answered as Google would for this address. */
  const googleVouchesFor = (email: string, sub = `google-${randomBytes(8).toString('hex')}`) => {
    const ticket = new LoginTicket(undefined, {
      iss: 'https://accounts.google.com',
      aud: GOOGLE_CLIENT_ID,
      sub,
      email,
      email_verified: true,
      iat: Math.floor(Date.now() / 1000),
      exp: Math.floor(Date.now() / 1000) + 3600,
    });
    verifyIdToken.mockResolvedValue(ticket as never);
    return sub;
  };

  const googleSignIn = async (): Promise<Reply> => {
    const reply = await call('POST', '/auth/google', { idToken: 'google-id-token' });
    return reply;
  };

  const register = async (email: string): Promise<Reply> => {
    const reply = await call('POST', '/auth/register', {
      email,
      password: PASSWORD,
      firstName: 'Switch',
    });
    return reply;
  };

  /** An existing customer who only ever signed in with Google (no password). */
  const aGoogleOnlyCustomer = async (): Promise<{ email: string; sub: string; id: string }> => {
    const email = freshEmail();
    const sub = `google-${randomBytes(8).toString('hex')}`;
    const user = await usersService.createGoogleUser({
      googleId: sub,
      email,
      firstName: 'Google',
      lastName: 'Only',
    });
    return { email, sub, id: user._id.toString() };
  };

  /** A sign-up that was never verified: what Google case 3 takes over. */
  const aPendingAccount = async (): Promise<string> => {
    const email = freshEmail();
    await userModel.create({
      email,
      password: 'not-a-real-hash',
      firstName: 'Pending',
      role: UserRole.CONSUMER,
      status: UserStatus.PENDING,
      isEmailVerified: false,
      authProvider: 'local',
    });
    return email;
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
    };

    const moduleRef = await Test.createTestingModule({
      imports: [
        // The switches are read from process.env, where Render puts them.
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
      controllers: [AuthController, UsersController],
      providers: [
        AuthService,
        ReauthenticationService,
        UsersService,
        TokenService,
        JwtStrategy,
        SessionRevocationService,
        {
          provide: RedisService,
          useValue: { isConnected: () => false, onReconnect: () => () => undefined },
        },
        PasswordPolicyService,
        PhoneNumberService,
        RegexSecurityUtil,
        {
          provide: EmailService,
          useValue: sideChannel({ sendVerificationEmail }),
        },
        { provide: PasswordHistoryService, useValue: sideChannel() },
        { provide: SmsNotificationService, useValue: sideChannel() },
        { provide: EventBusService, useValue: sideChannel() },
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
        GoogleAuthService,
        // Mobile-shaped tokens (no nonce): the nonce store is never read.
        GoogleNonceService,
        // Merchant sign-up and its switches: merchant-signup.integration.spec.ts.
        { provide: MerchantAccountService, useValue: sideChannel() },
        { provide: SupabaseStorageService, useValue: sideChannel({ uploadFile }) },
      ],
    }).compile();

    app = moduleRef.createNestApplication({ logger: false });
    app.use(cookieParser(randomBytes(32).toString('hex')));
    app.useGlobalPipes(createAppValidationPipe());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.listen(0);
    const { port } = app.getHttpServer().address() as AddressInfo;
    baseUrl = `http://127.0.0.1:${port}`;

    connection = moduleRef.get<Connection>(getConnectionToken());
    userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
    usersService = moduleRef.get(UsersService);
  });

  beforeEach(() => {
    setSwitches({});
    verifyIdToken = jest.spyOn(OAuth2Client.prototype, 'verifyIdToken');
    sendVerificationEmail.mockClear();
    uploadFile.mockClear();
  });

  afterEach(() => {
    verifyIdToken.mockRestore();
  });

  afterAll(async () => {
    setSwitches({});
    await connection?.dropDatabase();
    await app?.close();
  });

  // ─── FEATURE_NEW_SIGNUPS ────────────────────────────────────────────────────

  describe('FEATURE_NEW_SIGNUPS', () => {
    it.each([
      ['absent', undefined],
      ['empty', ''],
      ['"true"', 'true'],
    ])('%s: POST /auth/register creates the account', async (_label, value) => {
      setSwitches(value === undefined ? {} : { [KillSwitch.NEW_SIGNUPS]: value });
      const email = freshEmail();

      const reply = await register(email);

      expect(reply.status).toBe(201);
      expect(await userModel.countDocuments({ email })).toBe(1);
    });

    it.each([
      ['"false"', 'false'],
      ['a typo', 'flase'],
    ])(
      '%s: POST /auth/register is refused with nothing written or mailed',
      async (_label, value) => {
        setSwitches({ [KillSwitch.NEW_SIGNUPS]: value });
        const email = freshEmail();

        const reply = await register(email);

        expect(reply.status).toBe(403);
        expect(reply.body['code']).toBe('SIGNUPS_PAUSED');
        expect(await userModel.countDocuments({ email })).toBe(0);
        expect(sendVerificationEmail).not.toHaveBeenCalled();
      },
    );

    it('off: an email that already has an account gets the same answer (no lookup oracle)', async () => {
      const { email } = await aGoogleOnlyCustomer();
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });

      const reply = await register(email);

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('SIGNUPS_PAUSED');
    });

    it('off: POST /users is refused before its profile image is uploaded', async () => {
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });
      const email = freshEmail();
      const form = new FormData();
      form.append('email', email);
      form.append('password', PASSWORD);
      form.append('firstName', 'Switch');
      form.append('lastName', 'Tester');
      form.append('profileImage', new Blob([randomBytes(64)], { type: 'image/png' }), 'p.png');

      const res = await fetch(`${baseUrl}/users`, { method: 'POST', body: form });
      const body = (await res.json()) as Json;

      expect(res.status).toBe(403);
      expect(body['code']).toBe('SIGNUPS_PAUSED');
      expect(uploadFile).not.toHaveBeenCalled();
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it('on: POST /users still creates the account', async () => {
      const email = freshEmail();

      const reply = await call('POST', '/users', {
        email,
        password: PASSWORD,
        firstName: 'Switch',
        lastName: 'Tester',
      });

      expect(reply.status).toBe(201);
      expect(await userModel.countDocuments({ email })).toBe(1);
    });

    it('off: Google refuses a new account and writes nothing', async () => {
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });
      const email = freshEmail();
      googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('SIGNUPS_PAUSED');
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it('off: Google refuses to take over a never-verified account and leaves it as it was', async () => {
      const email = await aPendingAccount();
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });
      googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('SIGNUPS_PAUSED');
      const after = await userModel.findOne({ email }).lean().exec();
      expect(after?.googleId).toBeUndefined();
      expect(after?.status).toBe(UserStatus.PENDING);
      expect(after?.isEmailVerified).toBe(false);
    });

    it('off: an existing Google-only customer still signs in', async () => {
      const customer = await aGoogleOnlyCustomer();
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });
      googleVouchesFor(customer.email, customer.sub);

      const reply = await googleSignIn();

      expect(reply.status).toBe(200);
      expect((reply.body['user'] as Json)['userId']).toBe(customer.id);
    });

    it('off: a verified email account can still add Google and sign in', async () => {
      const email = freshEmail();
      expect((await register(email)).status).toBe(201);
      await userModel.updateOne({ email }, { isEmailVerified: true, status: UserStatus.ACTIVE });
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false' });
      const sub = googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(200);
      expect((await userModel.findOne({ email }).lean().exec())?.googleId).toBe(sub);
    });

    it('off: the admin bootstrap and an accepted invitation still create their accounts', async () => {
      setSwitches({ [KillSwitch.NEW_SIGNUPS]: 'false', [KillSwitch.GOOGLE_SIGNUP]: 'false' });
      const adminEmail = freshEmail();
      const managerEmail = freshEmail();

      // seeds/seed-admin.ts
      await usersService.create({
        email: adminEmail,
        password: PASSWORD,
        firstName: 'Bootstrap',
        lastName: 'Admin',
        role: UserRole.ADMIN,
      });
      // organizations-invitation.service.ts, once the invitee accepts
      await usersService.createLocationManager({
        email: managerEmail,
        password: 'pre-hashed-by-the-invitation-service',
        firstName: 'Invited',
        lastName: 'Manager',
        role: UserRole.LOCATION_MANAGER,
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        organizationId: new Types.ObjectId().toString(),
        assignedEstablishmentId: new Types.ObjectId().toString(),
      });

      expect(await userModel.countDocuments({ email: adminEmail, role: UserRole.ADMIN })).toBe(1);
      expect(
        await userModel.countDocuments({ email: managerEmail, role: UserRole.LOCATION_MANAGER }),
      ).toBe(1);
    });
  });

  // ─── FEATURE_GOOGLE_SIGNUP ──────────────────────────────────────────────────

  describe('FEATURE_GOOGLE_SIGNUP off', () => {
    beforeEach(() => {
      setSwitches({ [KillSwitch.GOOGLE_SIGNUP]: 'false' });
    });

    it('refuses a new Google account and writes nothing', async () => {
      const email = freshEmail();
      googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('GOOGLE_SIGNUP_UNAVAILABLE');
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it('refuses a Google takeover of a never-verified account', async () => {
      const email = await aPendingAccount();
      googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('GOOGLE_SIGNUP_UNAVAILABLE');
      expect((await userModel.findOne({ email }).lean().exec())?.status).toBe(UserStatus.PENDING);
    });

    it('lets an existing Google-only customer sign in (they have no password)', async () => {
      const customer = await aGoogleOnlyCustomer();
      googleVouchesFor(customer.email, customer.sub);

      const reply = await googleSignIn();

      expect(reply.status).toBe(200);
      expect((reply.body['user'] as Json)['userId']).toBe(customer.id);
    });

    it('leaves email sign-up open', async () => {
      const email = freshEmail();

      expect((await register(email)).status).toBe(201);
    });
  });

  // ─── FEATURE_GOOGLE_SIGN_IN ─────────────────────────────────────────────────

  describe('FEATURE_GOOGLE_SIGN_IN off', () => {
    it('refuses an existing Google customer before the token is checked, and records no sign-in', async () => {
      const customer = await aGoogleOnlyCustomer();
      const before = await userModel.findById(customer.id).lean().exec();
      setSwitches({ [KillSwitch.GOOGLE_SIGN_IN]: 'false' });
      googleVouchesFor(customer.email, customer.sub);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(reply.body['code']).toBe('GOOGLE_SIGN_IN_UNAVAILABLE');
      expect(verifyIdToken).not.toHaveBeenCalled();
      const after = await userModel.findById(customer.id).lean().exec();
      expect(after?.lastLoginAt).toEqual(before?.lastLoginAt);
      expect(after?.updatedAt).toEqual(before?.updatedAt);
    });

    it('refuses a new Google account too, with nothing written', async () => {
      setSwitches({ [KillSwitch.GOOGLE_SIGN_IN]: 'false' });
      const email = freshEmail();
      googleVouchesFor(email);

      const reply = await googleSignIn();

      expect(reply.status).toBe(403);
      expect(await userModel.countDocuments({ email })).toBe(0);
    });

    it('leaves password sign-in untouched', async () => {
      const email = freshEmail();
      expect((await register(email)).status).toBe(201);
      await userModel.updateOne({ email }, { isEmailVerified: true, status: UserStatus.ACTIVE });
      setSwitches({ [KillSwitch.GOOGLE_SIGN_IN]: 'false' });

      const reply = await call('POST', '/auth/login', { email, password: PASSWORD });

      expect(reply.status).toBe(200);
    });

    it('on again: the same customer signs in (read on every request, no restart)', async () => {
      const customer = await aGoogleOnlyCustomer();
      setSwitches({ [KillSwitch.GOOGLE_SIGN_IN]: 'false' });
      googleVouchesFor(customer.email, customer.sub);
      expect((await googleSignIn()).status).toBe(403);

      setSwitches({});

      expect((await googleSignIn()).status).toBe(200);
    });
  });
});
