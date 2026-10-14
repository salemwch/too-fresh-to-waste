import { UserRole, UserStatus } from '@foodwaste/shared';
import { UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { UsersService } from '../../users/user.service';
import { SessionRevocationService } from '../services/session-revocation.service';
import {
  type AccessTokenSubject,
  decideAccessToken,
  readAccessTokenClaims,
} from '../strategies/access-token-subject';
import { JwtStrategy } from '../strategies/jwt.strategie';

import type { TestingModule } from '@nestjs/testing';

/*
 * Unit coverage of the per-request access-token decision. The end-to-end
 * behaviour (demotion, reset, logout-all, over HTTP against MongoDB) is in
 * access-token-revocation.integration.spec.ts; this file enumerates every
 * claim shape and account state the decision can meet.
 */

const USER_ID = '507f1f77bcf86cd799439011';
const ORG_ID = '607f1f77bcf86cd799439022';
const ESTABLISHMENT_ID = '707f1f77bcf86cd799439033';

const account = (overrides: Partial<AccessTokenSubject> = {}): AccessTokenSubject => ({
  _id: new Types.ObjectId(USER_ID),
  email: 'account@example.com',
  role: UserRole.CONSUMER,
  status: UserStatus.ACTIVE,
  tokenRevocationVersion: 3,
  ...overrides,
});

const accessToken = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  sub: USER_ID,
  email: 'claimed@example.com',
  role: UserRole.CONSUMER,
  ver: 3,
  jti: 'access-jti',
  iat: 1,
  exp: 2,
  ...overrides,
});

describe('readAccessTokenClaims', () => {
  it('reads the subject and version of an access token', () => {
    expect(readAccessTokenClaims(accessToken())).toEqual({ userId: USER_ID, ver: 3 });
  });

  it('reads the session of a token that names one', () => {
    expect(readAccessTokenClaims(accessToken({ sid: 'family-1' }))).toEqual({
      userId: USER_ID,
      ver: 3,
      sid: 'family-1',
    });
  });

  it.each([
    ['the MFA step token', { purpose: 'mfa' }],
    ['any other purpose-bound token', { purpose: 'anything' }],
    ['no subject', { sub: undefined }],
    ['a non-string subject', { sub: 42 }],
    ['a subject that is not an ObjectId', { sub: 'admin' }],
    [
      'a 12-character subject (valid to ObjectId.isValid, not an id string)',
      { sub: 'abcdefghijkl' },
    ],
    ['an upper-case hex subject (not the canonical id string)', { sub: USER_ID.toUpperCase() }],
    ['no version', { ver: undefined }],
    ['a string version', { ver: '3' }],
    ['a fractional version', { ver: 1.5 }],
    ['a negative version', { ver: -1 }],
    ['a non-string session', { sid: 7 }],
    ['an empty session', { sid: '' }],
    ['an oversized session', { sid: 'x'.repeat(101) }],
  ])('refuses %s', (_case, overrides) => {
    expect(readAccessTokenClaims(accessToken(overrides))).toBeNull();
  });
});

describe('decideAccessToken', () => {
  const claims = { userId: USER_ID, ver: 3 };

  it('accepts an ACTIVE account at the token version, with role and email from the account', () => {
    const decision = decideAccessToken(claims, account({ role: UserRole.ADMIN }));
    expect(decision).toEqual({
      ok: true,
      account: { userId: USER_ID, email: 'account@example.com', role: UserRole.ADMIN },
    });
  });

  it('refuses when the account does not exist', () => {
    expect(decideAccessToken(claims, null)).toEqual({ ok: false, reason: 'no-account' });
  });

  it.each([
    UserStatus.PENDING,
    UserStatus.SUSPENDED,
    UserStatus.BLOCKED,
    UserStatus.DELETED,
    UserStatus.ANONYMIZED,
  ])('refuses a %s account', status => {
    expect(decideAccessToken(claims, account({ status }))).toEqual({
      ok: false,
      reason: 'inactive',
    });
  });

  it.each([
    ['revoked since issue (account version higher)', 4],
    ['ahead of the account (version rolled back)', 2],
  ])('refuses a token %s', (_case, accountVersion) => {
    expect(decideAccessToken(claims, account({ tokenRevocationVersion: accountVersion }))).toEqual({
      ok: false,
      reason: 'revoked',
    });
  });

  it.each([undefined, null])(
    'treats a missing account version (%p, documents older than the field) as 0',
    missing => {
      expect(
        decideAccessToken({ userId: USER_ID, ver: 0 }, account({ tokenRevocationVersion: missing }))
          .ok,
      ).toBe(true);
      expect(
        decideAccessToken({ userId: USER_ID, ver: 1 }, account({ tokenRevocationVersion: missing }))
          .ok,
      ).toBe(false);
    },
  );

  it('adds organisation fields from the account only when it has them', () => {
    const withOrg = decideAccessToken(
      claims,
      account({
        organizationId: new Types.ObjectId(ORG_ID),
        assignedEstablishmentId: new Types.ObjectId(ESTABLISHMENT_ID),
      }),
    );
    expect(withOrg.ok && withOrg.account).toEqual({
      userId: USER_ID,
      email: 'account@example.com',
      role: UserRole.CONSUMER,
      organizationId: ORG_ID,
      assignedEstablishmentId: ESTABLISHMENT_ID,
    });

    const without = decideAccessToken(claims, account({ organizationId: null }));
    expect(without.ok && Object.keys(without.account).sort()).toEqual(['email', 'role', 'userId']);
  });
});

