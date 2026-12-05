/**
 * Access tokens are revocable - against a real MongoDB replica set, over HTTP.
 *
 * An access token lives 15 minutes. Before this suite, JwtStrategy took the
 * role from the token and ignored its `ver` claim, so a demoted administrator
 * kept admin access, and a password reset or "log out of all devices" left
 * every issued access token working, until expiry.
 *
 * The contract: on every request the account is the source of truth. The
 * token must be an access token, its subject must be an ACTIVE account, and
 * its `ver` must equal the account's `tokenRevocationVersion`; the role and
 * organisation claims are read from the account, not the token.
 *
 * The whole pipeline is real: the global ValidationPipe, AuthController,
 * UsersController, AuthService, UsersService, TokenService, JwtStrategy,
 * JwtAuthGuard, RolesGuard, AuthThrottlerGuard (throttling skipped), writing
 * to MongoDB, and SessionRevocationService on a real Redis. Only side channels
 * are stubbed (email capture, SMS, events, captcha, MFA, Google, file
 * storage).
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD (the local docker Redis, or
 * CI's redis service), as login-attempt-limit.integration.spec.ts does.
 *
 *   docker compose up -d mongodb mongo-init redis
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { generateKeyPairSync, randomBytes } from 'crypto';
import type { AddressInfo } from 'net';

import { classifySessionFailure, readApiError, UserRole, UserStatus } from '@foodwaste/shared';
import { INestApplication, UnauthorizedException } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule, JwtService } from '@nestjs/jwt';
import { getConnectionToken, getModelToken, MongooseModule } from '@nestjs/mongoose';
import { PassportModule } from '@nestjs/passport';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import cookieParser from 'cookie-parser';
import { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { TeamManagementController } from '../../admin/controllers/team-management.controller';
import { UserStatusController } from '../../admin/controllers/user-status.controller';
import {
  AdminAuditLog,
  AdminAuditLogSchema,
  type AdminAuditLogDocument,
} from '../../admin/schemas/admin-audit-log.schema';
import { AdminAuditService } from '../../admin/services/admin-audit.service';
import { TeamManagementService } from '../../admin/services/team-management.service';
import { UserManagementService } from '../../admin/services/user-management.service';
import { OrganizationsController } from '../../organizations/organizations.controller';
import { OrganizationsInvitationService } from '../../organizations/organizations-invitation.service';
import { OrganizationsService } from '../../organizations/organizations.service';
import {
  Organization,
  OrganizationSchema,
  type OrganizationDocument,
} from '../../organizations/schemas/organization.schema';
import {
  AdminUserBlockedEvent,
  AdminUserDeletedEvent,
  AdminUserStatusChangedEvent,
  AdminUserSuspendedEvent,
} from '../../common/events/admin-user.events';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../../common/services/phone-number.service';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { COOKIE_NAMES } from '../../common/utils/cookie-security.util';
import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import { EmailService } from '../../email/email.service';
import { RedisService } from '../../redis/redis.service';
import { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import { User, UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import { UsersController } from '../../users/user.controller';
import { UsersService } from '../../users/user.service';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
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
import { SessionRevocationService } from '../services/session-revocation.service';
import { TokenService } from '../services/token.service';
import { JwtStrategy } from '../strategies/jwt.strategie';
import { accessTokenSignOptions } from '../utils/access-token-keys';
import { ReauthenticationService } from '../services/reauthentication.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `access_revocation_it_${process.pid}_${Date.now()}`;

/** Satisfy the shared password policy; contain no personal information. */
const PASSWORD = 'Kq7@vW2!mZp9$Lx';
const NEW_PASSWORD = 'Rt4%nB8!xQw2&Zc';

/**
 * Stub for a collaborator outside the token path: every method is a no-op
 * mock, except the plain functions in `overrides`, which survive mock resets.
 */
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
  /** Each Set-Cookie header of the response. */
  setCookie: string[];
}
interface Session {
  accessToken: string;
  refreshToken: string;
}

/**
 * The whole suite runs in each configuration the access-token rollout passes
 * through (audit F-07, docs/runbooks/access-token-keys.md): HS256 with
 * JWT_SECRET, ES256 while HS256 is still accepted, and ES256 alone, the
 * production target once JWT_ACCEPT_LEGACY_HS256 is removed. The last column
 * says whether a token signed with JWT_SECRET still authenticates.
 *
 * Access tokens this suite forges by hand are signed with the mode's access
 * key (`signAccess`), so a test about claims is never decided by the
 * algorithm. The MFA step token is signed with JWT_SECRET, as in production.
 */
const ES256_PAIR = generateKeyPairSync('ec', {
  namedCurve: 'P-256',
  privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  publicKeyEncoding: { type: 'spki', format: 'pem' },
});
const ACCESS_TOKEN_MODES = [
  ['HS256 (legacy, no key pair)', 'HS256', {}, true],
  [
    'ES256 (key pair, HS256 still accepted)',
    'ES256',
    {
      JWT_ACCESS_PRIVATE_KEY: ES256_PAIR.privateKey,
      JWT_ACCESS_PUBLIC_KEY: ES256_PAIR.publicKey,
      JWT_ACCEPT_LEGACY_HS256: true,
    },
    true,
  ],
  [
    'ES256 only (key pair, legacy flag removed)',
    'ES256',
    {
      JWT_ACCESS_PRIVATE_KEY: ES256_PAIR.privateKey,
      JWT_ACCESS_PUBLIC_KEY: ES256_PAIR.publicKey,
    },
    false,
  ],
] as const;

