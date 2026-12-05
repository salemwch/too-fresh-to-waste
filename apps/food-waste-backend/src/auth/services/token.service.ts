import * as crypto from 'crypto';

import { UserRole } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { v4 as uuidv4 } from 'uuid';

import { accessTokenSignOptions } from '../utils/access-token-keys';
import {
  parseTokenLifetimeSeconds,
  UNPARSEABLE_LIFETIME_SECONDS,
} from '../../config/token-lifetimes';
import { RefreshToken, RefreshTokenDocument } from '../schemas/refresh-token.schema';
import { browserOf, platformOf } from '../utils/device-info';

import {
  ORPHANED_REVOKE_REASON,
  ROTATION_REVOKE_REASON,
  SESSION_CONTINUING_REASONS,
} from './session-reasons';
import { SessionRevocationService } from './session-revocation.service';

/**
 * Token Payload Interface
 * Extends standard JWT claims with custom fields
 */
export interface TokenPayload {
  sub: string; // User ID
  email: string;
  role: UserRole;
  jti: string; // JWT ID
  iat: number; // Issued at (Unix timestamp)
  exp: number; // Expiration (Unix timestamp)
  familyId?: string; // Token family for rotation tracking
  ver?: number; // Token revocation version
  requiresPasswordChange?: boolean; // Set for admin-created accounts that must change password on first login
}

/**
 * Token Generation Result
 */
export interface TokenPair {
  accessToken: string;
  refreshToken: string;
  jti: string;
  familyId: string;
}

/**
 * Device Information Interface
 */
export interface DeviceInfo {
  deviceId?: string;
  deviceName?: string;
  platform?: string;
  browser?: string;
  ipAddress?: string;
  userAgent?: string;
}

/**
 * Token Validation Result
 */
export interface TokenValidationResult {
  isValid: boolean;
  userId?: string;
  jti?: string;
  familyId?: string;
  payload?: TokenPayload;
  error?: string;
  shouldRevokeFamily?: boolean; // True if token reuse detected
  rememberMe?: boolean; // Persisted flag — propagated to rotated tokens
  /** The session's sign-in time (null when the token predates it): propagated to rotated tokens. */
  authTime?: Date | null;
}

// Which revocation reasons continue a session: see session-reasons.ts.
export { ORPHANED_REVOKE_REASON, ROTATION_REVOKE_REASON } from './session-reasons';

/** The reason single-device logout records. Terminal, unlike a rotation. */
export const LOGOUT_REVOKE_REASON = 'User logout';

/** The reason ending another device's session from the sessions list records. Terminal. */
export const SESSION_TERMINATED_REASON = 'Session terminated by the user';

/** The reason the other sessions record when two-step is turned on or off. Terminal. */
export const MFA_CHANGED_REVOKE_REASON = 'Two-step verification changed';

/**
 * How long a token revoked by rotation keeps its session live without a stored
 * successor. A refresh revokes the old token before it stores the new one; the
 * gap is milliseconds. A rotation whose successor never got stored (the insert
 * failed) leaves a family no client can refresh, and must not read as live
 * until the revoked token is purged two days later.
 */
export const ROTATION_GRACE_MS = 60_000;

/** A socket's session: the refresh-token family named by its token's `sid`. */
export interface SessionRef {
  userId: string;
  sessionId: string;
}

/** What validateRefreshToken checks a refresh token against, from the account. */
export interface AccountTokenState {
  tokenRevocationVersion: number;
  lastTokenInvalidation?: Date | null | undefined;
}

/** A signed-in device as the sessions list shows it: one live refresh-token family. */
export interface LiveSession {
  /** The refresh-token family, which access tokens carry as `sid`. */
  sessionId: string;
  deviceInfo: Pick<DeviceInfo, 'deviceName' | 'platform' | 'browser' | 'ipAddress'>;
  /** When the device signed in: the oldest token of the family still stored. */
  startedAt: Date;
  /** When the device last refreshed: its current token was issued then. */
  lastActivityAt: Date;
  /** When the device is signed out unless it refreshes first. */
  expiresAt: Date;
}

/**
 * TokenService
 *
 * Enterprise-grade token management service with:
 * - JWT ID (jti) generation and tracking
 * - Token family management for rotation detection
 * - Token fixation attack prevention via issuedAt validation
 * - Automatic token cleanup and revocation
 * - Comprehensive security logging
 *
 * Security Principles:
 * 1. Every token has a unique JTI (prevents replay attacks)
 * 2. Tokens belong to families (detects token theft via rotation)
 * 3. IssuedAt timestamps prevent fixation attacks
 * 4. Hashed storage (defense in depth)
 * 5. Automatic cleanup of expired/revoked tokens
 */
