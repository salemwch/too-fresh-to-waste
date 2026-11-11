import { mfaChangeSignsOut, type MfaChange } from '@foodwaste/email-templates';
import { UserRole, UserStatus, type BusinessInfo } from '@foodwaste/shared';
import {
  Injectable,
  UnauthorizedException,
  ForbiddenException,
  ConflictException,
  BadRequestException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService, JwtSignOptions } from '@nestjs/jwt';
import * as argon2 from 'argon2';

import { ForgotPasswordDto } from 'src/auth/DTO/forget-password.dto';
import { LoginDto } from 'src/auth/DTO/login.dto';
import { RegisterDto } from 'src/auth/DTO/register.dto';
import { ResetPasswordDto } from 'src/auth/DTO/reset-password.dto';
import { VerifyEmailDto } from 'src/auth/DTO/verify-email.dto';
import { EventBusService } from 'src/common/services/event-bus/event-bus.service';
import { PhoneNumberService } from 'src/common/services/phone-number.service';
import { CryptoUtil } from 'src/common/utils/crypto.util';
import { EmailService } from 'src/email/email.service';

import {
  isPublicRegistrationRole,
  resolvePublicRegistrationRole,
} from 'src/users/constants/public-registration-roles.constant';
import type { CreateUserData } from 'src/users/interfaces/users-service.interface';
import type { UserDocument } from 'src/users/schemas/user.schema';
import { UsersService } from 'src/users/user.service';
import { socialSignInProvider } from '../users/utils/sign-in-provider';

import { UserRegisteredEvent } from '../common/events';
import { parseTokenLifetimeSeconds, UNPARSEABLE_LIFETIME_SECONDS } from '../config/token-lifetimes';

import type { AppLocale } from '../common/i18n/request-locale';
import { accessTokenSignOptions } from './utils/access-token-keys';
import { mapToSafeUserResponse, SafeUserResponse } from './DTO/safe-user-response.dto';
import type { OtherSessionsOutcome } from './DTO/mfa-settings.dto';
import { AuthSecurityService } from './services/auth-security.service';
import { CaptchaService } from './services/captcha.service';
import { MerchantAccountService } from './services/merchant-account.service';
import { MfaChallengeService } from './services/mfa-challenge.service';
import { PasswordPolicyService } from './services/password-policy.service';
import { ReauthenticationService } from './services/reauthentication.service';
import {
  TokenService,
  MFA_CHANGED_REVOKE_REASON,
  SESSION_TERMINATED_REASON,
  type LiveSession,
} from './services/token.service';

import { assertSignupOpen } from '../app-config/signup-policy';
import { appError } from '../common/errors';
import { maskEmail } from '../common/utils/mask-email';
import { deviceInfoFrom } from './utils/device-info';
import { signupPhoneE164 } from './utils/signup-phone';
import { loginFailureReason, type LoginFailureReason } from './utils/login-failure';
import {
  getDummyPasswordHash,
  USER_PASSWORD_HASH_OPTIONS,
  verifyUserPassword,
} from './utils/password-hash';
export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
  expiresIn: number; // Seconds until access token expires
  tokenType: 'Bearer';
  rememberMe?: boolean;
}

export interface UserResponse {
  userId: string;
  firstName: string;
  lastName: string;
  email: string;
  role: UserRole;
  status: UserStatus;
  isEmailVerified: boolean;
  isPhoneVerified: boolean;
  profileImage?: string | null | undefined; // ✅ FIX: Matches database field name
  phoneNumber?: string | undefined; // ✅ FIX: Added phoneNumber
  createdAt: Date;
  updatedAt: Date;
  lastLoginAt?: Date | undefined;
}

export interface RegisterResponse {
  success: boolean;
  message: string;
  user: SafeUserResponse;
}

export interface LoginResponse {
  success: boolean;
  message: string;
  user?: UserResponse;
  tokens?: AuthTokens;
  /** The refresh-token family this sign-in opened (see AuthController.describeNewSession). */
  sessionId?: string;
  deviceInfo?: {
    deviceName?: string;
    platform?: string;
    browser?: string;
  };
  captchaRequired?: boolean; // PRODUCTION-READY IMPROVEMENT
  remainingAttempts?: number; // PRODUCTION-READY IMPROVEMENT
  requiresMFA?: boolean;
  mfaToken?: string;
}

interface RefreshTokenPayload {
  sub?: string;
  jti?: string;
  familyId?: string;
}

/**
 * What a sign-out ends, as the controller established it from a verified
 * token. `session`: one refresh-token family, the signed-out device's.
 * `all-devices`: every refresh token of the account, for an access token
 * issued before access tokens named their session, where the device cannot be
 * told apart.
 */
export type LogoutTarget =
  | { kind: 'session'; userId: string; sessionId: string }
  /** A token from before `sid`: `ver` is the revocation version it was issued at. */
  | { kind: 'all-devices'; userId: string; ver: number };

/**
 * Account states allowed to receive authentication mail (password reset,
 * verification).
 *
 * PENDING is included deliberately: a user who registered but has not verified
 * yet is precisely who needs a verification — or reset — link. Every other
 * state (suspended, blocked, deleted, anonymized) describes a disabled account,
 * and a working link would hand back a way in.
 *
 * @see .claude/rules/auth-scenarios.md — "Never send auth emails to inactive accounts"
 */
const MAILABLE_STATUSES: ReadonlySet<UserStatus> = new Set([UserStatus.ACTIVE, UserStatus.PENDING]);

/**
 * What the proven owner of an account that is not ACTIVE is told, with a 401:
 * after the right password (login) or a valid link (email verification).
 */
function inactiveAccountError(status: UserStatus): UnauthorizedException {
  return new UnauthorizedException(
    status === UserStatus.SUSPENDED
      ? appError('ACCOUNT_SUSPENDED', undefined, { type: 'ACCOUNT_SUSPENDED' })
      : appError('ACCOUNT_INACTIVE', undefined, { type: 'ACCOUNT_INACTIVE' }),
  );
}

