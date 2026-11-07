import { ForbiddenException, Injectable, UnauthorizedException, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, TokenPayload } from 'google-auth-library';

import { UserRole, UserStatus } from '@foodwaste/shared';
import { UserRegisteredEvent } from 'src/common/events';
import { EventBusService } from 'src/common/services/event-bus/event-bus.service';
import { EmailService } from 'src/email/email.service';
import { isPublicRegistrationRole } from 'src/users/constants/public-registration-roles.constant';
import { UserDocument } from 'src/users/schemas/user.schema';
import { UsersService } from 'src/users/user.service';

import { AuthTokens, UserResponse } from '../auth.service';

import { isKillSwitchOn, KillSwitch } from '../../app-config/feature-flags';
import { assertSignupOpen } from '../../app-config/signup-policy';

import {
  JWT_EXPIRES_IN_DEFAULT,
  parseTokenLifetimeSeconds,
  UNPARSEABLE_LIFETIME_SECONDS,
} from '../../config/token-lifetimes';
import { deviceInfoFrom } from '../utils/device-info';

import { TokenService } from './token.service';

import { appError } from '../../common/errors';
export interface GoogleSignInResult {
  user: UserResponse;
  tokens: AuthTokens;
}

@Injectable()
export class GoogleAuthService {
  private readonly logger = new Logger(GoogleAuthService.name);
  private readonly oauth2Client: OAuth2Client;

  constructor(
    private readonly configService: ConfigService,
    private readonly usersService: UsersService,
    private readonly tokenService: TokenService,
    private readonly emailService: EmailService,
    private readonly eventBus: EventBusService,
  ) {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID');
    if (!clientId) {
      this.logger.error('GOOGLE_CLIENT_ID is not set — Google Sign-In will reject all tokens');
    }
    this.oauth2Client = new OAuth2Client(clientId);
  }