/** A recorded value that names nothing, written by sign-ins before deviceInfoFrom. */
const UNNAMED = new Set(['', 'unknown']);
const named = (value: string | undefined): string | undefined =>
  value !== undefined && !UNNAMED.has(value.toLowerCase()) ? value : undefined;

/**
 * The device details the sessions list shows. Platform and browser are read
 * from the recorded user agent first, with the recorded values as a fallback:
 * tokens stored before deviceInfoFrom carry labels from a parser that read
 * Android as Linux and an iPhone as macOS, and Google sign-ins recorded none.
 * "unknown" is left out, so a client shows its own translated label.
 */
function describeDevice(device: RefreshToken['deviceInfo']): LiveSession['deviceInfo'] {
  const userAgent = named(device?.userAgent);
  const deviceName = named(device?.deviceName);
  const platform = platformOf(userAgent) ?? named(device?.platform);
  const browser = browserOf(userAgent) ?? named(device?.browser);
  const ipAddress = named(device?.ipAddress);
  return {
    ...(deviceName ? { deviceName } : {}),
    ...(platform ? { platform } : {}),
    ...(browser ? { browser } : {}),
    ...(ipAddress ? { ipAddress } : {}),
  };
}

@Injectable()
export class TokenService {
  private readonly logger = new Logger(TokenService.name);

  constructor(
    @InjectModel(RefreshToken.name)
    private readonly refreshTokenModel: Model<RefreshTokenDocument>,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly endedSessions: SessionRevocationService,
  ) {}

  /**
   * Generate new token pair with JTI and family tracking
   *
   * @param userId - User ID
   * @param email - User email
   * @param role - User role
   * @param deviceInfo - Optional device metadata
   * @param parentJti - Optional parent token JTI for rotation
   * @param existingFamilyId - Optional existing family ID for rotation
   * @param tokenRevocationVersion - User's current token revocation version
   * @param rememberMe - Whether to issue long-lived refresh token
   * @param requiresPasswordChange - Embed into access token for admin-created accounts
   * @param carriedAuthTime - On a rotation (parentJti set), the sign-in time of
   *   the token it replaces; null or absent stores none (read as not recent).
   *   A new session (no parentJti) is a sign-in: its time is now.
   * @returns Token pair with metadata
   */
  async generateTokenPair(
    userId: string,
    email: string,
    role: UserRole,
    deviceInfo?: DeviceInfo,
    parentJti?: string,
    existingFamilyId?: string,
    tokenRevocationVersion: number = 0,
    rememberMe: boolean = false,
    requiresPasswordChange: boolean = false,
    organizationId?: string,
    assignedEstablishmentId?: string,
    carriedAuthTime?: Date | null,
  ): Promise<TokenPair> {
    const now = Math.floor(Date.now() / 1000);
    const authTime = parentJti === undefined ? new Date() : (carriedAuthTime ?? undefined);

    // Generate unique JTI and family ID
    const jti = uuidv4();
    const familyId = existingFamilyId ?? uuidv4();

    // Calculate expiration times in seconds
    const accessExpiresInSec = this.parseExpiration(
      this.configService.get<string>('JWT_EXPIRES_IN') ?? '15m',
    );
    const refreshExpiresInSec = this.parseExpiration(
      this.configService.get<string>(
        rememberMe ? 'JWT_REFRESH_REMEMBER_ME_EXPIRES_IN' : 'JWT_REFRESH_EXPIRES_IN',
        // Fallbacks mirror the Joi defaults in env.validation.ts. Both are
        // unreachable (Joi supplies each) but kept aligned so neither misstates
        // the policy — the old '7d' here was contradicted by a '365d' schema
        // default, and the schema is what actually won.
      ) ?? (rememberMe ? '365d' : '30d'),
    );

    // Create token payloads WITHOUT exp/iat - let JWT library handle them
    // This avoids conflict with expiresIn option from global JwtModule config
    const accessPayload = {
      sub: userId,
      email,
      role,
      jti: uuidv4(), // Access token gets its own JTI
      ver: tokenRevocationVersion,
      // The session this token belongs to: its refresh-token family. Long-lived
      // connections check it (findLiveSessionIds), and logout ends it. HTTP
      // requests only check its shape (readAccessTokenClaims).
      sid: familyId,
      requiresPasswordChange,
      ...(organizationId ? { organizationId } : {}),
      ...(assignedEstablishmentId ? { assignedEstablishmentId } : {}),
    };

    const refreshPayload = {
      sub: userId,
      email,
      role,
      jti,
      familyId,
      ver: tokenRevocationVersion,
    };

    // Sign tokens with expiresIn as number (seconds)
    // JWT library will automatically add iat and exp claims
    const [accessToken, refreshToken] = await Promise.all([
      // ES256 when the access-token key pair is configured (audit F-07).
      this.jwtService.signAsync(
        accessPayload,
        accessTokenSignOptions(this.configService, accessExpiresInSec),
      ),
      this.jwtService.signAsync(refreshPayload, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET') ?? '',
        expiresIn: refreshExpiresInSec, // seconds
      }),
    ]);

