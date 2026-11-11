import {
  Controller,
  Post,
  Body,
  UseGuards,
  Request,
  Response,
  Headers,
  HttpCode,
  HttpStatus,
  Get,
  Delete,
  HttpException,
  Logger,
  ForbiddenException,
  Param,
  BadRequestException,
  InternalServerErrorException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  ApiTags,
  ApiOperation,
  ApiOkResponse,
  ApiCreatedResponse as ApiCreatedResponseSwagger,
  ApiBadRequestResponse,
  ApiUnauthorizedResponse,
  ApiForbiddenResponse,
  ApiTooManyRequestsResponse,
  ApiBody,
} from '@nestjs/swagger';
import { Throttle, ThrottlerGuard } from '@nestjs/throttler';
import { Response as ExpressResponse, Request as ExpressRequest } from 'express';

import { UsersService } from 'src/users/user.service';

import { AuthenticatedRequest } from '../common/decorators/get-user.decorator';
import { Public } from '../common/decorators/public.decorator';
import { AppVersionGuard } from '../common/guards/app-version.guard';
import { UserThrottlerGuard } from '../common/guards/user-throttler.guard';
import { CookieSecurityUtil } from '../common/utils/cookie-security.util';

import { supportedLocaleFromHeader } from '../common/i18n/request-locale';
import { verifyAccessTokenSync } from './utils/access-token-keys';
import { AuthService, RegisterResponse, LoginResponse, type LogoutTarget } from './auth.service';
import { ForgotPasswordDto } from './DTO/forget-password.dto';
import { ForcePasswordChangeDto } from './DTO/force-password-change.dto';
import { GeneratePasswordDto } from './DTO/generate-password.dto';
import { LoginDto } from './DTO/login.dto';
import { RegisterDto } from './DTO/register.dto';
import { ResetPasswordDto } from './DTO/reset-password.dto';
import { VerifyEmailDto } from './DTO/verify-email.dto';
import { AuthThrottlerGuard } from './guards/auth-throttler.guard';
import { JwtAuthGuard } from './guards/jwt-auth.guard';
import { type AccessTokenClaims, readAccessTokenClaims } from './strategies/access-token-subject';
import { GoogleAuthDto } from './DTO/google-auth.dto';
import { GoogleNonceResponseDto, GoogleSignInResponseDto } from './DTO/google-auth-response.dto';
import { GoogleMerchantSignupDto } from './DTO/google-merchant-signup.dto';
import {
  MfaBackupCodesResponseDto,
  MfaCodeDto,
  MfaConfirmSetupDto,
  MfaDisabledResponseDto,
  MfaEnabledResponseDto,
  MfaSetupDto,
  MfaSetupResponseDto,
  MfaStatusResponseDto,
} from './DTO/mfa-settings.dto';
import { MfaVerifyDto, MfaVerifyResponseDto } from './DTO/mfa-verify.dto';
import { ReauthenticationDto } from './DTO/reauthentication.dto';
import { AccountDeletedResponseDto, DeleteAccountDto } from './DTO/account-deletion.dto';
import {
  ActiveSessionsResponseDto,
  AllSessionsEndedResponseDto,
  OtherSessionsEndedResponseDto,
  SessionTerminatedResponseDto,
} from './DTO/sessions-response.dto';
import { CsrfService } from './services/csrf.service';
import { deviceInfoFrom } from './utils/device-info';
import { GoogleAuthService, type GoogleSignInResult } from './services/google-auth.service';
import {
  GOOGLE_NONCE_COOKIE,
  GOOGLE_NONCE_COOKIE_PATH,
  GOOGLE_NONCE_TTL_SECONDS,
} from './services/google-nonce.service';
import { MfaChallengeService } from './services/mfa-challenge.service';
import { MfaService } from './services/mfa.service';
import { PasswordPolicyService } from './services/password-policy.service';
import { COOKIE_NAMES } from '../common/utils/cookie-security.util';

import { appError, toHttpException } from '../common/errors';
import { maskEmail } from '../common/utils/mask-email';

/**
 * The routes that sign devices out or close the account: 5 per 10 minutes,
 * as two-step setup, counted per account (UserThrottlerGuard), so people
 * behind one address do not share a budget.
 */
const SESSION_ROUTE_THROTTLE = { default: { limit: 5, ttl: 600000 } } as const;

/** Re-authentication as every such route documents it (ReauthenticationService). */
const REAUTHENTICATION_RULE =
  'Re-authentication first (OWASP ASVS 4.0.3 3.3.4): the current password when the account has one (400 CURRENT_PASSWORD_INCORRECT), otherwise a sign-in less than ten minutes old (403 RECENT_SIGN_IN_REQUIRED); 429 REAUTH_TEMPORARILY_LOCKED after ten wrong passwords on the account in 15 minutes (every route that asks for it counts together); a refusal changes nothing.';

/** The limits every such route answers with. */
const SESSION_ROUTE_LIMITS =
  '429 TOO_MANY_REQUESTS past 5 requests in 10 minutes per account; 401 SESSION_EXPIRED for an access token that names no session (refresh, then retry).';

/**
 * AUTHENTICATION CONTROLLER
 *
 * Handles all authentication and authorization operations including:
 * - User registration and email verification
 * - Login/logout with security controls
 * - Password reset flow
 * - Multi-factor authentication (MFA/TOTP)
 * - Session management and device tracking
 * - CSRF token generation
 * - Password policy enforcement
 *
 * @security All endpoints implement rate limiting, CSRF protection, and brute-force prevention
 * @compliance OWASP Top 10, NIST 800-63B
 */
@ApiTags('Authentication')
@Controller('auth')
export class AuthController {
  private readonly logger = new Logger(AuthController.name);

  /**
   * Keeps User.preferences.language, the email language, in step with the app's
   * Accept-Language. A request naming no supported language changes nothing.
   * Never delays or fails the request it rides on.
   */
  private rememberLanguage(userId: string | undefined, req: ExpressRequest): void {
    const language = supportedLocaleFromHeader(req.headers['accept-language']);
    if (userId === undefined || language === undefined) {
      return;
    }
    this.usersService.rememberLanguage(userId, language).catch((error: unknown) => {
      this.logger.warn('Could not store the account language', {
        userId,
        error: this.getErrorMessage(error),
      });
    });
  }

  /** The request's correlation id (CorrelationIdMiddleware), for logs written after it. */
  private correlationIdOf(req: ExpressRequest): string | undefined {
    const id = (req as ExpressRequest & { correlationId?: unknown }).correlationId;
    return typeof id === 'string' && id.length > 0 ? id : undefined;
  }

