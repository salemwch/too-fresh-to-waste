import { Injectable, UnauthorizedException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PassportStrategy } from '@nestjs/passport';
import { Request } from 'express';
import { ExtractJwt, Strategy } from 'passport-jwt';

import { UsersService } from 'src/users/user.service';
import { COOKIE_NAMES } from 'src/common/utils/cookie-security.util';

import { appError } from '../../common/errors';
import { SessionRevocationService } from '../services/session-revocation.service';
import { acceptedAccessTokenAlgorithms, accessTokenKeyProvider } from '../utils/access-token-keys';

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
    private readonly endedSessions: SessionRevocationService,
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
      // The key comes from the token's own algorithm: the ES256 public key,
      // or JWT_SECRET for HS256 while legacy tokens are accepted (audit F-07).
      secretOrKeyProvider: accessTokenKeyProvider(configService),
      algorithms: acceptedAccessTokenAlgorithms(configService),
    });
  }

  /**
   * The signature and expiry are already verified. The account decides the
   * rest on every request (see access-token-subject.ts): the token must be an
   * access token, for an ACTIVE account, at the account's current revocation
   * version. Role, email and organisation come from the account.
   *
   * A token that names its session (`sid`) must also belong to a session
   * that has not ended, so a signed-out device's token stops working at once.
   * Both lookups run together; the session check adds no round trip. A token
   * from before `sid` existed has no session to check and keeps the account
   * check alone.
   */
  async validate(payload: Record<string, unknown>): Promise<AuthenticatedAccount> {
    const claims = readAccessTokenClaims(payload);
    if (claims === null) {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    const [subject, sessionEnded] = await Promise.all([
      this.usersService.findAccessTokenSubject(claims.userId),
      claims.sid === undefined ? false : this.endedSessions.isEnded(claims.userId, claims.sid),
    ]);
    const decision = decideAccessToken(claims, subject);
    if (!decision.ok) {
      throw new UnauthorizedException(
        appError(decision.reason === 'revoked' ? 'SESSION_EXPIRED' : 'ACCOUNT_INACTIVE'),
      );
    }
    if (sessionEnded) {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }
    return claims.sid === undefined
      ? decision.account
      : { ...decision.account, sessionId: claims.sid };
  }
}