  async signIn(
    idToken: string,
    requestInfo: { ipAddress: string; userAgent: string },
    referralCode?: string,
  ): Promise<GoogleSignInResult> {
    // 0. FEATURE_GOOGLE_SIGN_IN off: refused before the token is even verified.
    if (!isKillSwitchOn(this.configService, KillSwitch.GOOGLE_SIGN_IN)) {
      throw new ForbiddenException(appError('GOOGLE_SIGN_IN_UNAVAILABLE'));
    }

    // 1. Verify token with Google
    let googlePayload: TokenPayload | undefined;

    try {
      const ticket = await this.oauth2Client.verifyIdToken({
        idToken,
        audience: this.configService.get<string>('GOOGLE_CLIENT_ID') ?? '',
      });
      googlePayload = ticket.getPayload();
    } catch (err) {
      this.logger.warn('Google token verification failed', { error: (err as Error).message });
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }

    if (!googlePayload) {
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }

    // 2. Explicit email_verified check
    if (!googlePayload.email_verified) {
      throw new UnauthorizedException(appError('GOOGLE_EMAIL_UNVERIFIED'));
    }

    const googleId = googlePayload.sub;
    if (!googlePayload.email) {
      throw new UnauthorizedException(appError('GOOGLE_EMAIL_MISSING'));
    }
    const email = googlePayload.email;
    const firstName = googlePayload.given_name ?? '';
    const lastName = googlePayload.family_name ?? '';
    const picture = googlePayload.picture;

    // 3. Resolve user via 4-case decision tree
    let user: UserDocument | null = await this.usersService.findByGoogleId(googleId);

    if (!user) {
      const existing = await this.usersService.findByEmail(email);

      if (existing) {
        if (existing.isEmailVerified) {
          // Case 2: existing verified account — link + notify
          user = await this.usersService.linkGoogleId(existing._id.toString(), googleId);
          void this.emailService
            .sendGoogleLinkedEmail(email, existing.firstName, existing.preferences?.language)
            .catch((err: Error) =>
              this.logger.warn('Failed to send Google-linked email', { error: err.message }),
            );
        } else if (!isPublicRegistrationRole(existing.role)) {
          // Case 3 refused: recovery would activate a privileged role that
          // public sign-up stored before its allowlist. Left untouched for
          // review, and answered as the inactive account it is.
          this.logger.warn('Refused Google recovery of a pending privileged account', {
            userId: existing._id.toString(),
            role: existing.role,
          });
          throw new UnauthorizedException(
            appError('ACCOUNT_INACTIVE', undefined, { type: 'ACCOUNT_INACTIVE' }),
          );
        } else {
          // Case 3: squatted unverified account — recover. That account was
          // never active, so recovering it is a sign-up.
          assertSignupOpen(this.configService, 'google');
          user = await this.usersService.linkGoogleToSquattedAccount(
            existing._id.toString(),
            googleId,
          );
        }
      } else {
        // Case 4: no account — create new
        assertSignupOpen(this.configService, 'google');
        user = await this.usersService.createGoogleUser({
          googleId,
          email,
          firstName,
          lastName,
          ...(picture ? { picture } : {}),
          ...(referralCode ? { referredByCode: referralCode } : {}),
        });

        const userId = user._id.toString();

        // Emit event — loyalty account creation and referral handled by loyalty listener
        try {
          await this.eventBus.emit(
            'user.registered',
            new UserRegisteredEvent(
              userId,
              user.email,
              user.role as string,
              new Date(),
              undefined,
              undefined,
              referralCode,
            ),
          );
        } catch (eventError) {
          this.logger.error(
            `Failed to emit user registered event for Google user: ${(eventError as Error).message}`,
          );
        }
      }
    }
    // Case 1: found by googleId — fall through

    // 3b. Account status and lockout checks (same as email/password login)
    if (user.status !== UserStatus.ACTIVE) {
      if (user.status === UserStatus.SUSPENDED) {
        throw new UnauthorizedException(
          appError('ACCOUNT_SUSPENDED', undefined, { type: 'ACCOUNT_SUSPENDED' }),
        );
      }
      throw new UnauthorizedException(
        appError('ACCOUNT_INACTIVE', undefined, { type: 'ACCOUNT_INACTIVE' }),
      );
    }

    if (user.accountLockedUntil && user.accountLockedUntil > new Date()) {
      throw new UnauthorizedException(
        appError('ACCOUNT_LOCKED', undefined, {
          type: 'ACCOUNT_LOCKED',
          blockedUntil: user.accountLockedUntil,
        }),
      );
    }

    // 4. Generate JWT tokens using existing TokenService pipeline, and record
    // login history, lastLoginAt and the audit entry alongside, as the password
    // sign-in does. Google sign-ins had only the entry the Redis device record
    // wrote, and never updated lastLoginAt.
    const [tokenPair] = await Promise.all([
      this.tokenService.generateTokenPair(
        user._id.toString(),
        user.email,
        user.role as UserRole,
        deviceInfoFrom(requestInfo),
        undefined,
        undefined,
        user.tokenRevocationVersion ?? 0,
        false,
      ),
      this.usersService.updateLastLogin(
        user._id.toString(),
        requestInfo.ipAddress,
        requestInfo.userAgent,
      ),
    ]);

    return {
      user: this.toUserResponse(user),
      tokens: {
        accessToken: tokenPair.accessToken,
        refreshToken: tokenPair.refreshToken,
        // JWT_EXPIRES_IN, read the way TokenService signs it.
        expiresIn:
          parseTokenLifetimeSeconds(
            this.configService.get<string>('JWT_EXPIRES_IN') ?? JWT_EXPIRES_IN_DEFAULT,
          ) ?? UNPARSEABLE_LIFETIME_SECONDS,
        tokenType: 'Bearer',
      },
    };
  }

  private toUserResponse(user: UserDocument): UserResponse {
    return {
      userId: user._id.toString(),
      firstName: user.firstName,
      lastName: user.lastName,
      email: user.email,
      role: user.role as UserRole,
      status: user.status as UserStatus,
      isEmailVerified: user.isEmailVerified,
      isPhoneVerified: user.isPhoneVerified,
      profileImage: user.profileImage ?? null,
      phoneNumber: user.phoneNumber,
      createdAt: (user.createdAt as Date | undefined) ?? new Date(),
      updatedAt: (user.updatedAt as Date | undefined) ?? new Date(),
      lastLoginAt: user.lastLoginAt,
    };
  }
}
