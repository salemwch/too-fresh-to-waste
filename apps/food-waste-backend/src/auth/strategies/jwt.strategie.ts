import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { UsersService } from 'src/users/user.service';
import { COOKIE_NAMES } from 'src/common/utils/cookie-security.util';

import { appError } from '../../common/errors';

import {
  type AuthenticatedAccount,
  decideAccessToken,
  readAccessTokenClaims,
} from './access-token-subject';

/** The claims TokenService.generateTokenPair puts in an access token. */
export interface JwtPayload {
  sub: string;
  email: string;
  role: string;
  ver: number;
  jti?: string;
  requiresPasswordChange?: boolean;
  organizationId?: string;
  assignedEstablishmentId?: string;
  iat?: number;
  exp?: number;
}

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
  constructor(
    readonly configService: ConfigService,
    readonly usersService: UsersService,
  ) {
    super({
      // ✅ Priority: Authorization header FIRST (mobile), then cookies (web)
      // This ensures mobile apps don't accidentally use stale cookies
      jwtFromRequest: ExtractJwt.fromExtractors([
        ExtractJwt.fromAuthHeaderAsBearerToken(), // Mobile: Authorization header
        (request: Request): string | null => {
          const cookies: unknown = request.cookies;
          if (cookies === null || cookies === undefined || typeof cookies !== 'object') {
            return null;
          }

          const accessToken = (cookies as Record<string, unknown>)[COOKIE_NAMES.ACCESS_TOKEN];
          return typeof accessToken === 'string' ? accessToken : null;
        }, // Web: Cookie fallback
      ]),
      ignoreExpiration: false,
      secretOrKey: configService.getOrThrow<string>('JWT_SECRET'),
      algorithms: ['HS256'] as const,
    });
  }

  /**
   * The signature and expiry are already verified. The account decides the
   * rest on every request (see access-token-subject.ts): the token must be an
   * access token, for an ACTIVE account, at the account's current revocation
   * version. Role, email and organisation come from the account.
   */
  async validate(payload: Record<string, unknown>): Promise<AuthenticatedAccount> {
    const claims = readAccessTokenClaims(payload);
    if (claims === null) {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    const subject = await this.usersService.findAccessTokenSubject(claims.userId);
    const decision = decideAccessToken(claims, subject);
    if (!decision.ok) {
      throw new UnauthorizedException(
        appError(decision.reason === 'revoked' ? 'SESSION_EXPIRED' : 'ACCOUNT_INACTIVE'),
      );
    }
    return decision.account;
  }
}