describe.each(ACCESS_TOKEN_MODES)(
  'access tokens signed %s',
  (_mode, issuedAlgorithm, keyConfig, secretSignedTokensWork) => {
    describe('Access tokens are revocable - the account is the source of truth on every request', () => {
      let app: INestApplication;
      let baseUrl: string;
      let connection: Connection;
      let userModel: Model<UserDocument>;
      let usersService: UsersService;
      let tokenService: TokenService;
      let authService: AuthService;
      let jwtService: JwtService;
      let configService: ConfigService;
      let jwtStrategy: JwtStrategy;
      let refreshTokenModel: Model<RefreshTokenDocument>;
      let redisService: RedisService;
      let revocation: SessionRevocationService;
      let mfa: { checkAccountCode: jest.Mock };
      let mfaChallenges: MfaChallengeService;
      let auditLogModel: Model<AdminAuditLogDocument>;
      let organizationModel: Model<OrganizationDocument>;

      /** Tokens captured from outgoing email, by address and kind. */
      const verificationMail = new Map<string, string>();
      const resetMail = new Map<string, string>();
      const emailService = {
        sendVerificationEmail: jest.fn(async (user: { email: string }, token: string) => {
          verificationMail.set(user.email, token);
          const sent = await Promise.resolve(true);
          return sent;
        }),
        sendPasswordResetEmail: jest.fn(async (user: { email: string }, token: string) => {
          resetMail.set(user.email, token);
          const sent = await Promise.resolve(true);
          return sent;
        }),
      };

      let seq = 0;
      const freshEmail = (): string =>
        `revoke-it-${process.pid}-${Date.now()}-${++seq}@example.test`;

      const call = async (
        method: string,
        path: string,
        options: {
          body?: unknown;
          bearer?: string;
          cookie?: string;
          headers?: Record<string, string>;
        } = {},
      ): Promise<Reply> => {
        const res = await fetch(`${baseUrl}${path}`, {
          method,
          headers: {
            'content-type': 'application/json',
            ...(options.headers ?? {}),
            ...(options.bearer ? { authorization: `Bearer ${options.bearer}` } : {}),
            ...(options.cookie ? { cookie: options.cookie } : {}),
          },
          ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
        });
        const text = await res.text();
        const parsed = text ? (JSON.parse(text) as Json) : {};
        return { status: res.status, body: parsed, setCookie: res.headers.getSetCookie() };
      };

      /** True when the response tells the browser to delete the cookie `name`. */
      const clears = (reply: Reply, name: string): boolean =>
        reply.setCookie.some(
          header =>
            header.startsWith(`${name}=;`) &&
            (/Expires=Thu, 01 Jan 1970/i.test(header) || /Max-Age=0/i.test(header)),
        );

      const stored = async (email: string) => {
        const doc = await userModel.findOne({ email }).lean().exec();
        return doc;
      };

      /** Waits for a mail sent in the background after the HTTP reply. */
      const mailIn = async (box: Map<string, string>, email: string): Promise<string> => {
        const deadline = Date.now() + 2_000;
        while (!box.has(email) && Date.now() < deadline) {
          await new Promise(resolve => setTimeout(resolve, 25));
        }
        const token = box.get(email);
        if (token === undefined) {
          throw new Error(`no mail was sent to ${email}`);
        }
        return token;
      };

      /** A verified, active consumer and its first session, exactly as sign-up issues it. */
      const aConsumer = async (): Promise<{ id: string; email: string; session: Session }> => {
        const email = freshEmail();
        const reg = await call('POST', '/auth/register', {
          body: { email, password: PASSWORD, firstName: 'Revoke', lastName: 'Tester' },
        });
        expect(reg.status).toBe(201);
        const verified = await call('POST', '/auth/verify-email', {
          body: { token: await mailIn(verificationMail, email) },
        });
        expect(verified.status).toBe(200);
        const session = verified.body['tokens'] as Session;
        const doc = await stored(email);
        return { id: String(doc?._id), email, session };
      };

      /** A further session for the same account, as login or refresh would issue it now. */
      const anotherSession = async (email: string): Promise<Session> => {
        const doc = await stored(email);
        const pair = await tokenService.generateTokenPair(
          String(doc?._id),
          email,
          doc?.role as UserRole,
          undefined,
          undefined,
          undefined,
          doc?.tokenRevocationVersion ?? 0,
        );
        return { accessToken: pair.accessToken, refreshToken: pair.refreshToken };
      };

      /** The legitimate bootstrap path (seeds/seed-admin.ts), then a real session. */
      const anAdmin = async (): Promise<{ id: string; email: string; session: Session }> => {
        const email = freshEmail();
        const admin = await usersService.create({
          email,
          password: PASSWORD,
          firstName: 'Bootstrap',
          lastName: 'Admin',
          role: UserRole.ADMIN,
        });
        await usersService.verifyEmail(admin._id.toString());
        return { id: admin._id.toString(), email, session: await anotherSession(email) };
      };

      /** An authenticated read any signed-in account may make. */
      const profile = async (accessToken: string): Promise<Reply> => {
        const reply = await call('GET', '/users/profile', { bearer: accessToken });
        return reply;
      };

      /** A hand-made access token, signed the way this mode's backend signs them. */
      const signAccess = (
        payload: Record<string, unknown>,
        expiresIn: '5m' | '15m' | '-1m',
      ): string => jwtService.sign(payload, accessTokenSignOptions(configService, expiresIn));

      /** The `alg` a token's header names. */
      const algorithmOf = (token: string): string | undefined =>
        (
          JSON.parse(Buffer.from(token.split('.')[0] ?? '', 'base64url').toString()) as {
            alg?: string;
          }
        ).alg;

      /** An administrator-only read (`GET /users`, `@Roles(ADMIN)`). */
      const adminList = async (accessToken: string): Promise<Reply> => {
        const reply = await call('GET', '/users?page=1&limit=1', { bearer: accessToken });
        return reply;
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
          ...keyConfig,
        };

        const moduleRef = await Test.createTestingModule({
          imports: [
            ConfigModule.forRoot({ isGlobal: true, ignoreEnvFile: true, load: [() => config] }),
            MongooseModule.forRoot(MONGO_URI, { dbName: DB_NAME }),
            MongooseModule.forFeature([
              { name: User.name, schema: UserSchema },
              { name: RefreshToken.name, schema: RefreshTokenSchema },
              { name: AdminAuditLog.name, schema: AdminAuditLogSchema },
              { name: Organization.name, schema: OrganizationSchema },
            ]),
            PassportModule,
            // The module secret is JWT_SECRET, as in AuthModule: the MFA step
            // token is signed with it, which is why it must never authenticate.
            JwtModule.register({ secret: config.JWT_SECRET }),
            ThrottlerModule.forRoot({
              throttlers: [{ ttl: 60_000, limit: 1 }],
              skipIf: () => true,
            }),
          ],
          controllers: [
            AuthController,
            UsersController,
            UserStatusController,
            // The other writers of an account's status: removing a team member,
            // and an owner removing a point (its location managers).
            TeamManagementController,
            OrganizationsController,
          ],
          providers: [
            AuthService,
            ReauthenticationService,
            UsersService,
            TokenService,
            JwtStrategy,
            // Real, on a real Redis: the list of ended sessions JwtStrategy reads.
            RedisService,
            SessionRevocationService,
            PasswordPolicyService,
            // Real: the password reset and change paths under test use its results.
            PasswordHistoryService,
            PhoneNumberService,
            RegexSecurityUtil,
            { provide: EmailService, useValue: emailService },
            { provide: SmsNotificationService, useValue: sideChannel() },
            // A side channel: no listener runs, so a refusal after a status
            // change comes from the account read alone, not from ended sessions.
            { provide: EventBusService, useValue: sideChannel() },
            // The admin status route (PATCH /users/:id/status) and its audit row.
            UserManagementService,
            AdminAuditService,
            TeamManagementService,
            OrganizationsService,
            { provide: OrganizationsInvitationService, useValue: sideChannel() },
            // Read only by the overview, which no test calls.
            { provide: getModelToken('Order'), useValue: {} },
            // Rate limiting is not under test: every sign-in is allowed.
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
                  const check = await Promise.resolve({
                    allowed: true,
                    captchaRequired: false,
                    remainingAttempts: 10,
                  });
                  return check;
                },
              }),
            },
            { provide: CaptchaService, useValue: sideChannel() },
            { provide: CsrfService, useValue: sideChannel() },
            { provide: MfaService, useValue: sideChannel() },
            // Real: the sign-in gate (two-step verification off here, so it issues nothing).
            MfaChallengeService,
            { provide: GoogleAuthService, useValue: sideChannel() },
            { provide: MerchantAccountService, useValue: sideChannel() },
            { provide: SupabaseStorageService, useValue: sideChannel() },
          ],
        }).compile();

        app = moduleRef.createNestApplication({ logger: false });
        app.use(cookieParser(randomBytes(32).toString('hex')));
        app.useGlobalPipes(createAppValidationPipe());
        await app.listen(0);
        const { port } = app.getHttpServer().address() as AddressInfo;
        baseUrl = `http://127.0.0.1:${port}`;

        connection = moduleRef.get<Connection>(getConnectionToken());
        userModel = moduleRef.get<Model<UserDocument>>(getModelToken(User.name));
        usersService = moduleRef.get(UsersService);
        tokenService = moduleRef.get(TokenService);
        authService = moduleRef.get(AuthService);
        jwtService = moduleRef.get(JwtService);
        configService = moduleRef.get(ConfigService);
        jwtStrategy = moduleRef.get(JwtStrategy);
        refreshTokenModel = moduleRef.get<Model<RefreshTokenDocument>>(
          getModelToken(RefreshToken.name),
        );
        redisService = moduleRef.get(RedisService);
        revocation = moduleRef.get(SessionRevocationService);
        mfa = moduleRef.get(MfaService) as unknown as { checkAccountCode: jest.Mock };
        mfaChallenges = moduleRef.get(MfaChallengeService);
        auditLogModel = moduleRef.get<Model<AdminAuditLogDocument>>(
          getModelToken(AdminAuditLog.name),
        );
        organizationModel = moduleRef.get<Model<OrganizationDocument>>(
          getModelToken(Organization.name),
        );
        // Fail rather than pass on the in-process fallback.
        expect(redisService.isConnected()).toBe(true);
      });

      afterAll(async () => {
        if (redisService?.isConnected() && refreshTokenModel) {
          const families = await refreshTokenModel.distinct('familyId');
          if (families.length > 0) {
            const redis = await redisService.getClient();
            await redis.del(families.map(family => `auth:ended-session:${String(family)}`));
          }
        }
        await connection?.dropDatabase();
        await app?.close();
      });

      // ─── Role and account state come from the account ──────────────────────────

      describe('role and account state', () => {
        it('an administrator demoted by another administrator loses admin access on the next request', async () => {
          const demoted = await anAdmin();
          const other = await anAdmin();
          expect((await adminList(demoted.session.accessToken)).status).toBe(200);

          const demotion = await call('PATCH', `/users/${demoted.id}`, {
            body: { role: UserRole.CONSUMER },
            bearer: other.session.accessToken,
          });
          expect(demotion.status).toBe(200);

          expect((await adminList(demoted.session.accessToken)).status).toBe(403);
          expect((await profile(demoted.session.accessToken)).status).toBe(200);
        });

        it('a genuinely signed token claiming admin for a consumer grants no admin access', async () => {
          const consumer = await aConsumer();
          const doc = await stored(consumer.email);
          const pair = await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.ADMIN,
            undefined,
            undefined,
            undefined,
            doc?.tokenRevocationVersion ?? 0,
          );

          expect((await adminList(pair.accessToken)).status).toBe(403);
          expect((await profile(pair.accessToken)).status).toBe(200);
        });

        it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED])(
          'a %s account is refused on the very next request, with no listener',
          async status => {
            const admin = await anAdmin();
            const consumer = await aConsumer();
            expect((await profile(consumer.session.accessToken)).status).toBe(200);
            const versionBefore = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;

            const change = await call('PATCH', `/users/${consumer.id}/status`, {
              body: { status, reason: 'Support ticket 4411' },
              bearer: admin.session.accessToken,
            });
            expect(change.status).toBe(200);

            // Nothing listens to the status event here: the one bump is the
            // status write's own. The reply follows that write, and both
            // tokens are refused by the account read every request makes.
            expect((await stored(consumer.email))?.tokenRevocationVersion ?? 0).toBe(
              versionBefore + 1,
            );
            const access = await profile(consumer.session.accessToken);
            expect(access.status).toBe(401);
            expect(readApiError(access.body).code).toBe('ACCOUNT_INACTIVE');
            const refresh = await call('POST', '/auth/refresh', {
              body: { refreshToken: consumer.session.refreshToken },
            });
            // 403, not 401: the client shows the suspended screen, not sign-in.
            expect(refresh.status).toBe(403);
            expect(readApiError(refresh.body).code).toBe('ACCOUNT_INACTIVE');
          },
        );

        // The listener that ends the sessions runs after the reply and only
        // logs a failure. The status write itself must end them, or setting
        // the account back to ACTIVE would bring every old token back.
        it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.PENDING])(
          'set to %s and back to ACTIVE with no listener: the old tokens stay refused',
          async status => {
            const admin = await anAdmin();
            const consumer = await aConsumer();
            const versionBefore = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;

            for (const next of [status, UserStatus.ACTIVE]) {
              const change = await call('PATCH', `/users/${consumer.id}/status`, {
                body: { status: next, reason: 'Support ticket 4411' },
                bearer: admin.session.accessToken,
              });
              expect(change.status).toBe(200);
            }

            const doc = await stored(consumer.email);
            expect(doc?.status).toBe(UserStatus.ACTIVE);
            // One bump: the reopening ends nothing.
            expect(doc?.tokenRevocationVersion ?? 0).toBe(versionBefore + 1);
            const access = await profile(consumer.session.accessToken);
            expect(access.status).toBe(401);
            expect(readApiError(access.body).code).toBe('SESSION_EXPIRED');
            const refresh = await call('POST', '/auth/refresh', {
              body: { refreshToken: consumer.session.refreshToken },
            });
            expect(refresh.status).toBe(401);
            // A new sign-in is issued at the bumped version and works.
            const login = await call('POST', '/auth/login', {
              body: { email: consumer.email, password: PASSWORD },
            });
            expect(login.status).toBe(200);
            const fresh = login.body['tokens'] as Session;
            expect((await profile(fresh.accessToken)).status).toBe(200);
          },
        );

        /** Set back to ACTIVE by an administrator, as support would reopen it. */
        const reopen = async (adminToken: string, id: string): Promise<void> => {
          const reply = await call('PATCH', `/users/${id}/status`, {
            body: { status: UserStatus.ACTIVE, reason: 'Support ticket 4411' },
            bearer: adminToken,
          });
          expect(reply.status).toBe(200);
        };

        /** The session's access and refresh tokens are both refused. */
        const expectEnded = async (session: Session): Promise<void> => {
          const access = await profile(session.accessToken);
          expect([access.status, readApiError(access.body).code]).toEqual([401, 'SESSION_EXPIRED']);
          const refresh = await call('POST', '/auth/refresh', {
            body: { refreshToken: session.refreshToken },
          });
          expect(refresh.status).toBe(401);
        };

        it('a removed team member, set back to ACTIVE, gets none of the old tokens back', async () => {
          const admin = await anAdmin();
          const member = await anAdmin();
          await userModel.updateOne({ _id: member.id }, { $set: { permissions: ['users.read'] } });
          const versionBefore = (await stored(member.email))?.tokenRevocationVersion ?? 0;

          const removed = await call('DELETE', `/admin/team/${member.id}`, {
            bearer: admin.session.accessToken,
          });
          expect(removed.status).toBe(200);

          const doc = await stored(member.email);
          expect(doc?.status).toBe(UserStatus.BLOCKED);
          expect(doc?.permissions ?? []).toEqual([]);
          expect(doc?.tokenRevocationVersion ?? 0).toBe(versionBefore + 1);
          const audit = await auditLogModel
            .find({ targetType: 'user', targetId: member.id })
            .lean()
            .exec();
          expect(audit.map(row => [row.action, String(row.adminId)])).toEqual([
            ['user_blocked', admin.id],
          ]);

          await reopen(admin.session.accessToken, member.id);
          await expectEnded(member.session);
          // Reopened with no permissions: a status change does not undo the removal.
          expect((await stored(member.email))?.permissions ?? []).toEqual([]);
        });

        it('location managers of a point the owner removes are suspended, and stay signed out once reopened', async () => {
          const admin = await anAdmin();
          const owner = await aConsumer();
          await userModel.updateOne({ _id: owner.id }, { $set: { role: UserRole.MERCHANT } });
          const removedPoint = new Types.ObjectId();
          const org = await organizationModel.create({
            name: 'Revocation Org',
            ownerId: new Types.ObjectId(owner.id),
            status: 'active',
            establishmentIds: [removedPoint, new Types.ObjectId()],
          });
          const manager = await aConsumer();
          const closed = await aConsumer();
          const blocked = await aConsumer();
          await userModel.updateMany(
            { _id: { $in: [manager.id, closed.id, blocked.id] } },
            { $set: { role: UserRole.LOCATION_MANAGER, assignedEstablishmentId: removedPoint } },
          );
          // A manager whose account was already closed stays closed.
          await userModel.updateOne(
            { _id: closed.id },
            { $set: { status: UserStatus.DELETED, deletedAt: new Date() } },
          );
          // A blocked manager is not softened to suspended.
          await userModel.updateOne({ _id: blocked.id }, { $set: { status: UserStatus.BLOCKED } });
          const versionBefore = (await stored(manager.email))?.tokenRevocationVersion ?? 0;
          const blockedVersion = (await stored(blocked.email))?.tokenRevocationVersion ?? 0;

          const removed = await call(
            'DELETE',
            `/organizations/${String(org._id)}/establishments/${String(removedPoint)}`,
            { bearer: owner.session.accessToken },
          );
          expect(removed.status).toBe(200);

          const doc = await stored(manager.email);
          expect(doc?.status).toBe(UserStatus.SUSPENDED);
          expect(doc?.tokenRevocationVersion ?? 0).toBe(versionBefore + 1);
          expect((await stored(closed.email))?.status).toBe(UserStatus.DELETED);
          const blockedDoc = await stored(blocked.email);
          expect(blockedDoc?.status).toBe(UserStatus.BLOCKED);
          expect(blockedDoc?.tokenRevocationVersion ?? 0).toBe(blockedVersion);

          await reopen(admin.session.accessToken, manager.id);
          await expectEnded(manager.session);
        });

        it('a deleted account is refused on the next request', async () => {
          const admin = await anAdmin();
          const consumer = await aConsumer();

          const remove = await call('DELETE', `/users/${consumer.id}`, {
            bearer: admin.session.accessToken,
          });
          expect(remove.status).toBeLessThan(300);

          expect((await profile(consumer.session.accessToken)).status).toBe(401);
        });
      });

      // ─── Revocation ends every issued access token at once ─────────────────────

      describe('revocation', () => {
        it('resetting the password ends existing access tokens at once', async () => {
          const consumer = await aConsumer();
          expect((await profile(consumer.session.accessToken)).status).toBe(200);

          const forgot = await call('POST', '/auth/forgot-password', {
            body: { email: consumer.email },
          });
          expect(forgot.status).toBe(200);
          const reset = await call('POST', '/auth/reset-password', {
            body: { token: await mailIn(resetMail, consumer.email), newPassword: NEW_PASSWORD },
          });
          expect(reset.status).toBe(200);

          expect((await profile(consumer.session.accessToken)).status).toBe(401);
        });

        it('changing the password ends the access tokens of every session', async () => {
          const consumer = await aConsumer();
          const second = await anotherSession(consumer.email);
          expect((await profile(second.accessToken)).status).toBe(200);

          const change = await call('PATCH', '/users/me/password', {
            body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
            bearer: consumer.session.accessToken,
          });
          expect(change.status).toBe(200);

          expect((await profile(second.accessToken)).status).toBe(401);
          expect((await profile(consumer.session.accessToken)).status).toBe(401);
        });

        it.each([
          ['a mobile client (bearer only)', false],
          ['a web client (its refresh-token cookie sent along)', true],
        ])(
          'log out of all devices, from %s, ends the access and refresh tokens of every device',
          async (_client, withCookie) => {
            const consumer = await aConsumer();
            const other = await anotherSession(consumer.email);
            expect((await profile(other.accessToken)).status).toBe(200);

            const logoutAll = await call('POST', '/auth/logout-all', {
              bearer: consumer.session.accessToken,
              // Re-authentication first (V8): the account's password.
              body: { currentPassword: PASSWORD },
              ...(withCookie
                ? { cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${consumer.session.refreshToken}` }
                : {}),
            });
            expect(logoutAll.status).toBe(200);

            // Refresh first: it isolates the refresh-token revocation from the
            // access-token one, which are separate defects.
            const refresh = await call('POST', '/auth/refresh', {
              body: { refreshToken: other.refreshToken },
            });
            expect(refresh.status).toBe(401);
            expect((await profile(other.accessToken)).status).toBe(401);
            expect((await profile(consumer.session.accessToken)).status).toBe(401);
          },
        );
      });

      // ─── Only an access token for a live account authenticates ─────────────────

      describe('token shape', () => {
        it('the MFA step token cannot be used as an access token', async () => {
          const consumer = await aConsumer();
          const mfaStepToken = jwtService.sign(
            { sub: consumer.id, purpose: 'mfa' },
            { expiresIn: '5m' },
          );

          expect((await profile(mfaStepToken)).status).toBe(401);
        });

        it('a token without a revocation version is refused', async () => {
          const consumer = await aConsumer();
          const unversioned = signAccess(
            { sub: consumer.id, email: consumer.email, role: UserRole.CONSUMER },
            '5m',
          );

          expect((await profile(unversioned)).status).toBe(401);
        });

        it('a token whose subject is not an account is refused', async () => {
          const pair = await tokenService.generateTokenPair(
            new Types.ObjectId().toString(),
            freshEmail(),
            UserRole.CONSUMER,
          );

          expect((await profile(pair.accessToken)).status).toBe(401);
        });

        // Production 2026-10-28: every expired access token answered
        // LINK_INVALID ("This link is invalid or has expired."), the email-link
        // code, so the logs read as broken links instead of the routine
        // expiry the apps refresh.
        it('an expired access token says the session expired, not that a link is invalid', async () => {
          const consumer = await aConsumer();
          const pair = await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.CONSUMER,
          );
          const {
            iat: _iat,
            exp: _exp,
            ...claims
          } = jwtService.decode<Record<string, unknown>>(pair.accessToken);
          const expired = signAccess(claims, '-1m');

          const reply = await profile(expired);

          expect(reply.status).toBe(401);
          expect(reply.body['code']).toBe('SESSION_EXPIRED');
        });

        it('a token that is not a signed token says the session expired', async () => {
          const reply = await profile('not.a.token');

          expect(reply.status).toBe(401);
          expect(reply.body['code']).toBe('SESSION_EXPIRED');
        });

        it('a request with no token asks to sign in', async () => {
          const reply = await call('GET', '/users/profile');

          expect(reply.status).toBe(401);
          expect(reply.body['code']).toBe('AUTH_REQUIRED');
        });
      });

      // ─── Nothing changes for an unchanged account ──────────────────────────────

      describe('the account language (email language)', () => {
        /** The stored language once the fire-and-forget write has landed. */
        const languageOf = async (email: string, expected: string | undefined) => {
          for (let attempt = 0; attempt < 40; attempt += 1) {
            const doc = await stored(email);
            const language = (doc as { preferences?: { language?: string } } | null)?.preferences
              ?.language;
            if (language === expected) {
              return language;
            }
            await new Promise(resolve => setTimeout(resolve, 25));
          }
          const doc = await stored(email);
          return (doc as { preferences?: { language?: string } } | null)?.preferences?.language;
        };

        it('signing up from a French app stores French before the verification email goes out', async () => {
          const email = freshEmail();
          const reg = await call('POST', '/auth/register', {
            body: { email, password: PASSWORD, firstName: 'Langue', lastName: 'Test' },
            headers: { 'accept-language': 'fr' },
          });

          expect(reg.status).toBe(201);
          expect(await languageOf(email, 'fr')).toBe('fr');
          const mailed = emailService.sendVerificationEmail.mock.calls.find(
            ([sentTo]) => (sentTo as { email: string }).email === email,
          )?.[0] as { preferences?: { language?: string } } | undefined;
          expect(mailed?.preferences?.language).toBe('fr');
        });

        it('signing in from an Arabic app switches the stored language, a refresh picks up a later switch', async () => {
          const consumer = await aConsumer();

          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
            headers: { 'accept-language': 'ar' },
          });
          expect(login.status).toBe(200);
          expect(await languageOf(consumer.email, 'ar')).toBe('ar');

          const refresh = await call('POST', '/auth/refresh', {
            body: { refreshToken: consumer.session.refreshToken },
            headers: { 'accept-language': 'fr-TN' },
          });
          expect(refresh.status).toBe(200);
          expect(await languageOf(consumer.email, 'fr')).toBe('fr');
        });

        it('a request naming no supported language changes nothing', async () => {
          const consumer = await aConsumer();
          await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
            headers: { 'accept-language': 'ar' },
          });
          expect(await languageOf(consumer.email, 'ar')).toBe('ar');

          await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
            headers: { 'accept-language': 'de-DE' },
          });
          await new Promise(resolve => setTimeout(resolve, 200));

          expect(await languageOf(consumer.email, 'ar')).toBe('ar');
        });
      });

      describe('unchanged accounts', () => {
        it('issues access tokens with the configured algorithm, and they work', async () => {
          const consumer = await aConsumer();
          const header = JSON.parse(
            Buffer.from(consumer.session.accessToken.split('.')[0] ?? '', 'base64url').toString(),
          ) as { alg?: string };

          expect(header.alg).toBe(issuedAlgorithm);
          expect((await profile(consumer.session.accessToken)).status).toBe(200);
        });

        it('the same token keeps working, and a session refreshed afterwards works too', async () => {
          const consumer = await aConsumer();

          expect((await profile(consumer.session.accessToken)).status).toBe(200);
          expect((await profile(consumer.session.accessToken)).status).toBe(200);

          const refresh = await call('POST', '/auth/refresh', {
            body: { refreshToken: consumer.session.refreshToken },
          });
          expect(refresh.status).toBe(200);
          const renewed = (refresh.body['tokens'] ??
            refresh.body['data'] ??
            refresh.body) as Session;
          expect(algorithmOf(renewed.accessToken)).toBe(issuedAlgorithm);
          expect((await profile(renewed.accessToken)).status).toBe(200);
        });

        it('signing in with a password issues the configured algorithm, and the token works', async () => {
          const consumer = await aConsumer();

          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
          });
          expect(login.status).toBe(200);
          const session = login.body['tokens'] as Session;

          expect(algorithmOf(session.accessToken)).toBe(issuedAlgorithm);
          expect((await profile(session.accessToken)).status).toBe(200);
        });

        // What anyone who read JWT_SECRET (it sat in Vercel's environment)
        // could mint: the account's real claims, signed HS256 with that secret.
        // Its status per mode is the reason JWT_ACCEPT_LEGACY_HS256 must go.
        it(`a token signed with JWT_SECRET ${secretSignedTokensWork ? 'still authenticates' : 'is refused'}`, async () => {
          const consumer = await aConsumer();
          const {
            iat: _iat,
            exp: _exp,
            ...claims
          } = jwtService.decode<Record<string, unknown>>(consumer.session.accessToken);
          const secretSigned = jwtService.sign(claims, { expiresIn: '5m' });

          expect(algorithmOf(secretSigned)).toBe('HS256');
          expect((await profile(secretSigned)).status).toBe(secretSignedTokensWork ? 200 : 401);
          // The account's own ES256/HS256 session is untouched either way.
          expect((await profile(consumer.session.accessToken)).status).toBe(200);
        });

        it('an e-mail change does not end the session: the subject is the account id', async () => {
          const consumer = await aConsumer();
          const renamed = freshEmail();
          await userModel.updateOne({ _id: consumer.id }, { $set: { email: renamed } });

          const reply = await profile(consumer.session.accessToken);

          expect(reply.status).toBe(200);
          expect(JSON.stringify(reply.body)).toContain(renamed);
        });
      });

      // ─── The email is matched without regard to case ───────────────────────────

      describe('email case', () => {
        // The same address as typed on a phone keyboard: a capital first
        // letter, a shouted domain, a stray space.
        const variants = (email: string): string[] => {
          const [local = '', domain = ''] = email.split('@');
          return [
            email,
            email.toUpperCase(),
            `${local.charAt(0).toUpperCase()}${local.slice(1)}@${domain.toUpperCase()}`,
            ` ${email} `,
          ];
        };

        it('an account registered in mixed case is stored in lower case and signs in with any case', async () => {
          const email = freshEmail();
          const reg = await call('POST', '/auth/register', {
            body: {
              email: email.toUpperCase(),
              password: PASSWORD,
              firstName: 'Case',
              lastName: 'Test',
            },
          });
          expect(reg.status).toBe(201);
          await call('POST', '/auth/verify-email', {
            body: { token: await mailIn(verificationMail, email) },
          });
          expect(await userModel.collection.countDocuments({ email })).toBe(1);

          for (const typed of variants(email)) {
            const login = await call('POST', '/auth/login', {
              body: { email: typed, password: PASSWORD },
            });
            expect({ typed, status: login.status }).toEqual({ typed, status: 200 });
          }
        });

        it('a driver created with a mixed-case email signs in with any case', async () => {
          const email = freshEmail();
          const created = await usersService.create({
            email: `  ${email.toUpperCase()} `,
            password: PASSWORD,
            firstName: 'Mehdi',
            lastName: 'Driver',
            role: UserRole.DRIVER,
          });
          await usersService.verifyEmail(created._id.toString());
          expect((await stored(email))?.email).toBe(email);

          for (const typed of variants(email)) {
            const login = await call('POST', '/auth/login', {
              body: { email: typed, password: PASSWORD },
            });
            expect({ typed, status: login.status }).toEqual({ typed, status: 200 });
          }
        });

        it('a second registration that differs only in case is refused, and leaves one account', async () => {
          const email = freshEmail();
          const first = await call('POST', '/auth/register', {
            body: { email, password: PASSWORD, firstName: 'Case', lastName: 'One' },
          });
          expect(first.status).toBe(201);

          const second = await call('POST', '/auth/register', {
            body: {
              email: email.toUpperCase(),
              password: PASSWORD,
              firstName: 'Case',
              lastName: 'Two',
            },
          });

          expect(second.status).toBe(409);
          expect(
            await userModel.collection.countDocuments({
              email: { $regex: `^${email.replace(/[.+-]/g, '\\$&')}$`, $options: 'i' },
            }),
          ).toBe(1);
        });
      });

      // ─── Flows that revoke and re-issue in the same request ────────────────────

      describe('flows that revoke and re-issue', () => {
        it('completing a forced password change returns tokens that work, and ends the old ones', async () => {
          // As driver onboarding and team invitations leave a new account.
          const account = await aConsumer();
          await userModel.updateOne(
            { _id: account.id },
            { $set: { requiresPasswordChange: true } },
          );

          const change = await call('POST', '/auth/force-password-change', {
            body: { newPassword: NEW_PASSWORD },
            bearer: account.session.accessToken,
          });
          expect(change.status).toBe(200);
          const issued = change.body['data'] as Session;

          expect((await profile(issued.accessToken)).status).toBe(200);
          const refresh = await call('POST', '/auth/refresh', {
            body: { refreshToken: issued.refreshToken },
          });
          expect(refresh.status).toBe(200);
          expect((await profile(account.session.accessToken)).status).toBe(401);
        });

        it('signing in after a revocation issues tokens that work', async () => {
          const consumer = await aConsumer();
          const logoutAll = await call('POST', '/auth/logout-all', {
            bearer: consumer.session.accessToken,
            // Re-authentication first (V8): the account's password.
            body: { currentPassword: PASSWORD },
          });
          expect(logoutAll.status).toBe(200);

          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
          });
          expect(login.status).toBe(200);
          const fresh = login.body['tokens'] as Session;

          expect((await profile(fresh.accessToken)).status).toBe(200);
          const refresh = await call('POST', '/auth/refresh', {
            body: { refreshToken: fresh.refreshToken },
          });
          expect(refresh.status).toBe(200);
        });
      });

      // ─── Side effects that must hold ──────────────────────────────────────────

      describe('side effects', () => {
        it('log out of all devices marks every stored refresh token revoked', async () => {
          const consumer = await aConsumer();
          await anotherSession(consumer.email);
          expect(
            await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
          ).toBe(2);

          const logoutAll = await call('POST', '/auth/logout-all', {
            bearer: consumer.session.accessToken,
            // Re-authentication first (V8): the account's password.
            body: { currentPassword: PASSWORD },
          });
          expect(logoutAll.status).toBe(200);

          expect(
            await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
          ).toBe(0);
        });

        it('log out of all devices does not answer success when the revocation fails', async () => {
          const consumer = await aConsumer();
          // Local MongoDB cannot inject a write failure (no fail points), so the
          // one write that ends every access token is made to fail here.
          jest
            .spyOn(usersService, 'incrementTokenRevocationVersion')
            .mockRejectedValueOnce(new Error('simulated write failure'));

          const logoutAll = await call('POST', '/auth/logout-all', {
            bearer: consumer.session.accessToken,
            // Re-authentication first (V8): the account's password.
            body: { currentPassword: PASSWORD },
          });

          expect(logoutAll.status).toBeGreaterThanOrEqual(500);
          expect(JSON.stringify(logoutAll.body)).not.toContain('Logged out from all devices');
        });

        it('a refused refresh clears the browser session cookies', async () => {
          const consumer = await aConsumer();
          const browser = await anotherSession(consumer.email);
          const logoutAll = await call('POST', '/auth/logout-all', {
            bearer: consumer.session.accessToken,
            // Re-authentication first (V8): the account's password.
            body: { currentPassword: PASSWORD },
          });
          expect(logoutAll.status).toBe(200);

          const refresh = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${browser.refreshToken}`,
          });

          expect(refresh.status).toBe(401);
          expect(clears(refresh, COOKIE_NAMES.ACCESS_TOKEN)).toBe(true);
          expect(clears(refresh, COOKIE_NAMES.REFRESH_TOKEN)).toBe(true);
        });

        it('the MFA step token cannot log anyone out', async () => {
          const consumer = await aConsumer();
          const mfaStepToken = jwtService.sign(
            { sub: consumer.id, purpose: 'mfa' },
            { expiresIn: '5m' },
          );

          const logout = await call('POST', '/auth/logout', { bearer: mfaStepToken });
          expect(logout.status).toBe(200); // logout always answers 200, by design

          expect(
            await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
          ).toBe(1);
          expect((await profile(consumer.session.accessToken)).status).toBe(200);
        });
      });

      // ─── single-device sign-out ends exactly that device's session ─────────────

      describe('signing out one device', () => {
        const refreshWith = async (session: Session): Promise<number> => {
          const reply = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${session.refreshToken}`,
          });
          return reply.status;
        };

        /** A consumer signed in on two devices: `phone` and `laptop`. */
        const onTwoDevices = async () => {
          const consumer = await aConsumer();
          const laptop = await anotherSession(consumer.email);
          return { consumer, phone: consumer.session, laptop };
        };

        it('a browser (refresh cookie only) ends its own session, and only that one', async () => {
          // The web client sends cookies and no Authorization header. Before, the
          // user was read from that header alone, so this ended nothing.
          const { phone, laptop } = await onTwoDevices();

          const logout = await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
          });

          expect(logout.status).toBe(200);
          expect(await refreshWith(laptop)).toBe(401);
          expect(await refreshWith(phone)).toBe(200);
        });

        it('the app (Authorization header only) ends its own session, not the browser one', async () => {
          // The app sends no refresh token. Before, that took the all-devices
          // branch: signing out of the phone signed the laptop out too.
          const { phone, laptop } = await onTwoDevices();

          const logout = await call('POST', '/auth/logout', { bearer: phone.accessToken });

          expect(logout.status).toBe(200);
          expect(await refreshWith(phone)).toBe(401);
          expect(await refreshWith(laptop)).toBe(200);
        });

        it('a browser whose refresh cookie is scoped elsewhere is identified by its access cookie', async () => {
          const { phone, laptop } = await onTwoDevices();

          await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.ACCESS_TOKEN}=${laptop.accessToken}`,
          });

          expect(await refreshWith(laptop)).toBe(401);
          expect(await refreshWith(phone)).toBe(200);
        });

        it('an access token issued before tokens named their session signs out every device', async () => {
          const { consumer, phone, laptop } = await onTwoDevices();
          const doc = await stored(consumer.email);
          const withoutSession = signAccess(
            { sub: consumer.id, ver: doc?.tokenRevocationVersion ?? 0 },
            '15m',
          );

          await call('POST', '/auth/logout', { bearer: withoutSession });

          expect(await refreshWith(phone)).toBe(401);
          expect(await refreshWith(laptop)).toBe(401);
        });

        it('a refresh cookie that is not ours signs nobody out', async () => {
          const { phone, laptop } = await onTwoDevices();
          const forged = new JwtService({ secret: 'not-the-refresh-secret-0123456789' }).sign({
            sub: (await stored((await aConsumer()).email))?._id.toString(),
            familyId: 'any-family',
          });

          const logout = await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${forged}`,
          });

          expect(logout.status).toBe(200);
          expect(await refreshWith(phone)).toBe(200);
          expect(await refreshWith(laptop)).toBe(200);
        });

        it.each([
          ['after the token was validated, before it was rotated', 'before'],
          ['after the token was rotated, before the new one was stored', 'after'],
        ])('a sign-out that lands %s is not undone by the refresh', async (_label, moment) => {
          const { consumer, laptop } = await onTwoDevices();
          const session = await authService.readRefreshSession(laptop.refreshToken);
          if (session === null) {
            throw new Error('fixture refresh token did not name its session');
          }
          const signOut = async (): Promise<void> => {
            await call('POST', '/auth/logout', {
              cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
            });
          };
          // The real rotation, with the sign-out placed where a concurrent
          // request could land.
          const rotate = tokenService.rotateToken.bind(tokenService);
          const spy = jest.spyOn(tokenService, 'rotateToken').mockImplementationOnce(async jti => {
            if (moment === 'before') {
              await signOut();
            }
            const rotated = await rotate(jti);
            if (moment === 'after') {
              await signOut();
            }
            return rotated;
          });

          try {
            await expect(
              authService.refreshTokens(consumer.id, laptop.refreshToken),
            ).rejects.toBeInstanceOf(UnauthorizedException);
          } finally {
            spy.mockRestore();
          }

          // No token of the signed-out session is left usable, the one the
          // racing refresh stored included.
          expect(
            await refreshTokenModel.countDocuments({
              userId: consumer.id,
              familyId: session.sessionId,
              isRevoked: false,
            }),
          ).toBe(0);
          expect((await tokenService.findLiveSessionIds([session])).size).toBe(0);
        });

        it('a signed-out session cannot be resumed with an older token of the same session', async () => {
          // The refresh rotated the first token out; the sign-out must also mark
          // that rotated token, or presenting it would look like a retried refresh.
          const { laptop } = await onTwoDevices();
          const refreshed = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
          });
          expect(refreshed.status).toBe(200);
          const current = (refreshed.body['tokens'] ??
            refreshed.body['data'] ??
            refreshed.body) as Session;

          await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${current.refreshToken}`,
          });

          expect(await refreshWith(current)).toBe(401);
          expect(await refreshWith(laptop)).toBe(401);
        });
      });

      // ─── What the session's failures mean to a client ───────────────────────────
      //
      // The web client decides with classifySessionFailure (@foodwaste/shared)
      // whether a failed check ends the session, marks the account disabled, or
      // says nothing about it. Ending a session on a "transient" answer bounced
      // merchants to /login whenever the backend was down; keeping one on a
      // "session-over" answer leaves a dead session signed in. So the server's
      // real answers go through the real classifier here, read the way the
      // client reads them (readApiError).

      describe("what the session's failures mean to a client", () => {
        const meaning = (reply: Reply) =>
          classifySessionFailure(reply.status, readApiError(reply.body).code);
        const refreshWithCookie = async (refreshToken: string) => {
          const reply = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${refreshToken}`,
          });
          return reply;
        };

        it('a browser that never signed in: the check is refused, the refresh can never succeed', async () => {
          const me = await call('GET', '/auth/me');
          expect(me.status).toBe(401);
          expect(meaning(me)).toBe('session-over');

          const refresh = await call('POST', '/auth/refresh');
          expect(refresh.status).toBe(400);
          expect(readApiError(refresh.body).code).toBe('REFRESH_TOKEN_MISSING');
          expect(meaning(refresh)).toBe('session-over');
        });

        it('a refresh cookie that is not a token: the session is over', async () => {
          const refresh = await refreshWithCookie('not-a-token');

          expect(refresh.status).toBe(400);
          expect(readApiError(refresh.body).code).toBe('SESSION_EXPIRED');
          expect(meaning(refresh)).toBe('session-over');
        });

        it('a session signed out on this device: its refresh cookie is over', async () => {
          const consumer = await aConsumer();
          const browser = await anotherSession(consumer.email);
          const logout = await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${browser.refreshToken}`,
          });
          expect(logout.status).toBe(200);

          const refresh = await refreshWithCookie(browser.refreshToken);
          expect(refresh.status).toBe(401);
          expect(meaning(refresh)).toBe('session-over');
        });

        it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED])(
          'an account set to %s: the refresh says it is disabled, not that the token expired',
          async status => {
            const consumer = await aConsumer();
            const browser = await anotherSession(consumer.email);
            await userModel.updateOne({ email: consumer.email }, { $set: { status } }).exec();

            const refresh = await refreshWithCookie(browser.refreshToken);
            expect(refresh.status).toBe(403);
            expect(readApiError(refresh.body).code).toBe('ACCOUNT_INACTIVE');
            expect(meaning(refresh)).toBe('suspended');
          },
        );

        it('a live session: the check and the refresh both succeed (the control)', async () => {
          const consumer = await aConsumer();
          const browser = await anotherSession(consumer.email);

          const me = await call('GET', '/auth/me', { bearer: browser.accessToken });
          expect(me.status).toBe(200);
          const refresh = await refreshWithCookie(browser.refreshToken);
          expect(refresh.status).toBe(200);
        });
      });

      // ─── An ended session's access token stops at once ─────────────────────────

      describe('the access token of an ended session', () => {
        /** A consumer signed in on two devices: `phone` and `laptop`. */
        const onTwoDevices = async () => {
          const consumer = await aConsumer();
          const laptop = await anotherSession(consumer.email);
          return { consumer, phone: consumer.session, laptop };
        };

        const refresh = async (refreshToken: string): Promise<Reply> => {
          const reply = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${refreshToken}`,
          });
          return reply;
        };

        /** The tokens a refresh answered with. */
        const issued = (reply: Reply): Session =>
          (reply.body['tokens'] ?? reply.body['data'] ?? reply.body) as Session;

        const expectSessionExpired = (reply: Reply): void => {
          expect(reply.status).toBe(401);
          expect(reply.body['code']).toBe('SESSION_EXPIRED');
        };

        const sessionOf = async (refreshToken: string): Promise<string> => {
          const session = await authService.readRefreshSession(refreshToken);
          if (session === null) {
            throw new Error('fixture refresh token did not name its session');
          }
          return session.sessionId;
        };

        it('signing out the app refuses its access token on the next request, and only its own', async () => {
          // Before, the sign-out ended the refresh token but this access token
          // kept working over HTTP until it expired, up to JWT_EXPIRES_IN later.
          const { phone, laptop } = await onTwoDevices();
          expect((await profile(phone.accessToken)).status).toBe(200);

          const logout = await call('POST', '/auth/logout', { bearer: phone.accessToken });
          expect(logout.status).toBe(200);

          expectSessionExpired(await profile(phone.accessToken));
          expect((await profile(laptop.accessToken)).status).toBe(200);
        });

        it('a browser signing out by its refresh cookie loses its access cookie too', async () => {
          const { phone, laptop } = await onTwoDevices();

          await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
          });

          const viaCookie = await call('GET', '/users/profile', {
            cookie: `${COOKIE_NAMES.ACCESS_TOKEN}=${laptop.accessToken}`,
          });
          expectSessionExpired(viaCookie);
          expect((await profile(phone.accessToken)).status).toBe(200);
        });

        it('every access token the session was issued is refused, not only the latest', async () => {
          const { laptop } = await onTwoDevices();
          const refreshed = await refresh(laptop.refreshToken);
          expect(refreshed.status).toBe(200);
          const current = issued(refreshed);

          await call('POST', '/auth/logout', { bearer: current.accessToken });

          expectSessionExpired(await profile(current.accessToken));
          expectSessionExpired(await profile(laptop.accessToken));
        });

        it('a refresh token reused after rotation (theft) ends the access tokens of that session', async () => {
          // A -> B -> C: B has been used, so presenting A again is reuse, and the
          // whole family is revoked. The access token issued with C must stop too.
          const { phone, laptop } = await onTwoDevices();
          const second = issued(await refresh(laptop.refreshToken));
          const third = await refresh(second.refreshToken);
          expect(third.status).toBe(200);
          const latest = issued(third);
          expect((await profile(latest.accessToken)).status).toBe(200);

          expect((await refresh(laptop.refreshToken)).status).toBe(401);

          expectSessionExpired(await profile(latest.accessToken));
          expect((await profile(phone.accessToken)).status).toBe(200);
        });

        it('an access token from before sessions were named signs every device out at once', async () => {
          // It cannot name its session, so the sign-out ends all of them; that
          // has to include the access tokens, as "log out of all devices" does.
          const { consumer, phone, laptop } = await onTwoDevices();
          const doc = await stored(consumer.email);
          const before = doc?.tokenRevocationVersion ?? 0;
          const withoutSession = signAccess({ sub: consumer.id, ver: before }, '15m');

          await call('POST', '/auth/logout', { bearer: withoutSession });

          expect((await profile(phone.accessToken)).status).toBe(401);
          expect((await profile(laptop.accessToken)).status).toBe(401);
          expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before + 1);
        });

        it('a sign-out whose database write failed still refuses the refresh, which completes the revocation', async () => {
          // The ended-session list is written even when MongoDB is not. A refresh
          // must agree with it, or it would hand out access tokens JwtStrategy
          // refuses, and the client would loop between the two.
          const { phone, laptop } = await onTwoDevices();
          const laptopId = await sessionOf(laptop.refreshToken);
          const failing = jest
            .spyOn(refreshTokenModel, 'updateMany')
            .mockRejectedValueOnce(new Error('primary stepped down'));
          try {
            const logout = await call('POST', '/auth/logout', {
              cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
            });
            expect(logout.status).toBe(200);
          } finally {
            failing.mockRestore();
          }
          expect(
            await refreshTokenModel.countDocuments({ familyId: laptopId, isRevoked: false }),
          ).toBe(1);
          expectSessionExpired(await profile(laptop.accessToken));
          // Kept for as long as a refresh token can live, not one access-token
          // lifetime: a device that refreshes a day later is still refused.
          const redis = await redisService.getClient();
          expect(await redis.ttl(`auth:ended-session:${laptopId}`)).toBeGreaterThan(30 * 86_400);

          expectSessionExpired(await refresh(laptop.refreshToken));

          expect(
            await refreshTokenModel.countDocuments({ familyId: laptopId, isRevoked: false }),
          ).toBe(0);
          expect((await profile(phone.accessToken)).status).toBe(200);
        });

        it('a superseded token from before sessions were named signs nobody out', async () => {
          // The route is public and accepts an expired token. A token a later
          // version bump revoked must not be able to end every session again.
          const { consumer } = await onTwoDevices();
          const before = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;
          const superseded = signAccess({ sub: consumer.id, ver: before }, '15m');
          await usersService.incrementTokenRevocationVersion(consumer.id);
          const current = await anotherSession(consumer.email);

          const logout = await call('POST', '/auth/logout', { bearer: superseded });

          expect(logout.status).toBe(200);
          expect((await profile(current.accessToken)).status).toBe(200);
          expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before + 1);
        });

        it('two sign-outs racing with the same old token bump the version once', async () => {
          // Both read the version before either wrote it, so both used to pass,
          // and the second could end a session signed in between them.
          const { consumer } = await onTwoDevices();
          const before = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;
          const withoutSession = signAccess({ sub: consumer.id, ver: before }, '15m');

          const replies = await Promise.all([
            call('POST', '/auth/logout', { bearer: withoutSession }),
            call('POST', '/auth/logout', { bearer: withoutSession }),
          ]);

          expect(replies.map(reply => reply.status)).toEqual([200, 200]);
          expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before + 1);
        });

        it('the ended session is in Redis, for the lifetime of its access tokens', async () => {
          const { phone } = await onTwoDevices();
          const sessionId = await sessionOf(phone.refreshToken);

          await call('POST', '/auth/logout', { bearer: phone.accessToken });

          const redis = await redisService.getClient();
          const ttl = await redis.ttl(`auth:ended-session:${sessionId}`);
          // JWT_EXPIRES_IN is 15m here: 900 s plus 60 s of clock skew.
          expect(ttl).toBeGreaterThan(900);
          expect(ttl).toBeLessThanOrEqual(960);
        });

        it('another API process sharing Redis refuses the token too, from Redis alone', async () => {
          const { consumer, phone } = await onTwoDevices();
          const sessionId = await sessionOf(phone.refreshToken);
          await call('POST', '/auth/logout', { bearer: phone.accessToken });

          // A second process: its own Redis connection and its own (empty) memory.
          const otherRedis = new RedisService(
            new ConfigService({
              REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
              REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
              REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
            }),
          );
          await otherRedis.onModuleInit();
          try {
            // While Redis answers, MongoDB is never asked: one query per request
            // would be the cost of the fallback, not of the normal path.
            const notAsked = {
              exists: () => {
                throw new Error('MongoDB was asked while Redis was answering');
              },
            } as unknown as Model<RefreshTokenDocument>;
            const other = new SessionRevocationService(
              new ConfigService({ JWT_EXPIRES_IN: '15m' }),
              otherRedis,
              notAsked,
            );
            await expect(other.isEnded(consumer.id, sessionId)).resolves.toBe(true);
          } finally {
            await otherRedis.onModuleDestroy();
          }
        });

        it('another process whose Redis is down refuses it too, by asking MongoDB', async () => {
          // With more than one API process and Redis down, only the process that
          // handled the sign-out used to refuse the token.
          const { consumer, phone, laptop } = await onTwoDevices();
          const signedOut = await sessionOf(phone.refreshToken);
          const stillIn = await sessionOf(laptop.refreshToken);
          await call('POST', '/auth/logout', { bearer: phone.accessToken });

          const redisDown = { isConnected: () => false } as unknown as RedisService;
          const other = new SessionRevocationService(
            new ConfigService({ JWT_EXPIRES_IN: '15m' }),
            redisDown,
            refreshTokenModel,
          );

          await expect(other.isEnded(consumer.id, signedOut)).resolves.toBe(true);
          await expect(other.isEnded(consumer.id, stillIn)).resolves.toBe(false);
        });

        it('a process that starts after Redis lost the entry writes it back from MongoDB', async () => {
          // The process that queued the write may restart before Redis returns,
          // and Redis may come back without its keys. MongoDB still knows.
          const { phone } = await onTwoDevices();
          const sessionId = await sessionOf(phone.refreshToken);
          await call('POST', '/auth/logout', { bearer: phone.accessToken });
          const redis = await redisService.getClient();
          await redis.del(`auth:ended-session:${sessionId}`);

          const otherRedis = new RedisService(
            new ConfigService({
              REDIS_HOST: process.env['REDIS_HOST'] ?? 'localhost',
              REDIS_PORT: process.env['REDIS_PORT'] ?? '6379',
              REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '',
            }),
          );
          await otherRedis.onModuleInit();
          try {
            const restarted = new SessionRevocationService(
              new ConfigService({ JWT_EXPIRES_IN: '15m' }),
              otherRedis,
              refreshTokenModel,
            );
            await restarted.resyncFromDatabase();
          } finally {
            await otherRedis.onModuleDestroy();
          }

          const ttl = await redis.ttl(`auth:ended-session:${sessionId}`);
          expect(ttl).toBeGreaterThan(900);
          expect(ttl).toBeLessThanOrEqual(960);
        });

        it('a sign-out recorded while Redis was down reaches Redis once it is back', async () => {
          // Otherwise, after the outage, the processes that never saw the sign-out
          // would find nothing in Redis and accept the token until it expired.
          const { phone } = await onTwoDevices();
          const sessionId = await sessionOf(phone.refreshToken);
          const redis = await redisService.getClient();
          const unreachable = jest.spyOn(redisService, 'isConnected').mockReturnValue(false);
          try {
            await call('POST', '/auth/logout', { bearer: phone.accessToken });
            expect(await redis.exists(`auth:ended-session:${sessionId}`)).toBe(0);
            expect(revocation.unsyncedCount).toBeGreaterThan(0);
          } finally {
            unreachable.mockRestore();
          }

          await revocation.retryUnsynced();

          const ttl = await redis.ttl(`auth:ended-session:${sessionId}`);
          expect(ttl).toBeGreaterThan(900);
          expect(ttl).toBeLessThanOrEqual(960);
          expect(revocation.unsyncedCount).toBe(0);
        });

        it('with Redis unreachable, the process that signed the device out still refuses it', async () => {
          const { phone, laptop } = await onTwoDevices();
          const unreachable = jest.spyOn(redisService, 'isConnected').mockReturnValue(false);
          try {
            const logout = await call('POST', '/auth/logout', { bearer: phone.accessToken });
            expect(logout.status).toBe(200);

            expectSessionExpired(await profile(phone.accessToken));
            expect((await profile(laptop.accessToken)).status).toBe(200);
          } finally {
            unreachable.mockRestore();
          }
        });

        it('refreshing keeps the session, so its access tokens keep working', async () => {
          const { laptop } = await onTwoDevices();

          const refreshed = await refresh(laptop.refreshToken);
          expect(refreshed.status).toBe(200);

          expect((await profile(laptop.accessToken)).status).toBe(200);
          expect((await profile(issued(refreshed).accessToken)).status).toBe(200);
        });
      });

      // ─── The sessions list is the refresh-token families ───────────────────────

      describe('the sessions list and terminating a session', () => {
        const CHROME_ON_WINDOWS =
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';
        const CHROME_ON_ANDROID =
          'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Mobile Safari/537.36';

        interface ListedSession {
          sessionId: string;
          deviceInfo: Record<string, unknown>;
          createdAt: string;
          lastActivityAt: string;
          expiresAt: string;
          isCurrentSession: boolean;
        }

        const listAs = async (accessToken: string): Promise<ListedSession[]> => {
          const reply = await call('GET', '/auth/sessions', { bearer: accessToken });
          expect(reply.status).toBe(200);
          return reply.body['sessions'] as ListedSession[];
        };

        // Signing another device out re-authenticates (OWASP ASVS 3.3.4, proven in
        // signed-in-devices.integration.spec.ts): every account here has PASSWORD.
        const terminate = async (accessToken: string, sessionId: string): Promise<Reply> => {
          const reply = await call('POST', `/auth/terminate-session/${sessionId}`, {
            bearer: accessToken,
            body: { currentPassword: PASSWORD },
          });
          return reply;
        };

        const refreshStatus = async (session: Session): Promise<number> => {
          const reply = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${session.refreshToken}`,
          });
          return reply.status;
        };

        const sessionOf = async (session: Session): Promise<string> => {
          const ref = await authService.readRefreshSession(session.refreshToken);
          if (ref === null) {
            throw new Error('fixture refresh token did not name its session');
          }
          return ref.sessionId;
        };

        /** A consumer signed in on two devices: `phone` and `laptop`. */
        const onTwoDevices = async () => {
          const consumer = await aConsumer();
          const laptop = await anotherSession(consumer.email);
          return {
            consumer,
            phone: consumer.session,
            laptop,
            phoneId: await sessionOf(consumer.session),
            laptopId: await sessionOf(laptop),
          };
        };

        it('lists every signed-in device once and marks the one asking', async () => {
          // The laptop's session was never given a Redis device record, as for
          // every session older than 15 minutes before: it used to be invisible.
          const { phone, laptop, phoneId, laptopId } = await onTwoDevices();

          const asPhone = await listAs(phone.accessToken);
          expect(asPhone.map(listed => listed.sessionId).sort()).toEqual(
            [phoneId, laptopId].sort(),
          );
          expect(asPhone.find(listed => listed.isCurrentSession)?.sessionId).toBe(phoneId);

          const asLaptop = await listAs(laptop.accessToken);
          expect(asLaptop.find(listed => listed.isCurrentSession)?.sessionId).toBe(laptopId);
        });

        it('a refreshed device stays one entry, signed in when it first signed in', async () => {
          const { phone, laptop, laptopId } = await onTwoDevices();
          const [before] = (await listAs(phone.accessToken)).filter(l => l.sessionId === laptopId);

          await new Promise(resolve => setTimeout(resolve, 20));
          expect(await refreshStatus(laptop)).toBe(200);

          const after = (await listAs(phone.accessToken)).filter(l => l.sessionId === laptopId);
          expect(after).toHaveLength(1);
          expect(after[0]?.createdAt).toBe(before?.createdAt);
          expect(Date.parse(after[0]?.lastActivityAt ?? '')).toBeGreaterThan(
            Date.parse(before?.lastActivityAt ?? ''),
          );
        });

        it('shows the device a browser signed in from', async () => {
          const consumer = await aConsumer();
          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: PASSWORD },
            headers: { 'user-agent': CHROME_ON_WINDOWS },
          });
          expect(login.status).toBe(200);
          const browser = login.body['tokens'] as Session;
          const browserId = await sessionOf(browser);

          const listed = (await listAs(consumer.session.accessToken)).find(
            l => l.sessionId === browserId,
          );
          expect(listed?.deviceInfo).toEqual(
            expect.objectContaining({ platform: 'Windows', browser: 'Chrome' }),
          );
          expect(typeof listed?.deviceInfo['ipAddress']).toBe('string');
        });

        it('terminating another device signs it out at once, everywhere', async () => {
          const { phone, laptop, phoneId, laptopId } = await onTwoDevices();

          const reply = await terminate(phone.accessToken, laptopId);
          expect(reply.status).toBe(200);

          expect(await refreshStatus(laptop)).toBe(401);
          const laptopRequest = await profile(laptop.accessToken);
          expect(laptopRequest.status).toBe(401);
          expect(laptopRequest.body['code']).toBe('SESSION_EXPIRED');
          expect((await listAs(phone.accessToken)).map(l => l.sessionId)).toEqual([phoneId]);
          expect((await profile(phone.accessToken)).status).toBe(200);
          expect(await refreshStatus(phone)).toBe(200);
        });

        it("another account's session cannot be terminated, and keeps working", async () => {
          const victim = await onTwoDevices();
          const attacker = await aConsumer();

          const reply = await terminate(attacker.session.accessToken, victim.laptopId);

          expect(reply.status).toBe(403);
          expect(reply.body['code']).toBe('SESSION_NOT_FOUND');
          expect((await profile(victim.laptop.accessToken)).status).toBe(200);
          expect(await refreshStatus(victim.laptop)).toBe(200);
        });

        it('an unknown session, or one already ended, reads as not found', async () => {
          const { phone, laptopId } = await onTwoDevices();

          const unknown = await terminate(
            phone.accessToken,
            '00000000-0000-4000-8000-000000000000',
          );
          expect(unknown.status).toBe(403);

          expect((await terminate(phone.accessToken, laptopId)).status).toBe(200);
          const again = await terminate(phone.accessToken, laptopId);
          expect(again.status).toBe(403);
          expect(again.body['code']).toBe('SESSION_NOT_FOUND');
        });

        it('does not answer success when the session could not be ended', async () => {
          const { phone, laptop, laptopId } = await onTwoDevices();
          const failing = jest.spyOn(tokenService, 'endFamily').mockResolvedValueOnce(false);
          try {
            const reply = await terminate(phone.accessToken, laptopId);
            expect(reply.status).toBe(500);
          } finally {
            failing.mockRestore();
          }
          // Nothing was ended, and the list still says so.
          expect(await refreshStatus(laptop)).toBe(200);
        });

        it('does not list a session that has ended, even if a racing refresh stored a token in it', async () => {
          // The window AuthService.refreshTokens closes after the fact: a token
          // stored into a family a sign-out had already ended.
          const { consumer, phone, laptopId } = await onTwoDevices();
          expect((await terminate(phone.accessToken, laptopId)).status).toBe(200);
          const doc = await stored(consumer.email);
          await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.CONSUMER,
            undefined,
            undefined,
            laptopId,
            doc?.tokenRevocationVersion ?? 0,
          );
          expect(
            await refreshTokenModel.countDocuments({ familyId: laptopId, isRevoked: false }),
          ).toBe(1);

          const listed = await listAs(phone.accessToken);

          expect(listed.map(l => l.sessionId)).not.toContain(laptopId);
        });

        it('a password change from the profile takes every older session off the list', async () => {
          // PATCH /users/me/password bumps the version and the invalidation time
          // without revoking refresh tokens: those families can no longer refresh.
          const { consumer, phone, phoneId, laptopId } = await onTwoDevices();
          const change = await call('PATCH', '/users/me/password', {
            body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
            bearer: phone.accessToken,
          });
          expect(change.status).toBe(200);
          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: NEW_PASSWORD },
          });
          expect(login.status).toBe(200);
          const fresh = login.body['tokens'] as Session;

          const listed = (await listAs(fresh.accessToken)).map(l => l.sessionId);

          expect(listed).toEqual([await sessionOf(fresh)]);
          expect(listed).not.toContain(phoneId);
          expect(listed).not.toContain(laptopId);
        });

        it('a version bump alone also takes the sessions it ended off the list', async () => {
          // The Google link that ends a squatter's sessions bumps the version and
          // records no invalidation time.
          const { consumer, laptopId } = await onTwoDevices();
          await usersService.incrementTokenRevocationVersion(consumer.id);
          const current = await anotherSession(consumer.email);

          const listed = (await listAs(current.accessToken)).map(l => l.sessionId);

          expect(listed).toEqual([await sessionOf(current)]);
          expect(listed).not.toContain(laptopId);
        });

        it('a session stored before tokens recorded their version is listed as before', async () => {
          const { phone, laptopId } = await onTwoDevices();
          await refreshTokenModel.updateMany(
            { familyId: laptopId },
            { $unset: { tokenVersion: 1 } },
          );

          expect((await listAs(phone.accessToken)).map(l => l.sessionId)).toContain(laptopId);
        });

        it('a session stored before tokens recorded their version leaves the list after a password change', async () => {
          // Production holds such tokens today: with no version to compare, the
          // invalidation time is what tells the list they can no longer refresh.
          const { consumer, phone, laptopId } = await onTwoDevices();
          await refreshTokenModel.updateMany(
            { familyId: laptopId },
            { $unset: { tokenVersion: 1 } },
          );
          const change = await call('PATCH', '/users/me/password', {
            body: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
            bearer: phone.accessToken,
          });
          expect(change.status).toBe(200);
          const login = await call('POST', '/auth/login', {
            body: { email: consumer.email, password: NEW_PASSWORD },
          });
          const fresh = login.body['tokens'] as Session;

          expect((await listAs(fresh.accessToken)).map(l => l.sessionId)).not.toContain(laptopId);
        });

        it('names a device from its user agent when its sign-in recorded nothing else, and never says "unknown"', async () => {
          const consumer = await aConsumer();
          const version = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;
          // What a Google sign-in recorded before deviceInfoFrom.
          const userAgentOnly = await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.CONSUMER,
            { ipAddress: '203.0.113.9', userAgent: CHROME_ON_WINDOWS },
            undefined,
            undefined,
            version,
          );
          // What a request without details recorded before deviceInfoFrom.
          const unnamed = await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.CONSUMER,
            { ipAddress: 'unknown', userAgent: 'unknown', platform: 'unknown', browser: 'unknown' },
            undefined,
            undefined,
            version,
          );

          const listed = await listAs(consumer.session.accessToken);

          expect(listed.find(l => l.sessionId === userAgentOnly.familyId)?.deviceInfo).toEqual({
            platform: 'Windows',
            browser: 'Chrome',
            ipAddress: '203.0.113.9',
          });
          expect(listed.find(l => l.sessionId === unnamed.familyId)?.deviceInfo).toEqual({});
        });

        it('a device that refreshes is still shown as the device it is', async () => {
          // POST /auth/refresh did not pass the request on, so a device lost its
          // platform, browser and address at its first refresh.
          const { phone, laptop, laptopId } = await onTwoDevices();

          const refreshed = await call('POST', '/auth/refresh', {
            cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
            headers: { 'user-agent': CHROME_ON_WINDOWS },
          });
          expect(refreshed.status).toBe(200);

          const listed = (await listAs(phone.accessToken)).find(l => l.sessionId === laptopId);
          expect(listed?.deviceInfo).toEqual(
            expect.objectContaining({ platform: 'Windows', browser: 'Chrome' }),
          );
          expect(typeof listed?.deviceInfo['ipAddress']).toBe('string');
        });

        it('the first session, from e-mail verification, records the device it came from', async () => {
          const email = freshEmail();
          const reg = await call('POST', '/auth/register', {
            body: { email, password: PASSWORD, firstName: 'Device', lastName: 'Tester' },
          });
          expect(reg.status).toBe(201);
          const verified = await call('POST', '/auth/verify-email', {
            body: { token: await mailIn(verificationMail, email) },
            headers: { 'user-agent': CHROME_ON_ANDROID },
          });
          expect(verified.status).toBe(200);
          const session = verified.body['tokens'] as Session;

          const [listed] = await listAs(session.accessToken);

          expect(listed?.deviceInfo).toEqual(
            expect.objectContaining({ platform: 'Android', browser: 'Chrome' }),
          );
        });

        it('the session a forced password change issues records the device it came from', async () => {
          const account = await aConsumer();
          await userModel.updateOne(
            { _id: account.id },
            { $set: { requiresPasswordChange: true } },
          );

          const change = await call('POST', '/auth/force-password-change', {
            body: { newPassword: NEW_PASSWORD },
            bearer: account.session.accessToken,
            headers: { 'user-agent': CHROME_ON_WINDOWS },
          });
          expect(change.status).toBe(200);
          const issued = change.body['data'] as Session;
          const issuedId = await sessionOf(issued);

          const listed = (await listAs(issued.accessToken)).find(l => l.sessionId === issuedId);
          expect(listed?.deviceInfo).toEqual(
            expect.objectContaining({ platform: 'Windows', browser: 'Chrome' }),
          );
        });

        it('labels an older token from its user agent, not from the labels it was stored with', async () => {
          // The parser before deviceInfoFrom stored an Android phone as "Linux".
          const consumer = await aConsumer();
          const version = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;
          const older = await tokenService.generateTokenPair(
            consumer.id,
            consumer.email,
            UserRole.CONSUMER,
            {
              ipAddress: '203.0.113.10',
              userAgent: CHROME_ON_ANDROID,
              platform: 'Linux',
              browser: 'Chrome',
            },
            undefined,
            undefined,
            version,
          );

          const listed = (await listAs(consumer.session.accessToken)).find(
            l => l.sessionId === older.familyId,
          );

          expect(listed?.deviceInfo).toEqual({
            platform: 'Android',
            browser: 'Chrome',
            ipAddress: '203.0.113.10',
          });
        });

        it('a session stored before tokens recorded their version leaves the list after a version bump alone', async () => {
          // A version bump now also stamps the invalidation time, which is all
          // such a token can be judged by.
          const { consumer, laptopId } = await onTwoDevices();
          await refreshTokenModel.updateMany(
            { familyId: laptopId },
            { $unset: { tokenVersion: 1 } },
          );
          await usersService.incrementTokenRevocationVersion(consumer.id);
          const current = await anotherSession(consumer.email);

          expect((await listAs(current.accessToken)).map(l => l.sessionId)).not.toContain(laptopId);
        });

        it("clears the browser's cookies when it terminates its own session, even if the write fails", async () => {
          const { phone, phoneId } = await onTwoDevices();
          const failing = jest.spyOn(tokenService, 'endFamily').mockResolvedValueOnce(false);
          try {
            const own = await call('POST', `/auth/terminate-session/${phoneId}`, {
              cookie: `${COOKIE_NAMES.ACCESS_TOKEN}=${phone.accessToken}`,
            });
            expect(own.status).toBe(500);
            expect(clears(own, COOKIE_NAMES.ACCESS_TOKEN)).toBe(true);
          } finally {
            failing.mockRestore();
          }
        });

        it("terminating the browser's own session clears its cookies; terminating another device does not", async () => {
          const { phone, phoneId, laptopId } = await onTwoDevices();
          const asBrowser = {
            cookie: `${COOKIE_NAMES.ACCESS_TOKEN}=${phone.accessToken}`,
            body: { currentPassword: PASSWORD },
          };

          const other = await call('POST', `/auth/terminate-session/${laptopId}`, asBrowser);
          expect(other.status).toBe(200);
          expect(clears(other, COOKIE_NAMES.ACCESS_TOKEN)).toBe(false);

          const own = await call('POST', `/auth/terminate-session/${phoneId}`, asBrowser);
          expect(own.status).toBe(200);
          expect(clears(own, COOKIE_NAMES.ACCESS_TOKEN)).toBe(true);
          expect(clears(own, COOKIE_NAMES.REFRESH_TOKEN)).toBe(true);
        });

        it('a device that terminates its own session is signed out like a sign-out', async () => {
          const { phone, laptop, phoneId } = await onTwoDevices();

          expect((await terminate(phone.accessToken, phoneId)).status).toBe(200);

          expect((await profile(phone.accessToken)).status).toBe(401);
          expect(await refreshStatus(phone)).toBe(401);
          expect((await profile(laptop.accessToken)).status).toBe(200);
        });
      });

      // ─── Sign-in keeps no device record ────────────────────────────────────────

      describe('sign-in without device records', () => {
        const CHROME_ON_WINDOWS =
          'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0 Safari/537.36';

        const signIn = async (email: string): Promise<Reply> => {
          const reply = await call('POST', '/auth/login', {
            body: { email, password: PASSWORD },
            headers: { 'user-agent': CHROME_ON_WINDOWS },
          });
          expect(reply.status).toBe(200);
          return reply;
        };

        const familyOf = async (session: Session): Promise<string | undefined> => {
          const ref = await authService.readRefreshSession(session.refreshToken);
          return ref?.sessionId;
        };

        it('returns the session id the sessions list shows and terminate accepts', async () => {
          // It used to be the id of a Redis device record nothing else understood.
          const consumer = await aConsumer();

          const login = await signIn(consumer.email);
          const sessionId = login.body['sessionId'];

          expect(sessionId).toBe(await familyOf(login.body['tokens'] as Session));
          expect(login.body['deviceInfo']).toEqual({ platform: 'Windows', browser: 'Chrome' });
          const listed = await call('GET', '/auth/sessions', {
            bearer: consumer.session.accessToken,
          });
          expect(
            (listed.body['sessions'] as Array<{ sessionId: string }>).map(s => s.sessionId),
          ).toContain(sessionId);
          const ended = await call('POST', `/auth/terminate-session/${String(sessionId)}`, {
            bearer: consumer.session.accessToken,
            body: { currentPassword: PASSWORD },
          });
          expect(ended.status).toBe(200);
        });

        it('sets no session-id cookie, and sign-out still clears one a browser kept', async () => {
          const consumer = await aConsumer();

          const login = await signIn(consumer.email);

          expect(login.setCookie.some(h => h.startsWith(`${COOKIE_NAMES.SESSION_ID}=`))).toBe(
            false,
          );
          const tokens = login.body['tokens'] as Session;
          const logout = await call('POST', '/auth/logout', {
            cookie: `${COOKIE_NAMES.SESSION_ID}=from-before; ${COOKIE_NAMES.REFRESH_TOKEN}=${tokens.refreshToken}`,
          });
          expect(logout.status).toBe(200);
          expect(clears(logout, COOKIE_NAMES.SESSION_ID)).toBe(true);
        });

        it('a sign-in completed by MFA returns its session id and records one history entry', async () => {
          const consumer = await aConsumer();
          const before = (await stored(consumer.email))?.loginHistory?.length ?? 0;
          mfa.checkAccountCode.mockResolvedValueOnce({ isValid: true, backupCodeHash: null });
          // The challenge a sign-in with two-step verification on returns.
          const mfaToken = await mfaChallenges.challengeFor({
            _id: consumer.id,
            mfaSettings: { isEnabled: true },
          });

          const reply = await call('POST', '/auth/mfa/verify', {
            body: { mfaToken, code: '123456' },
            headers: { 'user-agent': CHROME_ON_WINDOWS },
          });

          expect(reply.status).toBe(200);
          expect(reply.body['sessionId']).toBe(await familyOf(reply.body['tokens'] as Session));
          expect(reply.body['deviceInfo']).toEqual({ platform: 'Windows', browser: 'Chrome' });
          expect((await stored(consumer.email))?.loginHistory).toHaveLength(before + 1);
        });

        it('records one login-history entry per sign-in', async () => {
          // The device service wrote a second entry, at the other end of the list,
          // so the 20-entry cap trimmed the newest entries away.
          const consumer = await aConsumer();
          const before = (await stored(consumer.email))?.loginHistory?.length ?? 0;

          await signIn(consumer.email);
          await signIn(consumer.email);

          const history = (await stored(consumer.email))?.loginHistory ?? [];
          expect(history).toHaveLength(before + 2);
          expect(history.at(-1)?.userAgent).toBe(CHROME_ON_WINDOWS);
        });

        describe('an administrator suspending or deleting an account', () => {
          const listener = (): AdminUserEventsListener =>
            new AdminUserEventsListener(tokenService, usersService);

          it('ends every session, and reactivating the account does not bring them back', async () => {
            // The listener deleted Redis device records, which ended nothing: once
            // the account was active again, every old token worked again.
            const consumer = await aConsumer();
            const laptop = await anotherSession(consumer.email);
            await userModel.updateOne(
              { _id: consumer.id },
              { $set: { status: UserStatus.SUSPENDED } },
            );

            await listener().handleUserSuspendedLegacy(
              new AdminUserSuspendedEvent(consumer.id, 'admin', 'admin@example.test', 'abuse'),
            );
            await userModel.updateOne(
              { _id: consumer.id },
              { $set: { status: UserStatus.ACTIVE } },
            );

            expect((await profile(laptop.accessToken)).status).toBe(401);
            const refreshed = await call('POST', '/auth/refresh', {
              cookie: `${COOKIE_NAMES.REFRESH_TOKEN}=${laptop.refreshToken}`,
            });
            expect(refreshed.status).toBe(401);
            expect(
              await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
            ).toBe(0);
          });

          it.each([
            [
              'blocked (event emitter)',
              async (l: AdminUserEventsListener, id: string) => {
                await l.handleUserBlockedLegacy(
                  new AdminUserBlockedEvent(id, 'admin', 'admin@example.test', 'fraud'),
                );
              },
            ],
            [
              'suspended (event emitter)',
              async (l: AdminUserEventsListener, id: string) => {
                await l.handleUserSuspendedLegacy(
                  new AdminUserSuspendedEvent(id, 'admin', 'admin@example.test', 'abuse'),
                );
              },
            ],
            [
              'deleted (event emitter)',
              async (l: AdminUserEventsListener, id: string) => {
                await l.handleUserDeletedLegacy(
                  new AdminUserDeletedEvent(id, 'admin', 'admin@example.test', false, 'request'),
                );
              },
            ],
          ])('%s ends every session and bumps the version', async (_case, handle) => {
            const consumer = await aConsumer();
            await anotherSession(consumer.email);
            const before = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;

            await handle(listener(), consumer.id);

            expect(
              await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
            ).toBe(0);
            expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before + 1);
          });

          it.each([UserStatus.PENDING, UserStatus.DELETED, UserStatus.ANONYMIZED])(
            'setting an account to %s ends every session',
            async status => {
              // These statuses have no dedicated event; they used to leave every
              // session running, and moving back to ACTIVE resumed them.
              const consumer = await aConsumer();
              await anotherSession(consumer.email);
              const before = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;

              await listener().handleUserStatusChangedLegacy(
                new AdminUserStatusChangedEvent(
                  consumer.id,
                  'admin',
                  'admin@example.test',
                  UserStatus.ACTIVE,
                  status,
                ),
              );

              expect(
                await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
              ).toBe(0);
              expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before + 1);
            },
          );

          it.each([UserStatus.ACTIVE, UserStatus.SUSPENDED, UserStatus.BLOCKED])(
            'the generic status event leaves %s to its own handler',
            async status => {
              const consumer = await aConsumer();
              const before = (await stored(consumer.email))?.tokenRevocationVersion ?? 0;

              await listener().handleUserStatusChangedLegacy(
                new AdminUserStatusChangedEvent(
                  consumer.id,
                  'admin',
                  'admin@example.test',
                  UserStatus.PENDING,
                  status,
                ),
              );

              expect((await stored(consumer.email))?.tokenRevocationVersion).toBe(before);
              expect(
                await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
              ).toBeGreaterThan(0);
            },
          );

          it('throws when the revocation fails, so the account never looks revoked', async () => {
            const consumer = await aConsumer();
            const failing = jest
              .spyOn(usersService, 'incrementTokenRevocationVersion')
              .mockRejectedValueOnce(new Error('MongoServerSelectionError'));
            try {
              await expect(
                listener().handleUserSuspendedLegacy(
                  new AdminUserSuspendedEvent(consumer.id, 'admin', 'admin@example.test', 'abuse'),
                ),
              ).rejects.toThrow('MongoServerSelectionError');
            } finally {
              failing.mockRestore();
            }
          });

          it('revokes the refresh tokens of an account deleted outright, without failing', async () => {
            const consumer = await aConsumer();
            await userModel.deleteOne({ _id: consumer.id });

            await expect(
              listener().handleUserDeletedLegacy(
                new AdminUserDeletedEvent(consumer.id, 'admin', 'admin@example.test', true, 'gdpr'),
              ),
            ).resolves.toBeUndefined();

            expect(
              await refreshTokenModel.countDocuments({ userId: consumer.id, isRevoked: false }),
            ).toBe(0);
          });
        });
      });

      // ─── req.user is built from the account ────────────────────────────────────

      describe('the authenticated identity', () => {
        it('carries the email and organisation of the account, whatever the token claims', async () => {
          const manager = await aConsumer();
          const organizationId = new Types.ObjectId();
          const assignedEstablishmentId = new Types.ObjectId();
          // An assignment counts only while its point is open and in the
          // account's company (access-token-subject.ts toAccessTokenSubject).
          await userModel.db
            .collection('establishments')
            .insertOne({ _id: assignedEstablishmentId, organizationId, name: 'Point' });
          await userModel.updateOne(
            { _id: manager.id },
            { $set: { organizationId, assignedEstablishmentId } },
          );
          const doc = await stored(manager.email);
          // A genuine token whose organisation claims are stale.
          const pair = await tokenService.generateTokenPair(
            manager.id,
            'stale@example.test',
            UserRole.ADMIN,
            undefined,
            undefined,
            undefined,
            doc?.tokenRevocationVersion ?? 0,
            false,
            false,
            new Types.ObjectId().toString(),
            new Types.ObjectId().toString(),
          );

          const identity = await jwtStrategy.validate(
            jwtService.decode<Record<string, unknown>>(pair.accessToken),
          );

          expect(identity).toEqual({
            userId: manager.id,
            email: manager.email,
            role: UserRole.CONSUMER,
            organizationId: organizationId.toString(),
            assignedEstablishmentId: assignedEstablishmentId.toString(),
            // From the token, by design: which session this request belongs to.
            sessionId: pair.familyId,
          });
        });
      });
    });
  },
);