/** The 401 for an account under an administrative lock, with when it ends. */
function lockedAccountError(blockedUntil: Date): UnauthorizedException {
  return new UnauthorizedException(
    appError('ACCOUNT_LOCKED', undefined, { type: 'ACCOUNT_LOCKED', blockedUntil }),
  );
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    private readonly emailService: EmailService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly phoneNumberService: PhoneNumberService,
    private readonly tokenService: TokenService,
    private readonly authSecurityService: AuthSecurityService,
    private readonly captchaService: CaptchaService,
    private readonly eventBus: EventBusService,
    private readonly merchantAccounts: MerchantAccountService,
    private readonly mfaChallenges: MfaChallengeService,
    private readonly reauthentication: ReauthenticationService,
  ) {
    void this.captchaService;
    void this._generateTokens;
    // Build the dummy hash now, so even the first unknown-email login in a
    // worker costs the same as a real one (no one-off slow request).
    getDummyPasswordHash().catch((error: unknown) =>
      this.logger.error('Could not prepare the dummy password hash', {
        error: error instanceof Error ? error.message : String(error),
      }),
    );
  }

  async register(registerDto: RegisterDto, language?: AppLocale): Promise<RegisterResponse> {
    // Before the email lookup, so a closed sign-up never says whether an email is taken.
    assertSignupOpen(this.configService, 'email');

    // Check if email already exists
    const existingUser = await this.usersService.findByEmail(registerDto.email);
    if (existingUser) {
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }

    // Stored in E.164; a national number is read as Tunisian.
    const normalizedPhone = registerDto.phoneNumber
      ? signupPhoneE164(this.phoneNumberService, registerDto.phoneNumber)
      : undefined;

    // Validate password against security policy
    this.passwordPolicyService.validatePasswordStrength(registerDto.password, {
      email: registerDto.email,
      firstName: registerDto.firstName,
      lastName: registerDto.lastName,
    });

    const emailVerificationToken = CryptoUtil.generateRandomToken(32);
    const emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000); // 24 hours

    // Allowlist, not a blocklist: refusing only ADMIN let a caller register as
    // moderator, driver or location manager.
    const role = resolvePublicRegistrationRole(registerDto.role);

    // Create user with normalized phone number + persist referral code on the document
    const { businessInfo, ...account } = registerDto;
    const userData: CreateUserData = {
      ...account,
      ...(normalizedPhone !== undefined ? { phoneNumber: normalizedPhone } : {}),
      ...(registerDto.referralCode ? { referredByCode: registerDto.referralCode } : {}),
      role,
      emailVerificationToken,
      emailVerificationExpires,
      ...(language !== undefined ? { language } : {}),
    };
    const user =
      role === UserRole.MERCHANT
        ? await this.registerMerchant(userData, businessInfo, normalizedPhone)
        : await this.usersService.create(userData);

    try {
      await this.emailService.sendVerificationEmail(user, emailVerificationToken);
    } catch (error) {
      this.logger.warn('Failed to send verification email during registration', {
        userId: user._id.toString(),
        error: error instanceof Error ? error.message : 'Unknown error',
      });
    }

    const userId = user._id.toString();

    // Emit event — loyalty account creation and referral processing handled by loyalty listener
    try {
      await this.eventBus.emit(
        'user.registered',
        new UserRegisteredEvent(
          userId,
          user.email,
          role,
          new Date(),
          normalizedPhone,
          registerDto.referralCode,
        ),
      );
    } catch (eventError) {
      this.logger.error(
        `Failed to emit user registered event: ${(eventError as Error).message}`,
        (eventError as Error).stack,
      );
    }

    // SECURITY: Use safe mapper to exclude sensitive fields (passwordHistory, loginHistory, etc.)
    const safeUser = mapToSafeUserResponse(user.toObject());

    return {
      success: true,
      message:
        'Registration successful. Please check your email to verify your account before logging in.',
      user: safeUser,
    };
  }

  /**
   * A merchant and its PENDING establishment, in one transaction. The
   * business and a phone are required (RegisterDto already refuses a request
   * without them); a place an approved establishment holds, or a hand-placed
   * pin outside Tunisia, is refused before anything is written.
   */
  private async registerMerchant(
    userData: CreateUserData,
    businessInfo: BusinessInfo | undefined,
    phoneNumber: string | undefined,
  ): Promise<UserDocument> {
    if (businessInfo === undefined || phoneNumber === undefined) {
      throw new BadRequestException(appError('VALIDATION_FAILED'));
    }
    await this.merchantAccounts.assertBusinessLocation(businessInfo);
    const { user } = await this.merchantAccounts.commit(
      async session => {
        const user = await this.usersService.create(userData, undefined, session);
        return user;
      },
      { businessInfo, contact: { email: userData.email, phoneNumber } },
    );
    return user;
  }

  async verifyEmail(
    verifyEmailDto: VerifyEmailDto,
    requestInfo?: { ipAddress?: string; userAgent?: string; location?: string },
  ): Promise<LoginResponse> {
    const result = await this.verifyEmailByToken(
      verifyEmailDto.token,
      requestInfo,
      verifyEmailDto.email,
    );
    return result;
  }

  async verifyEmailByToken(
    token: string,
    requestInfo?: { ipAddress?: string; userAgent?: string; location?: string },
    expectedEmail?: string,
  ): Promise<LoginResponse> {
    const user = await this.usersService.findByEmailVerificationToken(token, expectedEmail);

    if (!user) {
      throw new BadRequestException(appError('VERIFICATION_TOKEN_INVALID'));
    }

    // A pending privileged account predates the sign-up allowlist; verifying it
    // would activate the role it requested. Same answer as an unknown token, and
    // nothing is written or issued.
    if (!isPublicRegistrationRole(user.role)) {
      this.logger.warn('Refused email verification for a pending privileged account', {
        userId: user._id.toString(),
        role: user.role,
      });
      throw new BadRequestException(appError('VERIFICATION_TOKEN_INVALID'));
    }

    // Conditional on the link still being unused: a request that lost the race
    // to a simultaneous one, or holds a link replaced since it was read, gets
    // the used-link answer and no session.
    const status = await this.usersService.verifyEmail(user._id.toString(), token);
    if (status === null) {
      throw new BadRequestException(appError('VERIFICATION_TOKEN_INVALID'));
    }
    this.logger.log('Email verification successful', { userId: user._id });

    // Verified, but a suspended or blocked account keeps its status and is
    // answered as login answers it: no tokens.
    if (status !== UserStatus.ACTIVE) {
      this.logger.warn('Email verified on an inactive account; no session issued', {
        userId: user._id.toString(),
        status,
      });
      throw inactiveAccountError(status);
    }

    // AUTO-LOGIN: Generate tokens so user goes directly to home
    // This is the same pattern used in login() for seamless UX
    const deviceInfo = deviceInfoFrom(requestInfo);

    const tokenPair = await this.tokenService.generateTokenPair(
      user._id.toString(),
      user.email,
      user.role,
      deviceInfo,
      undefined,
      undefined,
      user.tokenRevocationVersion || 0,
      false,
      false,
      user.organizationId?.toString(),
      user.assignedEstablishmentId?.toString(),
    );

    // Update last login timestamp
    await this.usersService.updateLastLogin(
      user._id.toString(),
      requestInfo?.ipAddress ?? 'unknown',
      requestInfo?.userAgent ?? 'unknown',
      requestInfo?.location,
    );

    this.logger.log('Email verification with auto-login successful', { userId: user._id });

    // ✅ SECURITY: Use DTO - only send what frontend needs
    return {
      success: true,
      message: 'Email verified successfully',
      user: {
        userId: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        // The status the verification wrote, not the PENDING read before it.
        status,
        isEmailVerified: true,
        isPhoneVerified: user.isPhoneVerified,
        profileImage: user.profileImage,
        phoneNumber: user.phoneNumber,
        createdAt: user.createdAt ?? new Date(),
        updatedAt: user.updatedAt ?? new Date(),
      },
      tokens: {
        accessToken: tokenPair.accessToken,
        refreshToken: tokenPair.refreshToken,
        expiresIn: this.accessTokenLifetimeSeconds(),
        tokenType: 'Bearer' as const,
      },
    };
  }

  async login(
    loginDto: LoginDto,
    requestInfo?: { ipAddress?: string; userAgent?: string; location?: string },
  ): Promise<LoginResponse> {
    const ipAddress = requestInfo?.ipAddress ?? 'unknown';
    const userAgent = requestInfo?.userAgent ?? 'unknown';

    // 1. Explicit IP block list (set by previous suspicious-activity detection)
    const ipBlocked = await this.authSecurityService.isIpBlocked(ipAddress);
    if (ipBlocked) {
      this.logger.warn('Login attempt from blocked IP', {
        ip: ipAddress,
        email: maskEmail(loginDto.email),
      });
      throw new ForbiddenException(appError('ACCESS_BLOCKED_SUSPICIOUS'));
    }

    // 2. Bot / suspicious user-agent detection
    const isSuspicious = await this.authSecurityService.detectSuspiciousActivity(
      ipAddress,
      userAgent,
    );
    if (isSuspicious) {
      await this.authSecurityService.blockIp(ipAddress, 300000); // 5 min
      throw new ForbiddenException(appError('ACCESS_BLOCKED_SUSPICIOUS'));
    }

    // 3. Redis-based attempt-count gate
    const securityCheck = await this.authSecurityService.checkLoginAttempts(
      ipAddress,
      loginDto.email,
    );

    // Too many recent failures for this IP or this email. The counters are
    // keyed on the email string, not on an account, so this answer is the same
    // for a registered email and an unknown one.
    if (!securityCheck.allowed) {
      this.logger.warn('Login blocked by attempt limit', {
        email: maskEmail(loginDto.email),
        ip: ipAddress,
        blockedUntil: securityCheck.blockedUntil,
      });
      throw this.loginBlocked(securityCheck.blockedUntil);
    }

    // PRODUCTION-READY IMPROVEMENT: Validate CAPTCHA if required
    // DISABLED: CAPTCHA validation temporarily disabled for development
    /*
        if (securityCheck.captchaRequired) {
            if (!loginDto.captchaToken) {
                this.logger.warn('CAPTCHA required but not provided', {
                    email: loginDto.email,
                    ip: ipAddress,
                    remainingAttempts: securityCheck.remainingAttempts
                });

                throw new UnauthorizedException({
                    message: 'CAPTCHA verification required. Please complete the CAPTCHA challenge.',
                    captchaRequired: true,
                    // No attempts count to the client (enumeration + brute-force aid).
                    type: 'CAPTCHA_REQUIRED',
                });
            }

            // Verify CAPTCHA token
            const captchaResult = await this.captchaService.verifyCaptcha(
                loginDto.captchaToken,
                'login', // expected action
                ipAddress
            );

            if (!captchaResult.isValid) {
                this.logger.warn('CAPTCHA verification failed', {
                    email: loginDto.email,
                    ip: ipAddress,
                    error: captchaResult.error,
                    score: captchaResult.score
                });

                // Record failed CAPTCHA attempt
                await this.authSecurityService.recordFailedLoginAttempt(ipAddress, loginDto.email);

                throw new UnauthorizedException({
                    message: captchaResult.error || 'CAPTCHA verification failed',
                    captchaRequired: true,
                    type: 'CAPTCHA_FAILED',
                });
            }

            this.logger.log('CAPTCHA verification passed', {
                email: loginDto.email,
                ip: ipAddress,
                score: captchaResult.score
            });
        }
        */

    const user = await this.usersService.findByEmail(loginDto.email);

    /*
     * Account enumeration: an unauthenticated caller must not be able to tell
     * an unknown email from a wrong password, an unverified, suspended or
     * social-only account. So the password is checked FIRST, and every failure
     * before it is proven gets one identical response.
     *
     * The same argon2 work is done in every case - against the account's hash,
     * or a dummy hash when there is no account or no password - so response
     * time does not give it away either.
     */
    const passwordMatches = await verifyUserPassword(user?.password, loginDto.password);
    const failure = loginFailureReason(user, passwordMatches);
    if (failure !== null || !user) {
      throw await this.rejectLogin(failure ?? 'USER_NOT_FOUND', {
        email: loginDto.email,
        ipAddress,
        userAgent,
        ...(user ? { userId: user._id.toString() } : {}),
      });
    }

    /*
     * The password is proven, so the caller owns this account: its state can
     * be disclosed without revealing anything they do not already know. This
     * is what lets an unverified user be told to verify, and a suspended one
     * to contact support.
     */
    if (user.accountLockedUntil && user.accountLockedUntil > new Date()) {
      this.logger.warn('Login on an administratively locked account', {
        userId: user._id,
        lockedUntil: user.accountLockedUntil,
      });
      throw lockedAccountError(user.accountLockedUntil);
    }

    if (!user.isEmailVerified) {
      this.logger.warn('Login with correct password on an unverified email', {
        userId: user._id,
      });
      throw new UnauthorizedException(appError('EMAIL_NOT_VERIFIED'));
    }

    if (user.status !== UserStatus.ACTIVE) {
      this.logger.warn('Login with correct password on an inactive account', {
        userId: user._id,
        status: user.status,
      });
      throw inactiveAccountError(user.status);
    }

    this.logger.log('User login successful', { userId: user._id });

    // Two-step verification on: a challenge instead of tokens. The session is
    // issued only by POST /auth/mfa/verify (MfaChallengeService, the one gate).
    // The challenge keeps the rememberMe chosen here, for the session the code opens.
    const mfaToken = await this.mfaChallenges.challengeFor(user, {
      rememberMe: loginDto.rememberMe === true,
    });
    if (mfaToken !== null) {
      await Promise.all([
        this.authSecurityService.clearLoginAttempts(ipAddress, loginDto.email),
        this.usersService.resetFailedLoginAttempts(user._id.toString()),
      ]);

      return {
        success: true,
        message: 'MFA verification required',
        requiresMFA: true,
        mfaToken,
        user: {
          userId: user._id.toString(),
          email: user.email,
          firstName: user.firstName,
          lastName: user.lastName,
          role: user.role,
          status: user.status,
          isEmailVerified: user.isEmailVerified,
          isPhoneVerified: user.isPhoneVerified,
          profileImage: user.profileImage,
          phoneNumber: user.phoneNumber,
          createdAt: user.createdAt ?? new Date(),
          updatedAt: user.updatedAt ?? new Date(),
        },
      };
    }

    // Generate tokens (on critical path — needed for response)
    const deviceInfo = deviceInfoFrom(requestInfo);

    // Run token generation in parallel with cleanup + audit writes.
    // Token generation is the only result needed for the response;
    // clearing attempts and updating lastLogin are independent side effects.
    const [tokenPair] = await Promise.all([
      this.tokenService.generateTokenPair(
        user._id.toString(),
        user.email,
        user.role,
        deviceInfo,
        undefined, // No parent JTI (new login)
        undefined, // No existing family (new login)
        user.tokenRevocationVersion || 0,
        loginDto.rememberMe ?? false,
        user.requiresPasswordChange ?? false,
        user.organizationId?.toString(),
        user.assignedEstablishmentId?.toString(),
      ),
      // Side effects — independent, no return value needed
      this.authSecurityService.clearLoginAttempts(ipAddress, loginDto.email),
      this.usersService.resetFailedLoginAttempts(user._id.toString()),
      this.usersService.updateLastLogin(
        user._id.toString(),
        requestInfo?.ipAddress ?? 'unknown',
        requestInfo?.userAgent ?? 'unknown',
        requestInfo?.location,
      ),
    ]);

    // ✅ SECURITY: Use DTO - only send what frontend needs (NO history/audit logs)
    // History endpoints should be separate: GET /users/me/login-history, GET /users/me/audit-log
    return {
      success: true,
      message: 'Login successful',
      user: {
        userId: user._id.toString(),
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        status: user.status,
        isEmailVerified: user.isEmailVerified,
        isPhoneVerified: user.isPhoneVerified,
        profileImage: user.profileImage,
        phoneNumber: user.phoneNumber,
        createdAt: user.createdAt ?? new Date(),
        updatedAt: user.updatedAt ?? new Date(),
      },
      tokens: {
        accessToken: tokenPair.accessToken,
        refreshToken: tokenPair.refreshToken,
        expiresIn: this.accessTokenLifetimeSeconds(),
        tokenType: 'Bearer' as const,
      },
    };
  }

  async completeMfaLogin(
    userId: string,
    requestInfo: { ipAddress: string; userAgent: string },
    rememberMe = false,
  ): Promise<LoginResponse> {
    const user = await this.usersService.findOne(userId);
    if (!user) {
      throw new UnauthorizedException(appError('USER_NOT_FOUND'));
    }
    // The account may have changed in the minutes since the challenge: it is
    // answered as the password sign-in answers it now.
    if (user.accountLockedUntil && user.accountLockedUntil > new Date()) {
      throw lockedAccountError(user.accountLockedUntil);
    }
    if (user.status !== UserStatus.ACTIVE) {
      this.logger.warn('Two-step verification passed on an inactive account', {
        userId,
        status: user.status,
      });
      throw inactiveAccountError(user.status);
    }

    const deviceInfo = deviceInfoFrom(requestInfo);

    const [tokenPair] = await Promise.all([
      this.tokenService.generateTokenPair(
        userId,
        user.email,
        user.role,
        deviceInfo,
        undefined,
        undefined,
        user.tokenRevocationVersion || 0,
        rememberMe,
        user.requiresPasswordChange ?? false,
        user.organizationId?.toString(),
        user.assignedEstablishmentId?.toString(),
      ),
      this.usersService.updateLastLogin(userId, requestInfo.ipAddress, requestInfo.userAgent),
    ]);

    return {
      success: true,
      message: 'MFA verification successful',
      user: {
        userId,
        email: user.email,
        firstName: user.firstName,
        lastName: user.lastName,
        role: user.role,
        status: user.status,
        isEmailVerified: user.isEmailVerified,
        isPhoneVerified: user.isPhoneVerified,
        profileImage: user.profileImage,
        phoneNumber: user.phoneNumber,
        createdAt: user.createdAt ?? new Date(),
        updatedAt: user.updatedAt ?? new Date(),
      },
      tokens: {
        accessToken: tokenPair.accessToken,
        refreshToken: tokenPair.refreshToken,
        expiresIn: this.accessTokenLifetimeSeconds(),
        tokenType: 'Bearer' as const,
      },
    };
  }

  /**
   * The access-token lifetime in seconds, as TokenService signs it (the same
   * parser). Every response's expiresIn and the access cookie read this, so
   * none restates 900.
   */
  accessTokenLifetimeSeconds(): number {
    const expiration = this.configService.get<string>('JWT_EXPIRES_IN') ?? '15m';
    return parseTokenLifetimeSeconds(expiration) ?? UNPARSEABLE_LIFETIME_SECONDS;
  }

  /**
   * Records a failed credential check and returns the exception to throw.
   *
   * The public answer is INVALID_CREDENTIALS - identical for every reason, with
   * no attempts count and no account metadata - or, once the attempt limit is
   * reached, the same blocked answer the gate gives. Only the log knows why.
   */
  private async rejectLogin(
    reason: LoginFailureReason,
    context: { email: string; ipAddress: string; userAgent: string; userId?: string },
  ): Promise<HttpException> {
    const attempt = await this.authSecurityService.recordFailedLoginAttempt(
      context.ipAddress,
      context.email,
    );

    const { userId } = context;
    if (userId) {
      // Audit trail only; not awaited so an existing account does no extra
      // round trip an unknown email would not (a timing difference).
      // Promise.resolve().then(): a synchronous throw is caught too.
      void Promise.resolve()
        .then(async () => {
          await this.usersService.incrementFailedLoginAttempts(
            userId,
            context.ipAddress,
            context.userAgent,
          );
        })
        .catch((error: unknown) =>
          this.logger.error('Could not record failed login for audit', {
            userId,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
    }

    // Never the password, a token or a hash.
    this.logger.warn('Login failed', {
      reason,
      ...(context.userId ? { userId: context.userId } : { email: maskEmail(context.email) }),
      ip: context.ipAddress,
      attempts: attempt.currentAttempts,
      locked: attempt.isLocked,
    });

    if (attempt.isLocked) {
      return this.loginBlocked(attempt.blockedUntil);
    }
    return new UnauthorizedException(appError('INVALID_CREDENTIALS'));
  }

  /**
   * Too many attempts for this IP or email. `blockedUntil` is the same for a
   * registered and an unknown email, so it is safe to return - and it lets the
   * app show a countdown instead of a dead end.
   */
  private loginBlocked(blockedUntil: Date | undefined): HttpException {
    return new HttpException(
      appError('LOGIN_TEMPORARILY_BLOCKED', undefined, blockedUntil ? { blockedUntil } : undefined),
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  /**
   * Runs an account email - and the token write it depends on - without making
   * the caller wait for either.
   *
   * Forgot-password and resend-verification answer the same message whether
   * or not the email has an account. Awaiting the SMTP send, or the token
   * write before it (a majority-acknowledged, journaled write), only for real
   * accounts made the response slower exactly when the account exists - the
   * same oracle, measured in milliseconds instead of words. The write stays
   * before the send inside `sending`, so no link goes out for a token that was
   * not stored.
   */
  private sendAuthEmailInBackground(
    kind: string,
    userId: string,
    sending: Promise<unknown>,
    correlationId?: string,
  ): void {
    const context = correlationId === undefined ? { userId } : { userId, correlationId };
    void sending
      .then(sent => {
        if (sent === false) {
          this.logger.error(`Failed to send ${kind} email`, context);
        }
      })
      .catch((error: unknown) => {
        this.logger.error(`Failed to send ${kind} email`, {
          ...context,
          error: error instanceof Error ? error.message : String(error),
        });
      });
  }

  /**
   * What follows a saved two-step change (turned on, off, or new backup
   * codes), called by the controller once the change went through. Returns
   * what happened to the account's other sessions, which the answer carries.
   *
   * Turning two-step on or off ends every other session of the account
   * (OWASP session management: renew sessions on a privilege change); the
   * caller's own session (`currentSessionId`) stays. New backup codes end
   * nothing ('unchanged').
   *
   * Then the owner is emailed, in the background: a mail failure is logged
   * and never changes the answer. Only an account in MAILABLE_STATUSES is
   * mailed, read when the email is sent. The email says sessions were signed
   * out only when one the devices list showed was (or every one was).
   *
   * Never throws: the change is already saved, so a failure here must not
   * read as the change failing.
   */
  async afterMfaChange(
    userId: string,
    change: MfaChange,
    currentSessionId: string | undefined,
    correlationId?: string,
  ): Promise<OtherSessionsOutcome> {
    const at = new Date();
    const otherSessions = mfaChangeSignsOut(change)
      ? await this.endOtherSessions(userId, currentSessionId, correlationId)
      : 'unchanged';
    this.sendAuthEmailInBackground(
      `two-step ${change}`,
      userId,
      (async () => {
        const user = await this.usersService.findOne(userId);
        if (!MAILABLE_STATUSES.has(user.status)) {
          this.logger.warn('No two-step change email for an inactive account', {
            userId,
            status: user.status,
            ...(correlationId === undefined ? {} : { correlationId }),
          });
          return undefined;
        }
        const sent = await this.emailService.sendMfaChangedEmail(
          user,
          change,
          at,
          otherSessions !== 'unchanged',
        );
        return sent;
      })(),
      correlationId,
    );
    return otherSessions;
  }

  /**
   * Ends every session of the account but `currentSessionId`: 'ended' when
   * at least one the devices list showed was, 'unchanged' otherwise (hidden
   * ones end all the same: endOtherListedSessions). An access token from
   * before sessions were named (no `sid`) cannot say which session is the
   * caller's, so every session ends, the caller's too ('all-ended'), as a
   * sign-out from every device does: failing closed is the safe side of a
   * privilege change. The same fallback runs when the other sessions cannot
   * be listed. When even that fails, nothing ended: 'unchanged', logged as an
   * error (the change itself stands).
   */
  private async endOtherSessions(
    userId: string,
    currentSessionId: string | undefined,
    correlationId: string | undefined,
  ): Promise<OtherSessionsOutcome> {
    const context = correlationId === undefined ? { userId } : { userId, correlationId };
    if (currentSessionId !== undefined) {
      try {
        // A failed write still marks the open sessions ended (refused at
        // once): for a two-step change that counts as ended (decision S1).
        const { shown, ended } = await this.endOtherListedSessions(
          userId,
          currentSessionId,
          MFA_CHANGED_REVOKE_REASON,
        );
        this.logger.log('Two-step change ended the other sessions', {
          ...context,
          sessions: ended,
          shown,
        });
        return shown > 0 ? 'ended' : 'unchanged';
      } catch (error) {
        this.logger.error('Could not list the other sessions: ending every session', {
          ...context,
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }
    try {
      await this.logoutAllDevices(userId);
      this.logger.warn('Two-step change: every session ended, the current one too', context);
      return 'all-ended';
    } catch (error) {
      this.logger.error('Could not end the sessions after a two-step change', {
        ...context,
        error: error instanceof Error ? error.message : String(error),
      });
      return 'unchanged';
    }
  }

  async forgotPassword(forgotPasswordDto: ForgotPasswordDto) {
    const { email } = forgotPasswordDto;
    const user = await this.usersService.findByEmail(email);

    if (!user) {
      this.logger.warn('Password reset requested for non-existent email', {
        email: maskEmail(email),
      });
      return {
        message: 'If an account with this email exists, you will receive a password reset link.',
      };
    }

    // Suspended / soft-deleted accounts get the same neutral response as an
    // unknown email, and no mail at all. Sending a working reset link to a
    // disabled account would hand back a way in.
    if (!MAILABLE_STATUSES.has(user.status)) {
      this.logger.warn('Password reset requested for inactive account', {
        userId: user._id.toString(),
      });
      return {
        message: 'If an account with this email exists, you will receive a password reset link.',
      };
    }

    // A social account gets a "sign in with <provider>" email instead of a reset
    // link that would fail at the reset step. The two-step change email reads the
    // same rule (socialSignInProvider), so it never promises a reset this refuses.
    if (socialSignInProvider(user) !== null) {
      this.logger.warn('Password reset requested for OAuth account', {
        userId: user._id.toString(),
        authProvider: user.authProvider,
      });
      this.sendAuthEmailInBackground(
        'oauth sign-in reminder',
        user._id.toString(),
        this.emailService.sendOAuthSignInEmail(user),
      );
      return {
        message: 'If an account with this email exists, you will receive a password reset link.',
      };
    }

    const resetToken = CryptoUtil.generateRandomToken(32);
    const resetExpires = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    const userId = user._id.toString();
    this.sendAuthEmailInBackground(
      'password reset',
      userId,
      (async () => {
        await this.usersService.setPasswordResetToken(userId, resetToken, resetExpires);
        const sent = await this.emailService.sendPasswordResetEmail(user, resetToken);
        return sent;
      })(),
    );

    return {
      message: 'If an account with this email exists, you will receive a password reset link.',
    };
  }

  async resetPassword(resetPasswordDto: ResetPasswordDto) {
    const { email, token, newPassword } = resetPasswordDto;

    const user = await this.usersService.findByPasswordResetToken(token, email);

    if (!user || !(user.passwordResetExpires && user.passwordResetExpires >= new Date())) {
      throw new BadRequestException(appError('RESET_TOKEN_INVALID'));
    }

    // A link issued before the account was suspended or deleted must not set
    // a password on it. Same answer as a bad token: the link holder learns
    // nothing about why.
    if (!MAILABLE_STATUSES.has(user.status)) {
      this.logger.warn('Password reset attempted on an inactive account', {
        userId: user._id.toString(),
        status: user.status,
      });
      throw new BadRequestException(appError('RESET_TOKEN_INVALID'));
    }

    // Validate new password against security policy
    this.passwordPolicyService.validatePasswordStrength(newPassword, {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    });

    // Update password and clear reset token
    await this.usersService.updatePassword(user._id.toString(), newPassword);
    this.logger.log('Password reset successful', { userId: user._id });

    // Security: Revoke all tokens and mark security event
    await this.tokenService.revokeAllUserTokens(user._id.toString(), 'Password reset');
    await this.usersService.markTokenInvalidation(user._id.toString());
    await this.usersService.incrementTokenRevocationVersion(user._id.toString());

    return {
      message: 'Password reset successful. Please log in with your new password.',
    };
  }

  async resendVerificationEmail(email: string) {
    const user = await this.usersService.findByEmail(email);

    if (!user) {
      return {
        message:
          'If an account with this email exists and is not verified, a new verification email will be sent.',
      };
    }

    // Same rule as forgotPassword: no auth mail to a disabled account, and the
    // response stays neutral so it cannot be used to probe account state.
    if (!MAILABLE_STATUSES.has(user.status)) {
      this.logger.warn('Verification email requested for inactive account', {
        userId: user._id.toString(),
      });
      return {
        message:
          'If an account with this email exists and is not verified, a new verification email will be sent.',
      };
    }

    // An error here ("already verified") confirmed the account exists and its
    // state to anyone who typed the address. Same neutral answer instead.
    if (user.isEmailVerified) {
      this.logger.log('Verification email requested for a verified account', {
        userId: user._id.toString(),
      });
      return {
        message:
          'If an account with this email exists and is not verified, a new verification email will be sent.',
      };
    }

    // No link for a pending privileged account: it could only activate a role
    // that public sign-up no longer grants (see verifyEmailByToken).
    if (!isPublicRegistrationRole(user.role)) {
      this.logger.warn('Refused verification email for a pending privileged account', {
        userId: user._id.toString(),
        role: user.role,
      });
      return {
        message:
          'If an account with this email exists and is not verified, a new verification email will be sent.',
      };
    }

    // Generate new verification token with 24h expiry
    const emailVerificationToken = CryptoUtil.generateRandomToken(32);
    const emailVerificationExpires = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const userId = user._id.toString();
    this.sendAuthEmailInBackground(
      'verification',
      userId,
      (async () => {
        await this.usersService.updateEmailVerificationToken(
          userId,
          emailVerificationToken,
          emailVerificationExpires,
        );
        const sent = await this.emailService.sendVerificationEmail(user, emailVerificationToken);
        return sent;
      })(),
    );

    return {
      message:
        'If an account with this email exists and is not verified, a new verification email will be sent.',
    };
  }

  async refreshTokens(
    userId: string,
    refreshToken: string,
    requestInfo?: { ipAddress?: string; userAgent?: string },
  ): Promise<AuthTokens> {
    if (!userId || !refreshToken) {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    const user = await this.usersService.findOneWithTokens(userId);

    if (user === null || user === undefined) {
      // SECURITY: Never reveal user existence - use generic message for all auth failures
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    // SECURITY: Block deleted/suspended/blocked users from refreshing tokens.
    // Use 403 (not 401) so clients can distinguish "account suspended" from
    // "token expired" and show the appropriate screen instead of login.
    if (user.status !== UserStatus.ACTIVE) {
      throw new ForbiddenException(
        appError('ACCOUNT_INACTIVE', undefined, { type: 'ACCOUNT_INACTIVE' }),
      );
    }

    // Validate refresh token with token fixation attack prevention
    const validationResult = await this.tokenService.validateRefreshToken(
      refreshToken,
      user.lastTokenInvalidation,
      user.tokenRevocationVersion || 0,
    );

    if (!validationResult.isValid) {
      this.logger.warn('Token validation failed during refresh', {
        userId,
        error: validationResult.error,
        shouldRevokeFamily: validationResult.shouldRevokeFamily,
      });

      // If token family compromise detected, revoke entire family
      if (validationResult.shouldRevokeFamily === true && validationResult.familyId) {
        await this.tokenService.revokeFamilyTokens(
          validationResult.familyId,
          'Token reuse detected - possible theft',
        );

        this.logger.error('Token theft detected - family revoked', {
          userId,
          familyId: validationResult.familyId,
        });
      }

      // validationResult.error is logged above; it is not written for users.
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    if (!validationResult.jti) {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }
    await this.tokenService.rotateToken(validationResult.jti);

    // Generate new tokens in the same family
    const deviceInfo = deviceInfoFrom(requestInfo);

    const tokenPair = await this.tokenService.generateTokenPair(
      userId,
      user.email,
      user.role,
      deviceInfo,
      validationResult.jti, // Parent JTI (rotated token)
      validationResult.familyId, // Existing family ID
      user.tokenRevocationVersion || 0,
      validationResult.rememberMe ?? false, // Preserve session duration across rotation
      false,
      user.organizationId?.toString(),
      user.assignedEstablishmentId?.toString(),
      validationResult.authTime ?? null, // A refresh is not a sign-in: keep its time
    );

    // A sign-out (or a reuse revocation) that landed while this refresh was
    // running ended the family after the token above was validated. The new
    // token is in that family, so end it too and refuse: otherwise the
    // refresh would undo the sign-out.
    if (await this.tokenService.isFamilyEnded(userId, tokenPair.familyId)) {
      await this.tokenService.endFamily(userId, tokenPair.familyId, 'Session ended during refresh');
      this.logger.warn('Refresh refused: the session ended while it was being refreshed', {
        userId,
        familyId: tokenPair.familyId,
      });
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }

    this.logger.log('Tokens refreshed successfully', {
      userId,
      oldJti: validationResult.jti,
      newJti: tokenPair.jti,
      familyId: tokenPair.familyId,
    });

    return {
      accessToken: tokenPair.accessToken,
      refreshToken: tokenPair.refreshToken,
      expiresIn: this.accessTokenLifetimeSeconds(),
      tokenType: 'Bearer' as const,
      rememberMe: validationResult.rememberMe ?? false,
    };
  }

  /**
   * Ends what a signing-out device holds. Single-device sign-out used to end
   * nothing for a browser (the controller identified the user only from an
   * Authorization header, which the web client never sends) and every session
   * for the mobile app (which sends no refresh token, so it took the
   * all-devices branch). See AuthController.resolveLogoutTarget.
   */
  async logout(target: LogoutTarget): Promise<void> {
    if (target.kind === 'session') {
      await this.tokenService.endFamily(target.userId, target.sessionId);
      this.logger.log('Session ended during logout', {
        userId: target.userId,
        sessionId: target.sessionId,
      });
      return;
    }
    // A token issued before `sid` cannot name its session, so the only way to
    // reach this device is to end every session, exactly as "log out of all
    // devices" does. That includes the version bump: revoking the refresh
    // tokens alone left every device's access token working until it expired.
    //
    // Only for a token still current. The route is public and accepts an
    // expired token, so without this an old token, even one a password change
    // had already revoked, could sign every device out again on every call.
    // The check and the bump are one atomic write: two sign-outs with the same
    // token cannot both pass and end a session created between them.
    const bumped = await this.usersService.incrementTokenRevocationVersionFrom(
      target.userId,
      target.ver,
    );
    if (!bumped) {
      this.logger.warn('Sign-out with a superseded token ended nothing', {
        userId: target.userId,
      });
      return;
    }
    await this.tokenService.revokeAllUserTokens(target.userId, 'User logout (all devices)');
    this.logger.log('All sessions ended - sign-out with a token from before sessions were named', {
      userId: target.userId,
    });
  }

  /**
   * The session a refresh token belongs to, or null. Verified with the
   * refresh secret and HS256; an expired token still names its session,
   * because sign-out must work after expiry.
   */
  async readRefreshSession(
    refreshToken: string,
  ): Promise<{ userId: string; sessionId: string } | null> {
    try {
      const secret = this.configService.get<string>('JWT_REFRESH_SECRET');
      const payload = await this.jwtService.verifyAsync<RefreshTokenPayload>(refreshToken, {
        ...(secret !== undefined ? { secret } : {}),
        algorithms: ['HS256'],
        ignoreExpiration: true,
      });
      if (
        typeof payload.sub !== 'string' ||
        payload.sub === '' ||
        typeof payload.familyId !== 'string' ||
        payload.familyId === ''
      ) {
        return null;
      }
      return { userId: payload.sub, sessionId: payload.familyId };
    } catch {
      return null;
    }
  }

  /**
   * The devices signed in to the account (see TokenService.listLiveSessions),
   * judged against the same account state a refresh is checked against.
   */
  async listSessions(userId: string): Promise<LiveSession[]> {
    const user = await this.usersService.findOneWithTokens(userId);
    const sessions = await this.tokenService.listLiveSessions(userId, {
      tokenRevocationVersion: user.tokenRevocationVersion || 0,
      lastTokenInvalidation: user.lastTokenInvalidation,
    });
    return sessions;
  }

  /**
   * Ends one of the account's sessions from the sessions list: its refresh
   * tokens, its access tokens (at once) and its sockets (within a minute).
   * Only a session of this account that is still live can be ended, so an id
   * from another account, an unknown id and an already ended session all read
   * as not found, and end nothing.
   *
   * Another device's session is ended only after re-authentication
   * (assertRecentAuthentication, OWASP ASVS 4.0.3 3.3.4), so a stolen
   * session cannot sign its owner out; a refusal throws before anything is
   * ended. The caller's own session (`caller.sessionId`) needs none: it is a
   * sign-out.
   *
   * This used to delete a separate device record in Redis and nothing else:
   * the "terminated" device stayed signed in until its refresh token expired.
   */
  async terminateSession(
    userId: string,
    sessionId: string,
    caller: { sessionId: string; currentPassword: string | undefined },
  ): Promise<'ended' | 'not-found' | 'failed'> {
    const live = await this.tokenService.findLiveSessionIds([{ userId, sessionId }]);
    if (!live.has(sessionId)) {
      return 'not-found';
    }
    if (sessionId !== caller.sessionId) {
      await this.reauthentication.assert(userId, caller.sessionId, caller.currentPassword);
    }
    const ended = await this.tokenService.endFamily(userId, sessionId, SESSION_TERMINATED_REASON);
    this.logger.log('Session terminated from the sessions list', { userId, sessionId, ended });
    return ended ? 'ended' : 'failed';
  }

  /**
   * Ends every session of the account but the caller's, after
   * re-authentication (as terminateSession; a refusal ends nothing). Returns
   * how many of the sessions the list showed ended (endOtherListedSessions).
   * 500 INTERNAL_ERROR when the revocation could not be
   * stored: the sessions are refused at once all the same (endOtherFamilies
   * marks them ended), but the answer is never a success while their refresh
   * tokens are unrevoked in the database.
   *
   * The caller's session id is required (AuthController.callerSessionId).
   */
  async endOtherSessionsOf(
    userId: string,
    callerSessionId: string,
    currentPassword: string | undefined,
  ): Promise<number> {
    await this.reauthentication.assert(userId, callerSessionId, currentPassword);
    const { shown, ended, stored } = await this.endOtherListedSessions(
      userId,
      callerSessionId,
      SESSION_TERMINATED_REASON,
    );
    this.logger.log('Other sessions ended from the sessions list', {
      userId,
      sessions: ended,
      shown,
      stored,
    });
    if (!stored) {
      throw new InternalServerErrorException(appError('INTERNAL_ERROR'));
    }
    return shown;
  }

  /**
   * Ends every session of the account but `keepSessionId`
   * (TokenService.endOtherFamilies) and says how many of the ended ones the
   * devices list showed (listSessions, read just before). The write also
   * stamps families the list hides (expired, below the revocation version,
   * before the last invalidation, rotated long ago, or caught between a
   * rotation and its next token), and counting those would say "devices were
   * signed out" when none the user could see was. The one rule for every
   * answer and email that reports the other devices signed out. Throws,
   * before anything is ended, when the list cannot be read.
   */
  private async endOtherListedSessions(
    userId: string,
    keepSessionId: string,
    reason: string,
  ): Promise<{ shown: number; ended: number; stored: boolean }> {
    const listed = new Set((await this.listSessions(userId)).map(session => session.sessionId));
    const { familyIds, stored } = await this.tokenService.endOtherFamilies(
      userId,
      keepSessionId,
      reason,
    );
    const shown = familyIds.filter(familyId => listed.has(familyId)).length;
    return { shown, ended: familyIds.length, stored };
  }

  /**
   * "Sign out of every device", this one included, after re-authentication
   * (as terminateSession; a refusal ends nothing), so a stolen session cannot
   * throw its owner out of every device (OWASP ASVS 4.0.3 3.3.4). Then
   * logoutAllDevices.
   */
  async endAllSessionsOf(
    userId: string,
    callerSessionId: string,
    currentPassword: string | undefined,
  ): Promise<void> {
    await this.reauthentication.assert(userId, callerSessionId, currentPassword);
    await this.logoutAllDevices(userId);
  }

  /**
   * Closes the caller's own account after re-authentication (OWASP ASVS
   * 4.0.3 3.3.4; a refusal closes nothing): UsersService.softDelete, whose
   * revocation-version bump ends every session. An admin can restore the
   * account for 30 days; the daily task then anonymises it.
   */
  async closeOwnAccount(
    userId: string,
    caller: { sessionId: string | undefined; currentPassword: string | undefined },
    reason: string,
    auditData: { ipAddress: string; userAgent: string },
  ): Promise<void> {
    await this.reauthentication.assert(userId, caller.sessionId, caller.currentPassword);
    await this.usersService.softDelete(userId, reason, auditData);
  }

  /**
   * End every session of the account, whatever device asks. Revokes every
   * refresh token and bumps the revocation version, so every access token
   * already issued stops working on its next request (JwtStrategy compares
   * versions). logout() is not used here: given the caller's refresh token it
   * revokes only that one, which left every other device signed in.
   */
  async logoutAllDevices(userId: string): Promise<void> {
    await this.tokenService.revokeAllUserTokens(userId, 'User logout (all devices)');
    await this.usersService.incrementTokenRevocationVersion(userId);
    this.logger.log('All sessions ended - logout from all devices', { userId });
  }

  private async _generateTokens(
    userId: string,
    email: string,
    role: UserRole,
  ): Promise<AuthTokens> {
    const payload = { sub: userId, email, role };

    const accessExpiresIn = (this.configService.get<string>('JWT_EXPIRES_IN') ??
      '15m') as NonNullable<JwtSignOptions['expiresIn']>;
    // Fallback mirrors the Joi default in env.validation.ts. Unreachable in
    // practice (Joi always supplies the value) but must not contradict it —
    // the previous '365d' here read as the real policy and hid the drift.
    const refreshExpiresIn = (this.configService.get<string>('JWT_REFRESH_EXPIRES_IN') ??
      '30d') as NonNullable<JwtSignOptions['expiresIn']>;

    const [accessToken, refreshToken] = await Promise.all([
      this.jwtService.signAsync(
        payload,
        accessTokenSignOptions(this.configService, accessExpiresIn),
      ),
      this.jwtService.signAsync(payload, {
        secret: this.configService.get<string>('JWT_REFRESH_SECRET') ?? '',
        expiresIn: refreshExpiresIn,
      }),
    ]);

    return {
      accessToken,
      refreshToken,
      expiresIn: this.accessTokenLifetimeSeconds(),
      tokenType: 'Bearer' as const,
    };
  }

  async forcePasswordChange(
    userId: string,
    newPassword: string,
    requestInfo?: { ipAddress?: string; userAgent?: string },
  ): Promise<{ accessToken: string; refreshToken: string; user: object }> {
    const user = await this.usersService.findById(userId);
    if (!user?.requiresPasswordChange) {
      throw new ForbiddenException(appError('PASSWORD_CHANGE_NOT_REQUIRED'));
    }

    // A forced change replaces an admin-issued temporary password; it gets the
    // same strength rules as every other way to choose one.
    this.passwordPolicyService.validatePasswordStrength(newPassword, {
      email: user.email,
      firstName: user.firstName,
      lastName: user.lastName,
    });

    const hashedPassword = await argon2.hash(newPassword, USER_PASSWORD_HASH_OPTIONS);

    await this.usersService.completePasswordChange(userId, hashedPassword);

    await this.tokenService.revokeAllUserTokens(userId, 'Forced password change');
    await this.usersService.markTokenInvalidation(userId);
    // The new tokens carry the version this bump makes current. `user` was read
    // before it, so its version is the revoked one: tokens issued with it were
    // refused at once (access) or at the first refresh.
    const currentVersion = await this.usersService.incrementTokenRevocationVersion(userId);

    const tokens = await this.tokenService.generateTokenPair(
      userId,
      user.email,
      user.role,
      deviceInfoFrom(requestInfo),
      undefined,
      undefined,
      currentVersion,
      false,
      false, // requiresPasswordChange is now false
      user.organizationId?.toString(),
      user.assignedEstablishmentId?.toString(),
    );

    return {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      user: {
        _id: userId,
        email: user.email,
        role: user.role,
        requiresPasswordChange: false,
      },
    };
  }

  /**
   * Validate and decode refresh token (for mobile app refresh endpoint)
   * @param refreshToken - JWT refresh token
   * @returns Decoded payload with userId, or null if invalid
   */
  async validateRefreshToken(refreshToken: string): Promise<{ userId: string } | null> {
    try {
      // ✅ Use JWT_REFRESH_SECRET for refresh tokens (not JWT_SECRET)
      const jwtRefreshSecret2 = this.configService.get<string>('JWT_REFRESH_SECRET');
      const decoded = await this.jwtService.verifyAsync<RefreshTokenPayload>(refreshToken, {
        ...(jwtRefreshSecret2 !== undefined ? { secret: jwtRefreshSecret2 } : {}),
      });
      if (decoded?.sub === null || decoded?.sub === undefined) {
        return null;
      }
      return { userId: decoded.sub };
    } catch (error) {
      this.logger.warn('Failed to decode refresh token', { error: (error as Error).message });
      return null;
    }
  }
}