describe('JwtStrategy.validate()', () => {
  let strategy: JwtStrategy;
  let usersService: { findAccessTokenSubject: jest.Mock };
  let endedSessions: { isEnded: jest.Mock };

  beforeEach(async () => {
    usersService = { findAccessTokenSubject: jest.fn().mockResolvedValue(account()) };
    endedSessions = { isEnded: jest.fn().mockResolvedValue(false) };
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        JwtStrategy,
        { provide: UsersService, useValue: usersService },
        { provide: SessionRevocationService, useValue: endedSessions },
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'JWT_SECRET' ? 'test-jwt-secret-key' : undefined,
            ),
            getOrThrow: jest.fn().mockReturnValue('test-jwt-secret-key'),
          },
        },
      ],
    }).compile();
    strategy = module.get<JwtStrategy>(JwtStrategy);
  });

  it('returns the account (userId from sub; role and email from the account), not token claims', async () => {
    const result = await strategy.validate(accessToken({ role: UserRole.ADMIN }));

    expect(usersService.findAccessTokenSubject).toHaveBeenCalledWith(USER_ID);
    expect(result).toEqual({
      userId: USER_ID,
      email: 'account@example.com',
      role: UserRole.CONSUMER,
    });
    expect(result).not.toHaveProperty('iat');
    expect(result).not.toHaveProperty('exp');
  });

  it('never looks up an account for a token that is not an access token', async () => {
    await expect(strategy.validate(accessToken({ purpose: 'mfa' }))).rejects.toThrow(
      UnauthorizedException,
    );
    expect(usersService.findAccessTokenSubject).not.toHaveBeenCalled();
  });

  it.each([
    ['no account', null],
    ['an inactive account', account({ status: UserStatus.SUSPENDED })],
    ['a revoked version', account({ tokenRevocationVersion: 4 })],
  ])('rejects %s with 401', async (_case, subject) => {
    usersService.findAccessTokenSubject.mockResolvedValue(subject);
    await expect(strategy.validate(accessToken())).rejects.toThrow(UnauthorizedException);
  });

  describe('the session the token names', () => {
    const sessionExpired = { response: expect.objectContaining({ code: 'SESSION_EXPIRED' }) };

    it('refuses a token whose session has ended, though the account is fine', async () => {
      endedSessions.isEnded.mockResolvedValue(true);

      await expect(strategy.validate(accessToken({ sid: 'family-1' }))).rejects.toMatchObject(
        sessionExpired,
      );
      expect(endedSessions.isEnded).toHaveBeenCalledWith(USER_ID, 'family-1');
    });

    it('accepts a token whose session is still open, and says which session it is', async () => {
      const result = await strategy.validate(accessToken({ sid: 'family-1' }));

      expect(result).toEqual({
        userId: USER_ID,
        email: 'account@example.com',
        role: UserRole.CONSUMER,
        sessionId: 'family-1',
      });
      expect(endedSessions.isEnded).toHaveBeenCalledWith(USER_ID, 'family-1');
    });

    it('checks no session for a token issued before sessions were named', async () => {
      const result = await strategy.validate(accessToken());

      expect(result.userId).toBe(USER_ID);
      expect(result).not.toHaveProperty('sessionId');
      expect(endedSessions.isEnded).not.toHaveBeenCalled();
    });

    it('reports an inactive account as such even when its session has also ended', async () => {
      usersService.findAccessTokenSubject.mockResolvedValue(
        account({ status: UserStatus.SUSPENDED }),
      );
      endedSessions.isEnded.mockResolvedValue(true);

      await expect(strategy.validate(accessToken({ sid: 'family-1' }))).rejects.toMatchObject({
        response: expect.objectContaining({ code: 'ACCOUNT_INACTIVE' }),
      });
    });

    it('starts both lookups before waiting for either', async () => {
      let releaseAccount: (value: AccessTokenSubject) => void = () => undefined;
      usersService.findAccessTokenSubject.mockReturnValue(
        new Promise<AccessTokenSubject>(resolve => {
          releaseAccount = resolve;
        }),
      );

      const pending = strategy.validate(accessToken({ sid: 'family-1' }));
      await Promise.resolve();
      expect(endedSessions.isEnded).toHaveBeenCalledWith(USER_ID, 'family-1');

      releaseAccount(account());
      const result = await pending;
      expect(result.userId).toBe(USER_ID);
    });
  });
});
