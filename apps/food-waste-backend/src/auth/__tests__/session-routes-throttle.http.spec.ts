/**
 * The routes that sign devices out or close the account, over real HTTP: their
 * rate limit through the real UserThrottlerGuard (5 per 10 minutes, per
 * account, not per address), and the `currentPassword` length cap
 * (CurrentPasswordField) through the app's ValidationPipe. AuthService is
 * replaced: what each route does is signed-in-devices.integration.spec.ts's
 * job. The guards, the global filter, the interceptor and the pipe are the
 * real ones.
 *
 * Every caller here comes from the same address (127.0.0.1), so a limit keyed
 * on the address would refuse the second account too.
 */
import { PASSWORD_MAX_LENGTH, UserRole } from '@foodwaste/shared';
import type { CanActivate, ExecutionContext, INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';

import { createAppValidationPipe } from '../../common/errors/validation-pipe';
import { AllExceptionsFilter } from '../../common/filters/all-exceptions.filter';
import { AppVersionGuard } from '../../common/guards/app-version.guard';
import { TransformInterceptor } from '../../common/interceptors/transFormInterceptor';
import { UsersService } from '../../users/user.service';
import { AuthController } from '../auth.controller';
import { AuthService } from '../auth.service';
import { JwtAuthGuard } from '../guards/jwt-auth.guard';
import { CsrfService } from '../services/csrf.service';
import { GoogleAuthService } from '../services/google-auth.service';
import { MfaChallengeService } from '../services/mfa-challenge.service';
import { MfaService } from '../services/mfa.service';
import { PasswordPolicyService } from '../services/password-policy.service';

/** Stands in for JwtAuthGuard: the caller is whoever `x-test-user` names, in session `s-<user>`. */
const testAuth: CanActivate = {
  canActivate: (context: ExecutionContext) => {
    const req = context.switchToHttp().getRequest<{
      headers: Record<string, string | undefined>;
      user?: unknown;
    }>();
    const userId = req.headers['x-test-user'];
    if (!userId) {
      return false;
    }
    req.user = { userId, role: UserRole.CONSUMER, email: 'x@test.local', sessionId: `s-${userId}` };
    return true;
  },
};
const allow: CanActivate = { canActivate: () => true };

interface Route {
  readonly name: string;
  readonly method: 'POST' | 'DELETE';
  readonly path: string;
}

const ROUTES: readonly Route[] = [
  { name: 'terminate-session', method: 'POST', path: '/auth/terminate-session/another-device' },
  { name: 'end-others', method: 'POST', path: '/auth/sessions/end-others' },
  { name: 'logout-all', method: 'POST', path: '/auth/logout-all' },
  { name: 'close the account', method: 'DELETE', path: '/auth/me' },
];

describe('Session routes and account closure over HTTP: per-account rate limit, password cap', () => {
  let app: INestApplication;
  let baseUrl: string;
  const authService = {
    terminateSession: jest.fn(),
    endOtherSessionsOf: jest.fn(),
    endAllSessionsOf: jest.fn(),
    closeOwnAccount: jest.fn(),
  };

  beforeEach(async () => {
    authService.terminateSession.mockReset().mockResolvedValue('ended');
    authService.endOtherSessionsOf.mockReset().mockResolvedValue(0);
    authService.endAllSessionsOf.mockReset().mockResolvedValue(undefined);
    authService.closeOwnAccount.mockReset().mockResolvedValue(undefined);
    const moduleRef = await Test.createTestingModule({
      // The app's own throttler shape: one default throttler far above the
      // routes' limit, so only their 5 per 10 minutes can bite.
      imports: [ThrottlerModule.forRoot({ throttlers: [{ ttl: 60_000, limit: 100 }] })],
      controllers: [AuthController],
      providers: [
        { provide: AuthService, useValue: authService },
        { provide: ConfigService, useValue: new ConfigService({ NODE_ENV: 'test' }) },
        { provide: JwtService, useValue: {} },
        { provide: CsrfService, useValue: {} },
        { provide: PasswordPolicyService, useValue: {} },
        { provide: MfaService, useValue: {} },
        { provide: UsersService, useValue: {} },
        { provide: GoogleAuthService, useValue: {} },
        { provide: MfaChallengeService, useValue: {} },
      ],
    })
      .overrideGuard(JwtAuthGuard)
      .useValue(testAuth)
      .overrideGuard(AppVersionGuard)
      .useValue(allow)
      .compile();
    app = moduleRef.createNestApplication({ logger: false });
    app.useGlobalFilters(new AllExceptionsFilter());
    app.useGlobalInterceptors(new TransformInterceptor());
    app.useGlobalPipes(createAppValidationPipe());
    await app.listen(0, '127.0.0.1');
    baseUrl = await app.getUrl();
  });

  afterEach(async () => {
    await app.close();
  });

  const send = async (
    route: Route,
    user: string,
    body: Record<string, unknown> = {},
  ): Promise<{ status: number; code: unknown }> => {
    const res = await fetch(`${baseUrl}${route.path}`, {
      method: route.method,
      headers: { 'content-type': 'application/json', 'x-test-user': user },
      body: JSON.stringify(body),
    });
    const parsed = (await res.json()) as { code?: unknown };
    return { status: res.status, code: parsed.code };
  };

  describe.each(ROUTES)('$name', route => {
    it('five requests in ten minutes per account, then 429 TOO_MANY_REQUESTS; another account from the same address is unaffected', async () => {
      const replies: Array<{ status: number; code: unknown }> = [];
      for (let i = 0; i < 6; i += 1) {
        replies.push(await send(route, 'user-a'));
      }

      expect(replies.map(reply => reply.status)).toEqual([200, 200, 200, 200, 200, 429]);
      expect(replies[5]?.code).toBe('TOO_MANY_REQUESTS');
      expect((await send(route, 'user-b')).status).toBe(200);
    });

    it(`a currentPassword over ${PASSWORD_MAX_LENGTH} characters is refused before the route runs; ${PASSWORD_MAX_LENGTH} is accepted`, async () => {
      const tooLong = await send(route, 'user-a', {
        currentPassword: 'a'.repeat(PASSWORD_MAX_LENGTH + 1),
      });
      const longest = await send(route, 'user-b', {
        currentPassword: 'a'.repeat(PASSWORD_MAX_LENGTH),
      });

      expect(tooLong.status).toBe(400);
      expect(longest.status).toBe(200);
      const calls =
        authService.terminateSession.mock.calls.length +
        authService.endOtherSessionsOf.mock.calls.length +
        authService.endAllSessionsOf.mock.calls.length +
        authService.closeOwnAccount.mock.calls.length;
      expect(calls).toBe(1);
    });
  });
});