  constructor(
    private readonly authService: AuthService,
    private readonly configService: ConfigService,
    private readonly jwtService: JwtService,
    private readonly csrfService: CsrfService,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly mfaService: MfaService,
    private readonly usersService: UsersService,
    private readonly googleAuthService: GoogleAuthService,
    private readonly mfaChallenges: MfaChallengeService,
  ) {}
  @Post('register')
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 600000 } }) // 10 attempts per 10 minutes
  @ApiOperation({
    summary: 'Register new user account',
    description: `Creates a new user account with email verification flow.

**Features:**
- Email uniqueness validation
- Password strength enforcement (NIST 800-63B compliant)
- Automatic verification email dispatch
- Rate limiting: 10 attempts per 10 minutes per IP
- Input sanitization against XSS/SQL injection

**Flow:**
1. Submit registration form with required fields
2. System validates input and creates unverified account
3. Verification email sent to provided address
4. User must verify email before login (see /verify-email)

**Security:**
- Passwords hashed with bcrypt (cost factor: 12)
- PII sanitization
- Brute-force protection
- CAPTCHA integration (production)`,
  })
  @ApiCreatedResponseSwagger({
    description: 'User registered successfully. Verification email sent.',
    schema: {
      // What the client receives after the global TransformInterceptor
      // (api-response-examples.spec.ts checks every success example).
      example: {
        status: 201,
        message:
          'Registration successful. Please check your email to verify your account before logging in.',
        data: {
          success: true,
          user: {
            userId: '507f1f77bcf86cd799439011',
            email: 'user@example.com',
            firstName: 'John',
            lastName: 'Doe',
            isEmailVerified: false,
            createdAt: '2025-01-21T10:30:00.000Z',
          },
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiBadRequestResponse({
    description: 'Invalid input data or email already exists',
    schema: {
      example: {
        status: 400,
        message: ['email must be a valid email', 'password is too weak'],
        error: 'Bad Request',
        timestamp: '2025-01-21T10:30:00.000Z',
        path: '/api/v1/auth/register',
        method: 'POST',
      },
    },
  })
  @ApiTooManyRequestsResponse({
    description: 'Rate limit exceeded (10 attempts per 10 minutes)',
    schema: {
      example: {
        status: 429,
        message: 'ThrottlerException: Too Many Requests',
        timestamp: '2025-01-21T10:30:00.000Z',
        path: '/api/v1/auth/register',
        method: 'POST',
      },
    },
  })
  async register(
    @Body() registerDto: RegisterDto,
    @Headers('accept-language') acceptLanguage?: string,
  ): Promise<RegisterResponse> {
    this.logger.log(`Registration attempt for email: ${maskEmail(registerDto.email)}`);

    try {
      // The app's language becomes the account's email language from the start.
      return await this.authService.register(
        registerDto,
        supportedLocaleFromHeader(acceptLanguage),
      );
    } catch (error) {
      this.logger.error(
        `Registration failed for email: ${maskEmail(registerDto.email)}`,
        (error as Error).stack,
      );
      // Re-throw the original exception to preserve status code (409 for ConflictException, 400 for BadRequestException)
      // Global exception filter will format the response
      throw error;
    }
  }
  @Post('verify-email')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 300000 } })
  async verifyEmail(
    @Body() verifyEmailDto: VerifyEmailDto,
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    try {
      // Extract request info for auto-login token generation
      const requestInfo = {
        ipAddress: req.ip ?? req.connection?.remoteAddress ?? 'unknown',
        userAgent:
          typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : 'unknown',
      };

      const result = await this.authService.verifyEmail(verifyEmailDto, requestInfo);

      // Set HttpOnly cookies for web auto-login after email verification
      if (result.tokens) {
        this.setAuthCookies(res, result.tokens);
        // Keeps the email language current if the app changed language since sign-up.
        this.rememberLanguage(result.user?.userId, req);
      }

      return result;
    } catch (error) {
      if (error instanceof HttpException) {
        throw error;
      }

      this.logger.error('Email verification error', {
        errorName: (error as Error)?.name,
        errorMessage: (error as Error)?.message,
        email: verifyEmailDto.email,
      });

      throw new InternalServerErrorException(appError('EMAIL_VERIFICATION_FAILED'));
    }
  }

  @Post('resend-verification')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 600000 } }) // 3 attempts / 10 minutes
  async resendVerification(@Body('email') email: string): Promise<{ message: string }> {
    try {
      if (!email || typeof email !== 'string') {
        throw new BadRequestException(appError('EMAIL_REQUIRED'));
      }

      await this.authService.resendVerificationEmail(email);

      return { message: 'Verification email resent successfully.' };
    } catch (error) {
      /*
       * Coded HTTP errors pass through. The branches that used to map
       * "UserNotFoundError" and "AlreadyVerifiedError" by name were dead -
       * nothing throws either - and the first would have told anyone which
       * emails have an account. The internal message is never sent back.
       */
      throw toHttpException(error, 'VERIFICATION_RESEND_FAILED');
    }
  }

  @Post('login')
  @HttpCode(HttpStatus.OK)
  @UseGuards(AppVersionGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 900000 } }) // 10 attempts per 15 minutes
  @ApiOperation({
    summary: 'Authenticate user and obtain JWT tokens',
    description: `Authenticates user credentials and returns JWT access/refresh tokens with session tracking.

**Security Features:**
- IP-based brute-force protection
- Suspicious activity detection
- Failed login attempt tracking
- Device fingerprinting
- Session management with device tracking
- Secure HTTP-only cookies

**Rate Limiting:** 10 attempts per 15 minutes per IP

**Returns:**
- Access token (15min expiry)
- Refresh token (7 days expiry)
- Session ID
- Device information`,
  })
  @ApiOkResponse({
    description: 'Login successful. Tokens set in HTTP-only cookies.',
    schema: {
      // The envelope, as the client receives it: tokens under `data.tokens`.
      example: {
        status: 200,
        message: 'Login successful',
        data: {
          success: true,
          user: {
            userId: '507f1f77bcf86cd799439011',
            email: 'user@example.com',
            firstName: 'John',
            role: 'consumer',
          },
          tokens: {
            accessToken: '<jwt-access-token>',
            refreshToken: '<jwt-refresh-token>',
          },
          // The refresh-token family: the id GET /auth/sessions lists.
          sessionId: '3f2c8a8e-1b8e-4a55-9b0a-6c1d2e3f4a5b',
          deviceInfo: {
            platform: 'Windows',
            browser: 'Chrome',
          },
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Invalid email or password' })
  @ApiForbiddenResponse({
    description: 'Account locked due to suspicious activity or too many failed attempts',
  })
  @ApiUnauthorizedResponse({ description: 'Email not verified' })
  @ApiTooManyRequestsResponse({ description: 'Rate limit exceeded' })
  async login(
    @Body() loginDto: LoginDto,
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<LoginResponse> {
    const requestInfo = {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? 'unknown',
      userAgent: req.get('User-Agent') ?? 'unknown',
    };

    // All security checks (IP block, suspicious activity, attempt limits)
    // and credential verification live in AuthService — controller is routing only.
    const loginResponse = await this.authService.login(loginDto, requestInfo);

    if (loginResponse.requiresMFA === true) {
      return loginResponse;
    }

    if (!loginResponse.user || !loginResponse.tokens) {
      throw new InternalServerErrorException(appError('SIGN_IN_FAILED'));
    }

    this.setAuthCookies(res, loginResponse.tokens, loginDto.rememberMe);
    this.rememberLanguage(loginResponse.user.userId, req);
    const session = await this.describeNewSession(loginResponse.tokens.refreshToken, requestInfo);

    return { ...loginResponse, ...session };
  }

  @Get('google/nonce')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 600000 } }) // 30 per 10 minutes per IP
  @ApiOperation({
    summary: 'A single-use nonce for Sign In With Google on the web',
    description:
      'Returns a nonce to pass to Google Identity Services and sets it as the HttpOnly g_nonce cookie. A Google ID token that carries a nonce is accepted once, with the matching cookie, within one hour.',
  })
  @ApiOkResponse({ type: GoogleNonceResponseDto })
  async googleNonce(
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<GoogleNonceResponseDto> {
    const nonce = await this.googleAuthService.issueNonce();
    // CookieSecurityUtil's options (Secure in production, SameSite=Lax), path /api/v1/auth.
    const options = this.googleNonceCookieOptions(GOOGLE_NONCE_TTL_SECONDS * 1000);
    res.cookie(GOOGLE_NONCE_COOKIE, nonce, { ...options, httpOnly: true, secure: options.secure });
    return { nonce };
  }

  @Post('google')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(AppVersionGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 60000 } })
  @ApiOperation({ summary: 'Sign in or register with Google ID token' })
  @ApiOkResponse({ type: GoogleSignInResponseDto })
  async googleSignIn(
    @Body() dto: GoogleAuthDto,
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<LoginResponse> {
    const requestInfo = {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? 'unknown',
      userAgent: req.get('User-Agent') ?? 'unknown',
    };

    const result = await this.googleAuthService.signIn(
      dto.idToken,
      requestInfo,
      dto.referralCode,
      this.googleNonceCookie(req),
      dto.signInOnly === true,
    );

    const reply = await this.completeGoogleSignIn(result, req, res, requestInfo);
    return reply;
  }

  @Post('google/merchant-signup')
  @Public()
  @HttpCode(HttpStatus.OK)
  @UseGuards(AppVersionGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 600000 } }) // 10 per 10 minutes per IP
  @ApiOperation({
    summary: 'Sign up as a merchant with Google, with the business, in one request',
    description:
      'Needs a Google ID token carrying the nonce of GET /auth/google/nonce and its g_nonce cookie. Creates the merchant (Google, ACTIVE, verified) and its PENDING establishment in one transaction, then signs in as POST /auth/google does.',
  })
  @ApiOkResponse({ type: GoogleSignInResponseDto })
  async googleMerchantSignup(
    @Body() dto: GoogleMerchantSignupDto,
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<LoginResponse> {
    const requestInfo = {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? 'unknown',
      userAgent: req.get('User-Agent') ?? 'unknown',
    };

    const result = await this.googleAuthService.merchantSignUp(
      dto,
      requestInfo,
      this.googleNonceCookie(req),
    );

    const reply = await this.completeGoogleSignIn(result, req, res, requestInfo);
    return reply;
  }

  /** The g_nonce cookie this browser holds, if any. */
  private googleNonceCookie(req: ExpressRequest): string | undefined {
    const value: unknown = req.cookies?.[GOOGLE_NONCE_COOKIE];
    return typeof value === 'string' ? value : undefined;
  }

  /** The auth cookies' options, scoped to the auth routes. */
  private googleNonceCookieOptions(maxAge: number) {
    const isProduction = this.configService.get<string>('NODE_ENV') === 'production';
    const domain = this.configService.get<string>('COOKIE_DOMAIN');
    return {
      ...CookieSecurityUtil.getSecureOptions(isProduction, domain, { maxAge }),
      path: GOOGLE_NONCE_COOKIE_PATH,
    };
  }

  /** The tail every Google route shares: cookies, language, session, reply. */
  private async completeGoogleSignIn(
    result: GoogleSignInResult,
    req: ExpressRequest,
    res: ExpressResponse,
    requestInfo: { ipAddress: string; userAgent: string },
  ): Promise<LoginResponse> {
    if (this.googleNonceCookie(req) !== undefined) {
      // Consumed: the browser has no use for it any more.
      const { maxAge: _maxAge, ...options } = this.googleNonceCookieOptions(0);
      res.clearCookie(GOOGLE_NONCE_COOKIE, options);
    }
    if (result.requiresMFA === true) {
      // Two-step verification on: no cookie, no session until the code.
      return {
        success: true,
        message: 'MFA verification required',
        requiresMFA: true,
        mfaToken: result.mfaToken,
        user: result.user,
      };
    }
    this.setAuthCookies(res, result.tokens);
    this.rememberLanguage(result.user.userId, req);
    const session = await this.describeNewSession(result.tokens.refreshToken, requestInfo);

    return {
      success: true,
      message: 'Google Sign-In successful',
      user: result.user,
      tokens: result.tokens,
      ...session,
    };
  }

  @Post('forgot-password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 300000 } }) // 5 attempts per 5 minutes
  async forgotPassword(@Body() forgotPasswordDto: ForgotPasswordDto) {
    try {
      const result = await this.authService.forgotPassword(forgotPasswordDto);

      return {
        success: true,
        message: 'Password reset instructions sent successfully.',
        data: result ?? null,
      };
    } catch (error) {
      const errorName = error instanceof Error ? error.name : undefined;

      // No "UserNotFoundError" branch: nothing throws it, and an answer that
      // differs for unknown emails is an account-enumeration oracle.
      if (errorName === 'EmailSendError') {
        throw new InternalServerErrorException(appError('RESET_EMAIL_FAILED'));
      }

      // Fallback for unexpected errors
      throw new InternalServerErrorException(appError('INTERNAL_ERROR'));
    }
  }

  @Post('reset-password')
  @HttpCode(HttpStatus.OK)
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 300000 } }) // 5 attempts per 5 minutes
  async resetPassword(@Body() resetPasswordDto: ResetPasswordDto) {
    try {
      const result = await this.authService.resetPassword(resetPasswordDto);

      return {
        success: true,
        message: 'Password has been reset successfully.',
        data: result ?? null,
      };
    } catch (error) {
      const errorName = error instanceof Error ? error.name : undefined;
      const errorMessage = error instanceof Error ? error.message : undefined;

      this.logger.error('Password reset error', {
        errorName,
        errorMessage,
        email: resetPasswordDto.email,
      });

      // Re-throw all HTTP exceptions as-is (includes BadRequestException, NotFoundException, etc.)
      if (error instanceof HttpException) {
        throw error;
      }

      // Handle known custom error types for better client feedback
      if (errorName === 'InvalidOrExpiredTokenError') {
        throw new BadRequestException(appError('RESET_TOKEN_INVALID'));
      }

      // Fallback: Unexpected failure
      throw new InternalServerErrorException(appError('PASSWORD_RESET_FAILED'));
    }
  }

  @Post('refresh')
  @Public()
  @UseGuards(AppVersionGuard, AuthThrottlerGuard)
  @Throttle({ default: { limit: 120, ttl: 3600000 } }) // 120/hour — accounts for multi-tab (each tab refreshes every ~13min) + reactive 401 retries
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Refresh access token using refresh token',
    description: `Exchanges a valid refresh token for new access/refresh token pair.

**Token Rotation Security:**
- Old refresh token is IMMEDIATELY REVOKED after use
- New token pair is issued with fresh expiry times
- Prevents token replay attacks

**Rate Limiting:** 120 attempts per hour per IP+userId
- Prevents refresh token abuse
- Allows multi-tab usage (~8 tabs × 4 refreshes/hour + reactive retries)

**Mobile Support:**
- Send refresh token in request body: \`{ "refreshToken": "..." }\`
- Web apps can also use HTTP-only cookies`,
  })
  @ApiOkResponse({
    description: 'Tokens refreshed successfully',
    schema: {
      example: {
        status: 200,
        message: 'Tokens refreshed successfully',
        data: {
          tokens: {
            accessToken: '<jwt-access-token>',
            refreshToken: '<jwt-refresh-token>',
            expiresIn: 900,
          },
        },
        timestamp: '2026-10-25T10:00:00.000Z',
      },
    },
  })
  @ApiBadRequestResponse({ description: 'Refresh token missing or invalid' })
  @ApiUnauthorizedResponse({ description: 'Refresh token expired or revoked' })
  @ApiTooManyRequestsResponse({ description: 'Rate limit exceeded (10/hour)' })
  async refresh(
    @Request() req: ExpressRequest,
    @Body() body: { refreshToken?: string },
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const ip = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const userAgent = req.get('User-Agent') ?? 'unknown';

    // ✅ Support both mobile (body) and web (cookies)
    // Priority: 1. Request body (mobile), 2. Cookies (web), 3. Header
    const cookieRefreshToken =
      typeof req.cookies?.[COOKIE_NAMES.REFRESH_TOKEN] === 'string'
        ? req.cookies[COOKIE_NAMES.REFRESH_TOKEN]
        : undefined;
    const userRefreshToken = (req.user as Record<string, unknown> | undefined)?.['refreshToken'];
    const refreshToken =
      body?.refreshToken ??
      cookieRefreshToken ??
      (typeof userRefreshToken === 'string' ? userRefreshToken : undefined);

    if (refreshToken === null || refreshToken === undefined) {
      this.logger.warn('Token refresh attempted without refresh token', { ip });
      throw new BadRequestException(appError('REFRESH_TOKEN_MISSING'));
    }

    // Validate and decode refresh token to get userId
    const decoded = await this.authService.validateRefreshToken(refreshToken);

    if (!decoded) {
      this.logger.warn('Token refresh failed - invalid/expired token', {
        ip,
        userAgent: userAgent.substring(0, 100),
      });
      this.clearCookiesSafely(res);
      throw new BadRequestException(appError('SESSION_EXPIRED'));
    }

    let tokens: Awaited<ReturnType<AuthService['refreshTokens']>>;
    try {
      tokens = await this.authService.refreshTokens(decoded.userId, refreshToken, {
        ipAddress: ip,
        userAgent,
      });
      // Every refresh (~15 min) picks up a language the user switched in the app.
      this.rememberLanguage(decoded.userId, req);
    } catch (error) {
      // A refused refresh ends the browser session too. Without this the
      // still-unexpired access cookie survived a revocation (password reset,
      // log out of all devices): the web middleware, which checks only its
      // signature, kept redirecting /login back to the dashboard, whose API
      // calls were refused, until the cookie expired. Server errors and rate
      // limits are not refusals and keep the session.
      if (error instanceof HttpException && [400, 401, 403].includes(error.getStatus())) {
        this.clearCookiesSafely(res);
      }
      throw error;
    }

    // ✅ Security logging for audit trail
    this.logger.log('Tokens refreshed successfully', {
      userId: decoded.userId,
      ip,
    });

    // Set cookies for web compatibility — preserve rememberMe across rotation
    this.setAuthCookies(res, tokens, tokens.rememberMe);

    // ✅ Return tokens in response body for mobile app
    return {
      message: 'Tokens refreshed successfully',
      tokens: {
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresIn: tokens.expiresIn,
      },
    };
  }

  /**
   * GRACEFUL LOGOUT ENDPOINT
   *
   * CRITICAL: This endpoint ALWAYS returns 200 OK regardless of token validity.
   *
   * Rationale (Industry Best Practice - Facebook, Google, Auth0):
   * - User's goal is "I want to be logged out"
   * - If token is valid → Invalidate it → Goal achieved → 200
   * - If token is invalid → Already invalid → Goal achieved → 200
   * - If token is missing → Nothing to invalidate → Goal achieved → 200
   * - If token is expired → Already unusable → Goal achieved → 200
   *
   * This prevents infinite loops in mobile apps where:
   * 401 → refresh fails → logout API → 401 → refresh fails → ...
   *
   * @security Logout is idempotent - calling it multiple times has same effect
   */
  @Post('logout')
  @Public()
  @HttpCode(HttpStatus.OK)
  async logout(
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<{ success: boolean; message: string }> {
    const target = await this.resolveLogoutTarget(req);
    await this.invalidateTokensSafely(target);
    this.clearCookiesSafely(res);

    return { success: true, message: 'Logout successful' };
  }

  /**
   * What this sign-out ends, from verified tokens only.
   *
   * 1. The refresh cookie: it names the exact session a browser holds.
   * 2. Otherwise an access token, from the Authorization header (the mobile
   *    app) or the access cookie (a browser whose refresh cookie is scoped to
   *    the refresh route, as in development). One that names its session
   *    (`sid`) ends that session only.
   * 3. An access token issued before `sid` existed cannot say which device it
   *    is, so every refresh token is revoked, as sign-out without a refresh
   *    cookie always did.
   *
   * Before this, the user was read from the Authorization header alone: a
   * browser's sign-out ended nothing server-side (its refresh token stayed
   * valid for 30 to 365 days), and the mobile app's ended every device.
   */
  private async resolveLogoutTarget(req: ExpressRequest): Promise<LogoutTarget | null> {
    const refreshToken: unknown = req.cookies?.[COOKIE_NAMES.REFRESH_TOKEN];
    if (typeof refreshToken === 'string' && refreshToken !== '') {
      const session = await this.authService.readRefreshSession(refreshToken);
      if (session !== null) {
        return { kind: 'session', ...session };
      }
    }

    const accessCookie: unknown = req.cookies?.[COOKIE_NAMES.ACCESS_TOKEN];
    const claims =
      this.readAccessClaims(this.bearerToken(req.headers.authorization)) ??
      this.readAccessClaims(typeof accessCookie === 'string' ? accessCookie : undefined);
    if (claims === null) {
      return null;
    }
    return claims.sid !== undefined
      ? { kind: 'session', userId: claims.userId, sessionId: claims.sid }
      : { kind: 'all-devices', userId: claims.userId, ver: claims.ver };
  }

  private bearerToken(authHeader: string | undefined): string | undefined {
    return authHeader?.startsWith('Bearer ') === true ? authHeader.substring(7) : undefined;
  }

  /**
   * The claims of an access token, accepting an expired one but never an
   * unsigned one.
   *
   * @security This previously used `decode()`, which parses a JWT without
   * checking its signature. `POST /auth/logout` is `@Public()`, and a token
   * without a session takes the all-devices branch. Together that was an
   * unauthenticated, targeted session-kill: forge `{"sub": "<victim>"}` with
   * any signature and the victim is logged out of every device. Repeatable, so
   * the account can be held signed-out.
   *
   * `verify` with `ignoreExpiration: true` keeps logout working once the
   * access token has expired (or a mobile client loops 401 -> refresh ->
   * logout -> 401) while requiring the signature to be ours. A forged or
   * tampered token yields null, which ends nothing, and logout still returns
   * 200 because it is idempotent by design.
   */
  private readAccessClaims(token: string | undefined): AccessTokenClaims | null {
    if (token === undefined || token === '') {
      return null;
    }
    try {
      const payload = verifyAccessTokenSync(this.jwtService, this.configService, token, {
        ignoreExpiration: true,
      });
      // Only an access token identifies who is logging out. The MFA step token
      // is signed with the same secret and, without this, could end every
      // session of an account whose second factor was never presented.
      return readAccessTokenClaims(payload);
    } catch (error) {
      // Unsigned, tampered, or malformed: identifies nobody.
      this.logger.debug('Could not verify token during logout', {
        error: this.getErrorMessage(error),
      });
      return null;
    }
  }

  /**
   * Invalidate tokens safely - never throws, logs errors.
   */
  private async invalidateTokensSafely(target: LogoutTarget | null): Promise<void> {
    if (target === null) {
      this.logger.log('Logout: no valid token to invalidate');
      return;
    }

    try {
      await this.authService.logout(target);
      this.logger.log('Logout: tokens invalidated', { userId: target.userId, kind: target.kind });
    } catch (error) {
      this.logger.warn('Failed to invalidate tokens during logout', {
        userId: target.userId,
        error: this.getErrorMessage(error),
      });
    }
  }

  /**
   * Clear auth cookies safely - never throws, logs errors.
   */
  private clearCookiesSafely(res: ExpressResponse): void {
    try {
      this.clearAuthCookies(res);
    } catch (error) {
      this.logger.warn('Failed to clear cookies during logout', {
        error: this.getErrorMessage(error),
      });
    }
  }

  /**
   * Extract error message from unknown error type.
   */
  private getErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message : 'Unknown error';
  }

  @Post('logout-all')
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @Throttle(SESSION_ROUTE_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign every device out, this one too',
    description: `Ends every session of the account at once (refresh and access tokens) and clears this browser's cookies. ${REAUTHENTICATION_RULE} ${SESSION_ROUTE_LIMITS}`,
  })
  @ApiOkResponse({ type: AllSessionsEndedResponseDto })
  @ApiBody({ type: ReauthenticationDto, required: false })
  async logoutAll(
    @Request() req: AuthenticatedRequest,
    @Body() body: ReauthenticationDto,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<{ success: boolean; message: string }> {
    const userId = req.user.userId;

    this.logger.log('Logout from all devices initiated', { userId });

    // Re-authentication first: a refusal ends nothing and clears no cookie.
    // Ending every token is what logs the other devices out, so it must succeed
    // or the request fails: answering "logged out" after a failed revocation
    // would leave the user believing a stolen session was gone.
    await this.authService.endAllSessionsOf(
      userId,
      this.callerSessionId(req),
      body.currentPassword,
    );

    this.clearCookiesSafely(res);

    return { success: true, message: 'Logged out from all devices' };
  }

  /**
   * The session (refresh-token family) the caller's access token names, which
   * the session routes need: it is "this device" in the list, the session a
   * sign-out of the device in hand ends (cookies cleared, no re-authentication)
   * and the one whose sign-in time re-authenticates an account without a
   * password. A token without `sid` (issued before sessions were named; every
   * token issued since carries it, and they live 15 minutes) cannot say which
   * session it is: 401 SESSION_EXPIRED, which both apps answer with a refresh,
   * whose new token names the session, and a retry (E1, decision 2026-11-11).
   */
  private callerSessionId(req: AuthenticatedRequest): string {
    const { sessionId } = req.user;
    if (sessionId === undefined || sessionId === '') {
      throw new UnauthorizedException(appError('SESSION_EXPIRED'));
    }
    return sessionId;
  }

  @Get('sessions')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({
    summary: "The account's signed-in devices",
    description:
      '401 SESSION_EXPIRED for an access token that names no session (refresh, then retry).',
  })
  @ApiOkResponse({ type: ActiveSessionsResponseDto })
  async getActiveSessions(
    @Request() req: AuthenticatedRequest,
  ): Promise<ActiveSessionsResponseDto> {
    const callerSessionId = this.callerSessionId(req);
    // The signed-in devices are the live refresh-token families: what actually
    // keeps a device signed in, and what terminate-session ends. This list used
    // to read the Redis device records of SessionManagementService (removed
    // 2026-10-13), which expired after 15 minutes without "remember me" and
    // never revoked anything, so a device stayed signed in after it had
    // vanished from this list or been "terminated".
    const sessions = await this.authService.listSessions(req.user.userId);

    return {
      success: true,
      sessions: sessions.map(session => ({
        sessionId: session.sessionId,
        deviceInfo: session.deviceInfo,
        // The same strings JSON gives a Date, typed as the contract documents them.
        createdAt: session.startedAt.toISOString(),
        lastActivityAt: session.lastActivityAt.toISOString(),
        expiresAt: session.expiresAt.toISOString(),
        isCurrentSession: session.sessionId === callerSessionId,
      })),
    };
  }

  @Post('terminate-session/:sessionId')
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @Throttle(SESSION_ROUTE_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign one device out',
    description: `Ends that session at once (refresh and access tokens). 403 SESSION_NOT_FOUND when it is not a live session of this account (already ended, unknown, or another account). Another device needs re-authentication first. ${REAUTHENTICATION_RULE} The session of this request needs none, and ending it also clears its cookies. ${SESSION_ROUTE_LIMITS}`,
  })
  @ApiOkResponse({ type: SessionTerminatedResponseDto })
  @ApiBody({ type: ReauthenticationDto, required: false })
  async terminateSession(
    // nosemgrep: wfa-route-id-must-be-validated -- a refresh-token family id (uuid v4), not an ObjectId
    @Param('sessionId') sessionId: string,
    @Request() req: AuthenticatedRequest,
    @Body() body: ReauthenticationDto,
    @Response({ passthrough: true }) res: ExpressResponse,
  ) {
    const callerSessionId = this.callerSessionId(req);
    const outcome = await this.authService.terminateSession(req.user.userId, sessionId, {
      sessionId: callerSessionId,
      currentPassword: body.currentPassword,
    });
    if (outcome === 'not-found') {
      throw new ForbiddenException(appError('SESSION_NOT_FOUND'));
    }
    if (sessionId === callerSessionId) {
      // Ending the session this request came from is a sign-out: drop the
      // browser's cookies too, rather than leave it holding dead tokens. Even
      // when the write failed: its access token is already refused.
      this.clearAuthCookies(res);
    }
    if (outcome === 'failed') {
      // Reporting success here would tell the user a device is signed out
      // while its refresh token still works.
      throw new InternalServerErrorException(appError('INTERNAL_ERROR'));
    }

    return {
      success: true,
      message: 'Session terminated successfully',
    };
  }

  @Post('sessions/end-others')
  @UseGuards(JwtAuthGuard, UserThrottlerGuard)
  @Throttle(SESSION_ROUTE_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Sign every other device out',
    description: `Ends every session of the account but this one, at once (refresh and access tokens, sessions inside a refresh too); endedCount counts those the session list showed. ${REAUTHENTICATION_RULE} 500 INTERNAL_ERROR when the revocation could not be stored. Signing this device out too is POST /auth/logout-all. ${SESSION_ROUTE_LIMITS}`,
  })
  @ApiOkResponse({ type: OtherSessionsEndedResponseDto })
  @ApiBody({ type: ReauthenticationDto, required: false })
  async endOtherSessions(
    @Request() req: AuthenticatedRequest,
    @Body() body: ReauthenticationDto,
  ): Promise<OtherSessionsEndedResponseDto> {
    const endedCount = await this.authService.endOtherSessionsOf(
      req.user.userId,
      this.callerSessionId(req),
      body.currentPassword,
    );
    return { endedCount };
  }

  @Get('me')
  @UseGuards(AppVersionGuard, JwtAuthGuard)
  async getProfile(@Request() req: AuthenticatedRequest) {
    const user = await this.usersService.findOne(req.user.userId);
    // findOne uses .lean() which skips toJSON virtuals, so _id is a raw ObjectId that
    // serialises to a string — but the frontend UserResponse type expects `userId`.
    // Inject it here so the field is always present regardless of the lean shortcut.
    return { ...user, userId: req.user.userId };
  }

  /**
   * SELF-DELETE ACCOUNT
   *
   * Allows authenticated users to soft-delete their own account, after
   * re-authentication (T8: a stolen session must not be able to close it).
   * - Closes the account; an admin can restore it for 30 days, then the daily
   *   task anonymises it (the row is never removed: orders and payments point at it)
   * - Destroys all active sessions
   * - Clears auth cookies
   * A refused re-authentication closes nothing and clears no cookie.
   *
   * @security Requires valid JWT. User can only delete their own account.
   */
  @Delete('me')
  @UseGuards(AppVersionGuard, JwtAuthGuard, UserThrottlerGuard)
  @Throttle(SESSION_ROUTE_THROTTLE)
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Delete own account (self-service)',
    description: `Soft-deletes the authenticated user's account, destroys all sessions, and clears cookies. ${REAUTHENTICATION_RULE} 429 TOO_MANY_REQUESTS past 5 requests in 10 minutes per account.`,
  })
  @ApiOkResponse({ type: AccountDeletedResponseDto })
  @ApiBody({ type: DeleteAccountDto, required: false })
  @ApiUnauthorizedResponse({ description: 'Invalid or missing JWT token' })
  async deleteAccount(
    @Request() req: AuthenticatedRequest,
    @Body() body: DeleteAccountDto,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<{ success: boolean; message: string }> {
    const { userId } = req.user;
    const reason = body.reason ?? 'User requested account deletion';
    const ipAddress = req.ip ?? req.socket?.remoteAddress ?? 'unknown';
    const userAgent = req.get('User-Agent') ?? 'unknown';

    this.logger.log('Account self-deletion initiated', { userId });

    try {
      // 1. Re-authenticate, then soft-delete the user (sets status=DELETED,
      // appends audit log). Its revocation-version bump ends every session:
      // no access or refresh token issued before it is accepted again.
      await this.authService.closeOwnAccount(
        userId,
        { sessionId: req.user.sessionId, currentPassword: body.currentPassword },
        reason,
        { ipAddress, userAgent },
      );

      // 2. Clear auth cookies
      this.clearAuthCookies(res);

      this.logger.log('Account self-deletion completed', { userId });

      return { success: true, message: 'Account deleted successfully' };
    } catch (error) {
      if (error instanceof HttpException) {
        this.logger.warn('Account self-deletion refused', { userId, status: error.getStatus() });
        throw error;
      }

      this.logger.error('Account self-deletion failed', {
        userId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw new InternalServerErrorException(appError('ACCOUNT_DELETE_FAILED'));
    }
  }

  @Get('csrf-token')
  @Public()
  @HttpCode(HttpStatus.OK)
  getCsrfToken(@Response({ passthrough: true }) res: ExpressResponse) {
    const { token, expiresAt } = this.csrfService.generateToken();
    const isProduction = this.configService.get<string>('NODE_ENV') === 'production';

    // Signed double-submit (OWASP CSRF Cheat Sheet): the client gets the token
    // from this response body and echoes it in `x-csrf-token`; the guard
    // compares it with this cookie and verifies the HMAC. JS never needs to
    // read the cookie, so it is HttpOnly like every other web credential.
    res.cookie(COOKIE_NAMES.CSRF_TOKEN, token, {
      httpOnly: true,
      secure: isProduction,
      sameSite: isProduction ? 'strict' : 'lax',
      maxAge: 60 * 60 * 1000, // 1 hour
    });

    return {
      token,
      expiresAt,
      message: 'CSRF token generated successfully',
    };
  }

  @Post('check-password-strength')
  @Public()
  @HttpCode(HttpStatus.OK)
  checkPasswordStrength(
    @Body() body: { password: string; email?: string; firstName?: string; lastName?: string },
  ) {
    const result = this.passwordPolicyService.validatePassword(body.password, {
      email: body.email,
      firstName: body.firstName,
      lastName: body.lastName,
    });

    return {
      success: true,
      strength: {
        score: result.score,
        isValid: result.isValid,
        feedback: result.feedback,
        suggestions: result.suggestions,
        crackTime: result.crackTime,
      },
    };
  }

  @Get('password-policy')
  @Public()
  getPasswordPolicy() {
    const policy = this.passwordPolicyService.getPasswordPolicy();

    return {
      success: true,
      policy: {
        minLength: policy.minLength,
        requireUppercase: policy.requireUppercase,
        requireLowercase: policy.requireLowercase,
        requireNumbers: policy.requireNumbers,
        requireSpecialChars: policy.requireSpecialChars,
        specialCharacters: policy.specialCharacters,
        minScore: policy.minScore,
      },
    };
  }

  @Post('generate-password')
  @Public()
  // Anonymous, and every call runs a CSPRNG draw plus a zxcvbn analysis. Without
  // a limit it is a free CPU sink for any caller on the internet.
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 30, ttl: 60000 } }) // 30 per minute
  @HttpCode(HttpStatus.OK)
  generateSecurePassword(@Body() body: GeneratePasswordDto) {
    const length = body.length ?? 16;
    const password = this.passwordPolicyService.generateSecurePassword(length);

    return {
      success: true,
      password,
      strength: this.passwordPolicyService.validatePassword(password),
    };
  }

  @Post('force-password-change')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  async forcePasswordChange(
    @Request() req: AuthenticatedRequest,
    @Body() dto: ForcePasswordChangeDto,
  ) {
    const result = await this.authService.forcePasswordChange(req.user.userId, dto.newPassword, {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? 'unknown',
      userAgent: req.get('User-Agent') ?? 'unknown',
    });
    return {
      status: 'success',
      message: 'Password changed successfully',
      data: result,
    };
  }

  // ─── Two-step verification ──────────────────────────────────────────────────
  // Every code a user types goes through MfaChallengeService (verify,
  // verifyAccountCode, confirmSetup): the per-account limit (429
  // MFA_TEMPORARILY_LOCKED), the code, the used-code mark, then the action; a
  // backup code is spent only when the action goes through. Redis down: 503.
  // The secret, codes and QR are never logged.

  @Post('mfa/setup')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 600000 } }) // 5 per 10 minutes
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Start turning two-step verification on',
    description:
      'Re-authentication first: an account with a password sends it (400 CURRENT_PASSWORD_INCORRECT); one without (Google, Facebook, Apple) needs a sign-in less than ten minutes old (403 RECENT_SIGN_IN_REQUIRED: sign out and in again). 409 MFA_ALREADY_ENABLED when it is on. Stores a pending secret for ten minutes (a second setup replaces it); nothing is on until POST /auth/mfa/verify-setup.',
  })
  @ApiOkResponse({ type: MfaSetupResponseDto })
  @ApiBody({ type: MfaSetupDto, required: false })
  async setupMfa(
    @Request() req: AuthenticatedRequest,
    @Body() body: MfaSetupDto,
  ): Promise<MfaSetupResponseDto> {
    const setup = await this.mfaService.startSetup(
      req.user.userId,
      req.user.sessionId,
      body.currentPassword,
    );
    return setup;
  }

  @Post('mfa/verify-setup')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 600000 } }) // 10 per 10 minutes
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Confirm the setup with a first code: two-step verification is on',
    description:
      'Returns the ten backup codes, once. Every other session of the account is signed out (this one stays) and the owner is emailed; otherSessions says what happened (all-ended: an access token naming no session, or the sessions could not be listed, so this one was signed out too). 400 MFA_SETUP_NOT_FOUND: no setup pending, or started ten minutes ago or more, or replaced by a newer setup (start again). 400 VERIFICATION_CODE_INVALID: the code does not match the pending secret, or was used in the last 150 seconds (counted toward the per-account limit). 429 MFA_TEMPORARILY_LOCKED. 409 MFA_ALREADY_ENABLED.',
  })
  @ApiOkResponse({ type: MfaEnabledResponseDto })
  async verifyMfaSetup(
    @Request() req: AuthenticatedRequest,
    @Body() body: MfaConfirmSetupDto,
  ): Promise<MfaEnabledResponseDto> {
    const userId = req.user.userId;
    const backupCodes = await this.mfaChallenges.confirmSetup(userId, body.code);
    const otherSessions = await this.authService.afterMfaChange(
      userId,
      'enabled',
      req.user.sessionId,
      this.correlationIdOf(req),
    );
    return { backupCodes, otherSessions };
  }

  @Post('mfa/verify')
  @Public()
  @UseGuards(ThrottlerGuard)
  @Throttle({ default: { limit: 10, ttl: 300000 } })
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Complete a sign-in with the two-step code',
    description:
      'Takes the mfaToken a sign-in (password or Google) returned with requiresMFA, and a code from the authenticator app or a backup code. The challenge is single use, lives five minutes and takes five codes; a code that opened a session cannot open another. On success, sets the session cookies as a sign-in does, for as long as the password step asked (rememberMe). 400 VERIFICATION_SESSION_EXPIRED: sign in again. 400 VERIFICATION_CODE_INVALID: the same challenge takes another code. 429 MFA_TEMPORARILY_LOCKED: ten wrong codes on this account in 15 minutes; every code is refused until they end.',
  })
  @ApiOkResponse({ type: MfaVerifyResponseDto })
  async verifyMfa(
    @Body() body: MfaVerifyDto,
    @Request() req: ExpressRequest,
    @Response({ passthrough: true }) res: ExpressResponse,
  ): Promise<LoginResponse> {
    const requestInfo = {
      ipAddress: req.ip ?? req.socket?.remoteAddress ?? 'unknown',
      userAgent: req.get('User-Agent') ?? 'unknown',
    };

    // The session is issued inside the code step: when it is refused (the
    // account was locked meanwhile), the backup code that proved it is kept.
    const { userId, rememberMe, loginResponse, tokens } = await this.mfaChallenges.verify(
      body.mfaToken,
      body.code,
      async outcome => {
        const completed = await this.authService.completeMfaLogin(
          outcome.userId,
          requestInfo,
          outcome.rememberMe,
        );
        if (!completed.tokens) {
          throw new InternalServerErrorException(appError('INTERNAL_ERROR'));
        }
        return { ...outcome, loginResponse: completed, tokens: completed.tokens };
      },
    );

    this.setAuthCookies(res, tokens, rememberMe);
    this.rememberLanguage(userId, req);
    const session = await this.describeNewSession(tokens.refreshToken, requestInfo);

    return { ...loginResponse, ...session };
  }

  @Post('mfa/disable')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 600000 } }) // 5 per 10 minutes
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Turn two-step verification off',
    description:
      'Needs a code from the app or a backup code. Every other session of the account is signed out (this one stays) and the owner is emailed; otherSessions says what happened, as for verify-setup. 400 VERIFICATION_CODE_INVALID (wrong, or already used in the last 150 seconds), 400 MFA_NOT_ENABLED, 429 MFA_TEMPORARILY_LOCKED.',
  })
  @ApiOkResponse({ type: MfaDisabledResponseDto })
  async disableMfa(
    @Request() req: AuthenticatedRequest,
    @Body() body: MfaCodeDto,
  ): Promise<MfaDisabledResponseDto> {
    const userId = req.user.userId;
    const status = await this.mfaChallenges.verifyAccountCode(userId, body.code, async () => {
      const disabled = await this.mfaService.disable(userId);
      return disabled;
    });
    const otherSessions = await this.authService.afterMfaChange(
      userId,
      'disabled',
      req.user.sessionId,
      this.correlationIdOf(req),
    );
    return { ...status, otherSessions };
  }

  @Get('mfa/status')
  @UseGuards(JwtAuthGuard)
  @ApiOperation({ summary: 'Whether two-step verification is on, and backup codes left' })
  @ApiOkResponse({ type: MfaStatusResponseDto })
  async getMfaStatus(@Request() req: AuthenticatedRequest): Promise<MfaStatusResponseDto> {
    const status = await this.mfaService.getStatus(req.user.userId);
    return status;
  }

  @Post('mfa/backup-codes/regenerate')
  @UseGuards(JwtAuthGuard, ThrottlerGuard)
  @Throttle({ default: { limit: 5, ttl: 600000 } }) // 5 per 10 minutes
  @HttpCode(HttpStatus.OK)
  @ApiOperation({
    summary: 'Replace the backup codes',
    description:
      'Needs a code from the app or a backup code (spent). Returns ten new codes, once; the old ones stop working. The owner is emailed; no session is signed out. 400 VERIFICATION_CODE_INVALID (also when another renewal replaced the codes first), 400 MFA_NOT_ENABLED, 429 MFA_TEMPORARILY_LOCKED.',
  })
  @ApiOkResponse({ type: MfaBackupCodesResponseDto })
  async regenerateBackupCodes(
    @Request() req: AuthenticatedRequest,
    @Body() body: MfaCodeDto,
  ): Promise<MfaBackupCodesResponseDto> {
    const userId = req.user.userId;
    const backupCodes = await this.mfaChallenges.verifyAccountCode(userId, body.code, async () => {
      const codes = await this.mfaService.regenerateBackupCodes(userId);
      return codes;
    });
    await this.authService.afterMfaChange(
      userId,
      'backup-codes',
      req.user.sessionId,
      this.correlationIdOf(req),
    );
    return { backupCodes };
  }

  /**
   * ENTERPRISE-GRADE COOKIE SETTER
   *
   * Sets authentication cookies with MANDATORY security attributes:
   * ✓ HttpOnly - Prevents XSS cookie theft (CRITICAL)
   * ✓ Secure - HTTPS only in production (CRITICAL)
   * ✓ SameSite - Prevents CSRF attacks (CRITICAL)
   * ✓ Domain - Restricts cookie scope to prevent subdomain leakage (HIGH)
   * ✓ Path - Minimal scope to reduce attack surface
   *
   * Addresses audit findings in PRODUCTION_READINESS_AUDIT_REPORT.md:379-413
   *
   * @param res - Express response object
   * @param tokens - Access and refresh JWT tokens
   * @param sessionId - Optional session identifier
   */
  private setAuthCookies(
    res: ExpressResponse,
    tokens: { accessToken: string; refreshToken: string },
    rememberMe?: boolean,
  ) {
    const isProduction = this.configService.get<string>('NODE_ENV') === 'production';
    const domain = this.configService.get<string>('COOKIE_DOMAIN');

    try {
      // ✓ CRITICAL: Set access token with enterprise-grade security
      CookieSecurityUtil.setAccessTokenCookie(
        res,
        tokens.accessToken,
        isProduction,
        domain,
        // As long as the token it carries: JWT_EXPIRES_IN, read the way
        // TokenService signs it, not a restated 15 minutes.
        this.authService.accessTokenLifetimeSeconds() * 1000,
      );

      // ✓ CRITICAL: Set refresh token with maximum security
      // Cookie maxAge must be >= JWT lifetime so the browser doesn't discard
      // a still-valid token. Token is revocable server-side on logout/password-change.
      const refreshMaxAge =
        rememberMe === true
          ? 365 * 24 * 60 * 60 * 1000 // 365 days — matches JWT_REFRESH_REMEMBER_ME_EXPIRES_IN
          : 30 * 24 * 60 * 60 * 1000; // 30 days — matches default JWT_REFRESH_EXPIRES_IN
      CookieSecurityUtil.setRefreshTokenCookie(
        res,
        tokens.refreshToken,
        isProduction,
        domain,
        refreshMaxAge,
      );

      this.logger.log('Authentication cookies set with enterprise-grade security', {
        hasAccessToken: !!tokens.accessToken,
        hasRefreshToken: !!tokens.refreshToken,
        isProduction,
        domain: domain ?? 'current-domain-only',
        securityAttributes: {
          httpOnly: true,
          secure: isProduction,
          sameSite: 'lax',
        },
      });
    } catch (error) {
      this.logger.error('Failed to set secure cookies', {
        error: error instanceof Error ? error.message : 'Unknown error',
        isProduction,
        domain,
      });
      throw new InternalServerErrorException(appError('SESSION_SETUP_FAILED'));
    }
  }

  /**
   * What a sign-in response says about the session it opened. Its id is the
   * refresh-token family: the id GET /auth/sessions lists and
   * terminate-session accepts. It used to be the id of a Redis device record
   * that nothing else understood. The device is described as deviceInfoFrom
   * records it on the refresh token.
   */
  private async describeNewSession(
    refreshToken: string,
    requestInfo: { ipAddress: string; userAgent: string },
  ): Promise<Pick<LoginResponse, 'sessionId' | 'deviceInfo'>> {
    const session = await this.authService.readRefreshSession(refreshToken);
    const device = deviceInfoFrom(requestInfo);
    return {
      ...(session !== null ? { sessionId: session.sessionId } : {}),
      deviceInfo: {
        ...(device.platform ? { platform: device.platform } : {}),
        ...(device.browser ? { browser: device.browser } : {}),
      },
    };
  }

  /**
   * SECURE COOKIE CLEARER
   *
   * Clears authentication cookies during logout with proper security attributes.
   * IMPORTANT: Must use exact same path and domain as when cookies were set,
   * otherwise cookies will not be properly cleared.
   *
   * @param res - Express response object
   */
  private clearAuthCookies(res: ExpressResponse) {
    const isProduction = this.configService.get<string>('NODE_ENV') === 'production';
    const domain = this.configService.get<string>('COOKIE_DOMAIN');

    try {
      // ✓ Clear all authentication cookies using enterprise-grade utility
      CookieSecurityUtil.clearAuthCookies(res, isProduction, domain);

      // The session-id cookie is no longer set (the device records it named
      // are gone). Cleared still, so browsers that hold one from before drop it.
      const sessionOptions = CookieSecurityUtil.getSecureOptions(isProduction, domain, {
        maxAge: 0,
        path: '/',
      });
      res.clearCookie(COOKIE_NAMES.SESSION_ID, sessionOptions);

      this.logger.log('Authentication cookies cleared securely', {
        isProduction,
        domain: domain ?? 'current-domain-only',
      });
    } catch (error) {
      this.logger.error('Failed to clear cookies', {
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      // Don't throw error - logout should succeed even if cookie clearing fails
    }
  }
}