    // Store refresh token metadata
    await this.storeRefreshToken({
      jti,
      tokenHash: this.hashToken(refreshToken),
      userId,
      familyId,
      // Full precision, not the JWT's whole-second `iat`: validateRefreshToken
      // compares this with lastTokenInvalidation (milliseconds), and a token
      // issued in the same second as an invalidation, after it (the forced
      // password change does both), was otherwise refused as older.
      issuedAt: new Date(),
      authTime,
      expiresAt: new Date((now + refreshExpiresInSec) * 1000),
      tokenVersion: tokenRevocationVersion,
      deviceInfo,
      parentJti,
      rememberMe,
    });

    this.logger.log(`Generated token pair for user ${userId}`, {
      jti,
      familyId,
      isRotation: !!parentJti,
      devicePlatform: deviceInfo?.platform,
    });

    return {
      accessToken,
      refreshToken,
      jti,
      familyId,
    };
  }

  /**
   * Validate refresh token and check for security violations
   *
   * Performs:
   * 1. JWT signature validation
   * 2. Token existence check in database
   * 3. Revocation status check
   * 4. Token fixation attack prevention (issuedAt validation)
   * 5. Token family compromise detection
   *
   * @param token - Refresh token string
   * @param userLastTokenInvalidation - User's last token invalidation timestamp
   * @param userTokenRevocationVersion - User's current token revocation version
   * @returns Validation result with security indicators
   */
  async validateRefreshToken(
    token: string,
    userLastTokenInvalidation?: Date,
    userTokenRevocationVersion: number = 0,
  ): Promise<TokenValidationResult> {
    try {
      // 1. Verify JWT signature and decode
      const jwtRefreshSecretToken = this.configService.get<string>('JWT_REFRESH_SECRET');
      const payload = await this.jwtService.verifyAsync<TokenPayload>(token, {
        ...(jwtRefreshSecretToken !== undefined ? { secret: jwtRefreshSecretToken } : {}),
      });

      if (!payload.jti || !payload.sub) {
        return {
          isValid: false,
          error: 'Missing required claims (jti or sub)',
        };
      }

      // 2. Check token revocation version
      if (payload.ver !== undefined && payload.ver < userTokenRevocationVersion) {
        this.logger.warn(`Token revocation version mismatch for user ${payload.sub}`, {
          tokenVersion: payload.ver,
          currentVersion: userTokenRevocationVersion,
        });
        return {
          isValid: false,
          error: 'Token revocation version mismatch',
        };
      }

      // 3. Find token record in database
      const tokenRecord = await this.refreshTokenModel.findOne({
        jti: payload.jti,
        userId: payload.sub,
      });

      if (!tokenRecord) {
        this.logger.warn(`Token not found in database`, {
          jti: payload.jti,
          userId: payload.sub,
        });
        return {
          isValid: false,
          error: 'Token not found',
        };
      }

      // 4. Check if token is revoked
      if (tokenRecord.isRevoked) {
        // ── Rotation-recovery grace period ──
        // When a token was revoked via normal rotation (not a security event)
        // and the replacement child token was NEVER actually used, the client
        // clearly never received the new tokens (app suspended, Keychain
        // locked, network dropped mid-response). Allow re-issue by revoking
        // the orphaned child and falling through to the remaining checks.
        // This is the "automatic reuse detection" pattern (Auth0, Okta, RFC).
        if (tokenRecord.revokedReason === ROTATION_REVOKE_REASON) {
          const childToken = await this.refreshTokenModel.findOne({
            parentJti: payload.jti,
            familyId: tokenRecord.familyId,
          });

          if (childToken && !childToken.lastUsedAt && !childToken.isRevoked) {
            // Child was never used → client never received it → allow retry
            await this.refreshTokenModel.updateOne(
              { _id: childToken._id, isRevoked: false },
              {
                $set: {
                  isRevoked: true,
                  revokedAt: new Date(),
                  revokedReason: ORPHANED_REVOKE_REASON,
                },
              },
            );

            this.logger.log(`Rotation recovery: orphaned child revoked, allowing re-issue`, {
              oldJti: payload.jti,
              childJti: childToken.jti,
              familyId: tokenRecord.familyId,
              userId: payload.sub,
            });

            // Fall through to steps 5-8 (expiry, fixation, compromise checks)
          } else if (childToken?.lastUsedAt) {
            // Child WAS used → both old and new tokens are in play → theft
            this.logger.error(`Token reuse detected: parent and child both used`, {
              parentJti: payload.jti,
              childJti: childToken.jti,
              familyId: tokenRecord.familyId,
              userId: payload.sub,
              childLastUsedAt: childToken.lastUsedAt,
            });

            return {
              isValid: false,
              error: 'Token reuse detected',
              shouldRevokeFamily: true,
              familyId: tokenRecord.familyId,
            };
          } else {
            // No child found or child already revoked → normal rejection
            this.logger.warn(`Revoked token used`, {
              jti: payload.jti,
              userId: payload.sub,
              revokedAt: tokenRecord.revokedAt,
              reason: tokenRecord.revokedReason,
            });
            return {
              isValid: false,
              error: 'Token has been revoked',
            };
          }
        } else {
          // Non-rotation revocation (logout, security event) → always reject
          this.logger.warn(`Revoked token used`, {
            jti: payload.jti,
            userId: payload.sub,
            revokedAt: tokenRecord.revokedAt,
            reason: tokenRecord.revokedReason,
          });
          return {
            isValid: false,
            error: 'Token has been revoked',
          };
        }
      }

      // 5. Check if token is expired
      if (tokenRecord.expiresAt < new Date()) {
        this.logger.warn(`Expired token used`, {
          jti: payload.jti,
          userId: payload.sub,
          expiresAt: tokenRecord.expiresAt,
        });
        return {
          isValid: false,
          error: 'Token has expired',
        };
      }

      // 6. Token Fixation Attack Prevention
      // Reject tokens issued before user's last security event
      if (userLastTokenInvalidation && tokenRecord.issuedAt < userLastTokenInvalidation) {
        this.logger.warn(`Token fixation attack detected`, {
          jti: payload.jti,
          userId: payload.sub,
          tokenIssuedAt: tokenRecord.issuedAt,
          lastInvalidation: userLastTokenInvalidation,
        });

        // Mark this token and its family as compromised
        await this.markFamilyAsCompromised(
          tokenRecord.familyId,
          'Token issued before security event (fixation attack prevention)',
        );

        return {
          isValid: false,
          error: 'Token issued before security event',
          shouldRevokeFamily: true,
        };
      }

      // 7. Token Family Compromise Detection
      // Check if any token in this family has been reused (indicates theft)
      if (tokenRecord.securityMetadata.isCompromised) {
        this.logger.error(`Compromised token family used`, {
          jti: payload.jti,
          familyId: tokenRecord.familyId,
          userId: payload.sub,
          compromisedReason: tokenRecord.securityMetadata.compromisedReason,
        });

        return {
          isValid: false,
          error: 'Token family compromised',
          shouldRevokeFamily: true,
        };
      }

      // 8. Update last used timestamp
      await this.refreshTokenModel.updateOne(
        { _id: tokenRecord._id },
        {
          $set: { lastUsedAt: new Date() },
        },
      );

      this.logger.debug(`Token validated successfully`, {
        jti: payload.jti,
        userId: payload.sub,
        familyId: tokenRecord.familyId,
      });

      return {
        isValid: true,
        userId: payload.sub,
        jti: payload.jti,
        familyId: tokenRecord.familyId,
        payload,
        rememberMe: tokenRecord.rememberMe ?? false,
        authTime: tokenRecord.authTime ?? null,
      };
    } catch (error) {
      this.logger.warn(`Token validation failed`, {
        error: error instanceof Error ? error.message : 'Unknown error',
      });

      return {
        isValid: false,
        error: error instanceof Error ? error.message : 'Token validation failed',
      };
    }
  }

  /**
   * Rotate refresh token (used during token refresh)
   *
   * Creates a new token in the same family and revokes the old one
   * This enables detection of token theft (reuse of old token)
   *
   * @param oldJti - JTI of token being rotated
   * @returns True if rotation successful
   */
  async rotateToken(oldJti: string): Promise<boolean> {
    try {
      const oldToken = await this.refreshTokenModel.findOne({ jti: oldJti });

      if (!oldToken) {
        this.logger.warn(`Cannot rotate - token not found`, { jti: oldJti });
        return false;
      }

      // Mark old token as revoked (soft delete). Only while it is still
      // unrevoked: a logout or a reuse revocation that landed since the token
      // was validated must keep its terminal reason, or the family would read
      // as live again. The caller's ended-family check then refuses the refresh.
      const rotated = await this.refreshTokenModel.updateOne(
        { _id: oldToken._id, isRevoked: false },
        {
          $set: {
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: ROTATION_REVOKE_REASON,
          },
          $inc: {
            'securityMetadata.rotationCount': 1,
          },
        },
      );

      if (rotated.modifiedCount === 0) {
        this.logger.warn('Token was revoked before it could be rotated', { jti: oldJti });
        return false;
      }

      this.logger.debug(`Token rotated successfully`, {
        oldJti,
        familyId: oldToken.familyId,
        rotationCount: oldToken.securityMetadata.rotationCount + 1,
      });

      return true;
    } catch (error) {
      this.logger.error(`Error rotating token`, {
        jti: oldJti,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return false;
    }
  }

  /**
   * Revoke all tokens for a user
   *
   * @param userId - User ID
   * @param reason - Revocation reason
   */
  async revokeTokensBefore(
    userId: string,
    cutoff: { version: number; at: Date },
    reason: string,
  ): Promise<number> {
    const result = await this.refreshTokenModel.updateMany(
      {
        userId,
        isRevoked: false,
        $or: [
          { tokenVersion: { $lt: cutoff.version } },
          // Old format: stored before tokens recorded their version.
          { tokenVersion: null, issuedAt: { $lt: cutoff.at } },
        ],
      },
      { $set: { isRevoked: true, revokedAt: new Date(), revokedReason: reason } },
    );
    this.logger.log(`Revoked the tokens issued before a revocation`, {
      userId,
      count: result.modifiedCount,
      reason,
    });
    return result.modifiedCount;
  }

  /**
   * Revoke all tokens for a user (see revokeTokensBefore for a revocation
   * that must spare sessions started after it).
   */
  async revokeAllUserTokens(userId: string, reason: string): Promise<number> {
    try {
      const result = await this.refreshTokenModel.updateMany(
        { userId, isRevoked: false },
        {
          $set: {
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: reason,
          },
        },
      );

      this.logger.log(`Revoked all tokens for user`, {
        userId,
        count: result.modifiedCount,
        reason,
      });

      return result.modifiedCount;
    } catch (error) {
      this.logger.error(`Error revoking user tokens`, {
        userId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return 0;
    }
  }

  /**
   * Ends one session: the refresh-token family `familyId` of `userId`
   * (single-device logout). Every token of the family that is unrevoked or
   * was revoked by rotation gets the terminal `reason`; tokens already
   * revoked for a terminal reason keep theirs. Marking the rotated tokens too
   * is what makes the end stick: an old token presented later is refused, and
   * a refresh racing this call finds the family ended (isFamilyEnded) even if
   * it stores its new token afterwards. Scoped to the user, so a family id
   * can only end its own user's session.
   *
   * Never throws; false when the write fails. Logged at info level: this is a
   * routine sign-out, unlike the theft path that revokeFamilyTokens logs as a
   * warning.
   */
  async endFamily(
    userId: string,
    familyId: string,
    reason: string = LOGOUT_REVOKE_REASON,
  ): Promise<boolean> {
    let stored = false;
    try {
      const result = await this.refreshTokenModel.updateMany(
        {
          userId,
          familyId,
          $or: [{ isRevoked: false }, { revokedReason: { $in: SESSION_CONTINUING_REASONS } }],
        },
        { $set: { isRevoked: true, revokedAt: new Date(), revokedReason: reason } },
      );
      this.logger.log('Session ended', { familyId, count: result.modifiedCount, reason });
      stored = true;
    } catch (error) {
      this.logger.error('Error ending session', {
        familyId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
    // Recorded even when the write failed: the session was ended, so its
    // access tokens must stop now rather than when they expire. A failed write
    // is kept on the list for as long as a refresh token can live, so a late
    // refresh is still refused (and retries the write) instead of reviving it.
    await this.endedSessions.markEnded(
      [familyId],
      stored ? undefined : this.longestRefreshLifetimeSeconds(),
    );
    return stored;
  }

  /**
   * Ends every session of `userId` except `keepFamilyId` (the caller's own),
   * as endFamily ends one, in one write: every refresh token of another
   * family that is unrevoked or revoked by rotation (a session in its
   * rotation grace) gets the terminal `reason`. One write, not a list then a
   * write, so a session signed in between the two cannot survive. The
   * sessions it ended are read back (the tokens it stamped, by reason and
   * time) and their access tokens refused at once (markEnded). Returns their
   * ids, and `stored: true`.
   *
   * When the write fails, the sessions open at that moment are listed and
   * marked ended for as long as a refresh token can live, so a refresh of
   * them is refused, and `stored` is false (their refresh tokens are still
   * unrevoked in the database, as endFamily reports false). Throws only when
   * the sessions cannot be listed (after the write, or after a failed one):
   * the caller must fail closed.
   */
  async endOtherFamilies(
    userId: string,
    keepFamilyId: string,
    reason: string,
  ): Promise<{ familyIds: string[]; stored: boolean }> {
    const others = {
      userId,
      familyId: { $ne: keepFamilyId },
      $or: [{ isRevoked: false }, { revokedReason: { $in: SESSION_CONTINUING_REASONS } }],
    };
    const revokedAt = new Date();
    let modified: number;
    try {
      const result = await this.refreshTokenModel.updateMany(others, {
        $set: { isRevoked: true, revokedAt, revokedReason: reason },
      });
      modified = result.modifiedCount;
    } catch (error) {
      this.logger.error('Error ending the other sessions', {
        userId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      const open = (await this.refreshTokenModel.distinct('familyId', others)).map(String);
      await this.endedSessions.markEnded(open, this.longestRefreshLifetimeSeconds());
      return { familyIds: open, stored: false };
    }
    const stamped = await this.refreshTokenModel.distinct('familyId', {
      userId,
      familyId: { $ne: keepFamilyId },
      revokedReason: reason,
      revokedAt,
    });
    const familyIds = stamped.map(String);
    this.logger.log('Other sessions ended', {
      userId,
      sessions: familyIds.length,
      count: modified,
      reason,
    });
    await this.endedSessions.markEnded(familyIds);
    return { familyIds, stored: true };
  }

  /**
   * Whether the session has ended: a token of the family was revoked for a
   * reason that ends a session, or the family is on the ended-session list.
   * The list also holds a session whose database write failed (endFamily
   * records it regardless), so a refresh of that session is refused and its
   * caller retries the write, instead of issuing access tokens JwtStrategy
   * would refuse.
   */
  async isFamilyEnded(userId: string, familyId: string): Promise<boolean> {
    const [stored, listed] = await Promise.all([
      this.refreshTokenModel.exists({
        userId,
        familyId,
        isRevoked: true,
        revokedReason: { $nin: SESSION_CONTINUING_REASONS },
      }),
      this.endedSessions.isEnded(userId, familyId),
    ]);
    return stored !== null || listed;
  }

  /**
   * When the session (refresh-token family) was signed in: the sign-in time
   * (authTime) its current token carries, copied through every refresh. The
   * current token is the newest unrevoked one or, inside a refresh (between
   * revoking the old token and storing the new one), the one rotation revoked
   * less than ROTATION_GRACE_MS ago: the session is live then too
   * (findLiveSessionIds), and its sign-in time has not changed. Null when the
   * session has neither, or its token predates the field: callers read null
   * as "not recent" (fail closed). Not the oldest stored token: tokens are
   * purged once their own expiry passes, so after a refresh near expiry the
   * oldest left is the refresh itself.
   */
  async sessionAuthTime(userId: string, familyId: string): Promise<Date | null> {
    const current = await this.refreshTokenModel
      .findOne({
        userId,
        familyId,
        $or: [
          { isRevoked: false },
          {
            revokedReason: { $in: SESSION_CONTINUING_REASONS },
            revokedAt: { $gt: new Date(Date.now() - ROTATION_GRACE_MS) },
          },
        ],
      })
      .sort({ issuedAt: -1 })
      .select({ authTime: 1 })
      .lean<{ authTime?: Date | null }>()
      .exec();
    return current?.authTime instanceof Date ? current.authTime : null;
  }

  /**
   * The ids, among `sessions`, of sessions that are still live: the family
   * has an unexpired token that is either unrevoked or was revoked by rotation
   * less than ROTATION_GRACE_MS ago, and no token revoked for a reason that
   * ends a session. The rotation allowance covers the instant inside a refresh
   * between revoking the old token and storing the new one, which must not
   * read as a logout. Two queries, whatever the number of sessions.
   */
  async findLiveSessionIds(sessions: readonly SessionRef[]): Promise<Set<string>> {
    if (sessions.length === 0) {
      return new Set();
    }
    const scope = {
      userId: { $in: [...new Set(sessions.map(session => session.userId))] },
      familyId: { $in: [...new Set(sessions.map(session => session.sessionId))] },
    };
    const [unexpired, ended] = await Promise.all([
      this.refreshTokenModel.distinct('familyId', {
        ...scope,
        expiresAt: { $gt: new Date() },
        $or: [
          { isRevoked: false },
          {
            revokedReason: { $in: SESSION_CONTINUING_REASONS },
            revokedAt: { $gt: new Date(Date.now() - ROTATION_GRACE_MS) },
          },
        ],
      }),
      this.refreshTokenModel.distinct('familyId', {
        ...scope,
        isRevoked: true,
        revokedReason: { $nin: SESSION_CONTINUING_REASONS },
      }),
    ]);
    const endedIds = new Set(ended.map(String));
    return new Set(unexpired.map(String).filter(id => !endedIds.has(id)));
  }

  /**
   * Every device signed in to the account: one entry per live refresh-token
   * family, most recently active first. "Live" is findLiveSessionIds's
   * definition, the one sockets and sign-out use, so a session listed here is
   * exactly a session terminating would end.
   *
   * A family whose current token validateRefreshToken would refuse is not a
   * signed-in device, so the account's revocation state applies here exactly
   * as it does there: a token issued before `lastTokenInvalidation`, or at a
   * version below the account's, is left out. Paths that bump the version
   * without revoking refresh tokens (a password change from the profile, a
   * Google link that ends a squatter's sessions) would otherwise list devices
   * that can no longer refresh.
   *
   * The device details are those of the family's current token (each refresh
   * records the device again), and the sign-in time is the oldest token still
   * stored: revoked tokens are purged two days after revocation, so for a
   * session older than that it is when its oldest surviving token was issued.
   */
  async listLiveSessions(userId: string, account: AccountTokenState): Promise<LiveSession[]> {
    const current = await this.refreshTokenModel
      .find({
        userId,
        isRevoked: false,
        expiresAt: { $gt: new Date() },
        ...(account.lastTokenInvalidation
          ? { issuedAt: { $gte: account.lastTokenInvalidation } }
          : {}),
        $or: [
          { tokenVersion: { $exists: false } },
          { tokenVersion: { $gte: account.tokenRevocationVersion } },
        ],
      })
      .select('familyId deviceInfo issuedAt expiresAt')
      .sort({ issuedAt: -1 })
      .lean<Array<Pick<RefreshToken, 'familyId' | 'deviceInfo' | 'issuedAt' | 'expiresAt'>>>()
      .exec();

    // Normally one unrevoked token per family; if a race left two, the newest wins.
    const newest = new Map<string, (typeof current)[number]>();
    for (const token of current) {
      if (!newest.has(token.familyId)) {
        newest.set(token.familyId, token);
      }
    }
    if (newest.size === 0) {
      return [];
    }

    const familyIds = [...newest.keys()];
    const [live, starts] = await Promise.all([
      this.findLiveSessionIds(familyIds.map(sessionId => ({ userId, sessionId }))),
      this.refreshTokenModel
        .aggregate<{ _id: string; startedAt: Date }>([
          { $match: { userId, familyId: { $in: familyIds } } },
          { $group: { _id: '$familyId', startedAt: { $min: '$issuedAt' } } },
        ])
        .exec(),
    ]);
    const startedAt = new Map(starts.map(start => [start._id, start.startedAt]));

    const sessions: LiveSession[] = [];
    for (const [sessionId, token] of newest) {
      if (!live.has(sessionId)) {
        continue;
      }
      sessions.push({
        sessionId,
        deviceInfo: describeDevice(token.deviceInfo),
        startedAt: startedAt.get(sessionId) ?? token.issuedAt,
        lastActivityAt: token.issuedAt,
        expiresAt: token.expiresAt,
      });
    }
    return sessions;
  }

  /**
   * Revoke all tokens in a token family
   *
   * Used when token theft is detected (reuse of rotated token)
   *
   * @param familyId - Token family ID
   * @param reason - Revocation reason
   */
  async revokeFamilyTokens(familyId: string, reason: string): Promise<number> {
    let revoked = 0;
    let stored = false;
    try {
      // Rotated tokens too, as endFamily does: if the family's newest token
      // was rotated and its successor is not stored yet, nothing would carry a
      // terminal reason, and the refresh in flight would succeed.
      const result = await this.refreshTokenModel.updateMany(
        {
          familyId,
          $or: [{ isRevoked: false }, { revokedReason: { $in: SESSION_CONTINUING_REASONS } }],
        },
        {
          $set: {
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: reason,
          },
        },
      );

      this.logger.warn(`Revoked token family`, {
        familyId,
        count: result.modifiedCount,
        reason,
      });

      revoked = result.modifiedCount;
      stored = true;
    } catch (error) {
      this.logger.error(`Error revoking family tokens`, {
        familyId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
    // The family's access tokens may be in the thief's hands: refuse them now,
    // and for good if the write failed (see endFamily).
    await this.endedSessions.markEnded(
      [familyId],
      stored ? undefined : this.longestRefreshLifetimeSeconds(),
    );
    return revoked;
  }

  /**
   * Mark entire token family as compromised
   *
   * @param familyId - Token family ID
   * @param reason - Compromise reason
   */
  async markFamilyAsCompromised(familyId: string, reason: string): Promise<void> {
    let stored = false;
    try {
      await this.refreshTokenModel.updateMany(
        { familyId },
        {
          $set: {
            'securityMetadata.isCompromised': true,
            'securityMetadata.compromisedAt': new Date(),
            'securityMetadata.compromisedReason': reason,
            isRevoked: true,
            revokedAt: new Date(),
            revokedReason: `Family compromised: ${reason}`,
          },
        },
      );

      this.logger.error(`Token family marked as compromised`, {
        familyId,
        reason,
      });
      stored = true;
    } catch (error) {
      this.logger.error(`Error marking family as compromised`, {
        familyId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }
    // Same as revokeFamilyTokens: the family's access tokens stop now.
    await this.endedSessions.markEnded(
      [familyId],
      stored ? undefined : this.longestRefreshLifetimeSeconds(),
    );
  }

  /** The longest a refresh token can be signed for, standard or "remember me". */
  private longestRefreshLifetimeSeconds(): number {
    return Math.max(
      this.parseExpiration(this.configService.get<string>('JWT_REFRESH_EXPIRES_IN') ?? '30d'),
      this.parseExpiration(
        this.configService.get<string>('JWT_REFRESH_REMEMBER_ME_EXPIRES_IN') ?? '365d',
      ),
    );
  }

  /**
   * Cleanup expired and old revoked tokens
   *
   * Should be run periodically (e.g., daily cron job)
   *
   * @param olderThanDays - Remove revoked tokens older than N days
   */
  async cleanupTokens(olderThanDays: number = 30): Promise<number> {
    try {
      const cutoffDate = new Date();
      cutoffDate.setDate(cutoffDate.getDate() - olderThanDays);

      const result = await this.refreshTokenModel.deleteMany({
        $or: [
          { expiresAt: { $lt: new Date() } }, // Expired tokens
          {
            isRevoked: true,
            revokedAt: { $lt: cutoffDate }, // Old revoked tokens
          },
        ],
      });

      this.logger.log(`Cleaned up tokens`, {
        deletedCount: result.deletedCount,
        olderThanDays,
      });

      return result.deletedCount;
    } catch (error) {
      this.logger.error(`Error cleaning up tokens`, {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      return 0;
    }
  }

  /**
   * Get user's active token count
   *
   * @param userId - User ID
   */
  async getUserActiveTokenCount(userId: string): Promise<number> {
    const count = await this.refreshTokenModel.countDocuments({
      userId,
      isRevoked: false,
      expiresAt: { $gt: new Date() },
    });

    return count;
  }

  /**
   * Store refresh token metadata
   *
   * @param tokenData - Token metadata
   */
  private async storeRefreshToken(tokenData: {
    jti: string;
    tokenHash: string;
    userId: string;
    familyId: string;
    issuedAt: Date;
    authTime?: Date | undefined;
    expiresAt: Date;
    tokenVersion: number;
    deviceInfo?: DeviceInfo | undefined;
    parentJti?: string | undefined;
    rememberMe?: boolean | undefined;
  }): Promise<void> {
    try {
      await this.refreshTokenModel.create({
        ...tokenData,
        securityMetadata: {
          rotationCount: 0,
          isCompromised: false,
        },
      });
    } catch (error) {
      this.logger.error(`Error storing refresh token`, {
        jti: tokenData.jti,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }

  /**
   * Hash token for storage (defense in depth)
   *
   * @param token - Token string
   * @returns SHA-256 hash
   */
  private hashToken(token: string): string {
    return crypto.createHash('sha256').update(token).digest('hex');
  }

  /**
   * Parse expiration string to seconds
   *
   * @param expiration - Expiration string (e.g., "15m", "7d")
   * @returns Seconds
   */
  private parseExpiration(expiration: string): number {
    const seconds = parseTokenLifetimeSeconds(expiration);
    if (seconds === null) {
      this.logger.warn(`Invalid expiration format: ${expiration}, defaulting to 15m`);
      return UNPARSEABLE_LIFETIME_SECONDS;
    }
    return seconds;
  }
}
