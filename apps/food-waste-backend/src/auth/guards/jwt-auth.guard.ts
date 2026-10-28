import { ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthGuard } from '@nestjs/passport';

import { appError } from '../../common/errors';
export interface JwtUser {
  userId: string;
  email: string;
  role: string;
  iat?: number;
  exp?: number;
}

export interface JwtError extends Error {
  name: string;
  message: string;
}

@Injectable()
export class JwtAuthGuard extends AuthGuard('jwt') {
  constructor(private readonly reflector: Reflector) {
    super();
  }

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>('isPublic', [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      // Attempt to populate req.user when a valid token is present.
      // Failures are silently swallowed — public routes must never reject
      // solely because a token is missing or stale.
      try {
        await super.canActivate(context);
      } catch {
        // no-op: no valid token, req.user stays undefined
      }
      return true;
    }
    return super.canActivate(context) as Promise<boolean>;
  }

  /**
   * `err` is the strategy's own refusal (revoked, inactive account), kept as
   * is. A token passport-jwt could not verify arrives in `info` instead: a
   * jsonwebtoken error for an expired, tampered or malformed token (the
   * session is over, the apps refresh), anything else for no token at all.
   * Both used to answer LINK_INVALID, the email-link code, so every routine
   * expiry was logged as "This link is invalid or has expired" (2026-10-28).
   */
  override handleRequest<TUser = JwtUser>(
    err: JwtError | null,
    user: JwtUser | null,
    info: unknown,
    _context: ExecutionContext,
  ): TUser {
    if (err) {
      throw err;
    }
    if (!user) {
      throw new UnauthorizedException(
        appError(isTokenVerificationError(info) ? 'SESSION_EXPIRED' : 'AUTH_REQUIRED'),
      );
    }
    return user as TUser;
  }
}

/** The errors jsonwebtoken throws for a token it could not verify. */
const TOKEN_VERIFICATION_ERRORS: ReadonlySet<string> = new Set([
  'TokenExpiredError',
  'JsonWebTokenError',
  'NotBeforeError',
]);

function isTokenVerificationError(info: unknown): boolean {
  return info instanceof Error && TOKEN_VERIFICATION_ERRORS.has(info.name);
}
