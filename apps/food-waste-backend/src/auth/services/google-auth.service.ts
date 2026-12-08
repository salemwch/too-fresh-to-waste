import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { OAuth2Client, TokenPayload } from 'google-auth-library';

import { EstablishmentStatus, UserRole, UserStatus } from '@foodwaste/shared';
import {
  USER_REFERRAL_SUBMITTED_EVENT,
  UserReferralSubmittedEvent,
  UserRegisteredEvent,
} from 'src/common/events';
import { EventBusService } from 'src/common/services/event-bus/event-bus.service';
import { PhoneNumberService } from 'src/common/services/phone-number.service';
import { EmailService } from 'src/email/email.service';
import { isPublicRegistrationRole } from 'src/users/constants/public-registration-roles.constant';
import { UserDocument } from 'src/users/schemas/user.schema';
import { UsersService } from 'src/users/user.service';

import { AuthTokens, UserResponse } from '../auth.service';
import type { GoogleMerchantSignupDto } from '../DTO/google-merchant-signup.dto';

import { isKillSwitchOn, KillSwitch } from '../../app-config/feature-flags';
import { assertSignupOpen } from '../../app-config/signup-policy';

import {
  JWT_EXPIRES_IN_DEFAULT,
  parseTokenLifetimeSeconds,
  UNPARSEABLE_LIFETIME_SECONDS,
} from '../../config/token-lifetimes';
import { maskEmail } from '../../common/utils/mask-email';
import { sendWelcomeInBackground } from '../utils/account-emails';
import { deviceInfoFrom } from '../utils/device-info';
import { googleTokenFailure } from '../utils/google-token-failure';
import { signupPhoneE164 } from '../utils/signup-phone';

import { GoogleNonceService, noncesMatch } from './google-nonce.service';
import { type EstablishmentTarget, MerchantAccountService } from './merchant-account.service';
import { MfaChallengeService } from './mfa-challenge.service';
import { TokenService } from './token.service';

import { appError } from '../../common/errors';
/**
 * What a Google route answers: a session, or, for an account with two-step
 * verification on, a challenge for POST /auth/mfa/verify and no tokens.
 */
export type GoogleSignInResult =
  | { user: UserResponse; tokens: AuthTokens; requiresMFA?: undefined }
  | { user: UserResponse; requiresMFA: true; mfaToken: string };

/** Who Google says signed in, from a verified ID token. */
interface GoogleIdentity {
  googleId: string;
  email: string;
  firstName: string;
  lastName: string;
  picture?: string | undefined;
}

interface RequestInfo {
  ipAddress: string;
  userAgent: string;
}

/**
 * Whether a token must carry the server-issued nonce. `if-present`: the
 * mobile app's tokens have none and keep working; a token that has one is
 * held to it. `required`: the web merchant sign-up.
 */
type NoncePolicy = 'if-present' | 'required';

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
    private readonly nonceService: GoogleNonceService,
    private readonly merchantAccounts: MerchantAccountService,
    private readonly phoneNumberService: PhoneNumberService,
    private readonly mfaChallenges: MfaChallengeService,
  ) {
    const clientId = this.configService.get<string>('GOOGLE_CLIENT_ID');
    if (!clientId) {
      this.logger.error('GOOGLE_CLIENT_ID is not set — Google Sign-In will reject all tokens');
    }
    this.oauth2Client = new OAuth2Client(clientId);
  }

  /** A single-use nonce for a web Google sign-in (see GoogleNonceService). */
  async issueNonce(): Promise<string> {
    const nonce = await this.nonceService.issue();
    return nonce;
  }

  async signIn(
    idToken: string,
    requestInfo: RequestInfo,
    referralCode?: string,
    nonceCookie?: string,
    signInOnly = false,
  ): Promise<GoogleSignInResult> {
    // 0. FEATURE_GOOGLE_SIGN_IN off: refused before the token is even verified.
    this.assertGoogleSignInOn();

    // 1-2. Verify the token with Google, its nonce when it has one, its email.
    const identity = await this.verifyIdentity(idToken, nonceCookie, 'if-present');
    const { googleId, email } = identity;

    // 3. Resolve user via 4-case decision tree
    let user: UserDocument | null = await this.usersService.findByGoogleId(googleId);

    if (user) {
      this.assertNotStaff(user);
    } else {
      await this.assertGoogleAccountNotClosed(googleId);
      const existing = await this.usersService.findByEmail(email);

      if (existing) {
        if (existing.isEmailVerified) {
          this.assertNotStaff(existing);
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
          this.assertMaySignUp(signInOnly);
          assertSignupOpen(this.configService, 'google');
          user = await this.usersService.linkGoogleToSquattedAccount(
            existing._id.toString(),
            googleId,
          );
          this.welcome(user._id.toString());
        }
      } else {
        // Case 4: no account — create new
        this.assertMaySignUp(signInOnly);
        assertSignupOpen(this.configService, 'google');
        user = await this.usersService.createGoogleUser({
          googleId,
          email,
          firstName: identity.firstName,
          lastName: identity.lastName,
          ...(identity.picture ? { picture: identity.picture } : {}),
          ...(referralCode ? { referredByCode: referralCode } : {}),
        });

        // Loyalty account creation and referral handled by the loyalty listener
        await this.announceRegistered(user, referralCode);
        this.welcome(user._id.toString());
      }
    }
    // Case 1: found by googleId — fall through

    const result = await this.issueSession(user, requestInfo);
    return result;
  }

  /**
   * The web login page asks to sign in only: a business owner who never signed
   * up must not leave it holding a consumer account (Google could then never
   * be used for a merchant sign-up). Nothing is revealed: the verified ID
   * token already proves the caller owns the address.
   */
  private assertMaySignUp(signInOnly: boolean): void {
    if (signInOnly) {
      throw new NotFoundException(appError('GOOGLE_ACCOUNT_NOT_FOUND'));
    }
  }

  /**
   * A merchant signs up with Google and describes the business in the same
   * request. Every refusal comes before any write, in the agreed order
   * (`.claude/work/merchant-social-signup.md`, "Server order"); the user and
   * its PENDING establishment are then written in one transaction.
   */
  async merchantSignUp(
    dto: GoogleMerchantSignupDto,
    requestInfo: RequestInfo,
    nonceCookie?: string,
  ): Promise<GoogleSignInResult> {
    this.assertGoogleSignInOn();
    assertSignupOpen(this.configService, 'google');

    // The two input checks need no identity and run before the token is
    // verified: verifying consumes the single-use nonce, and a typo'd phone or
    // a taken place must be fixable without a second trip through Google.
    const phoneNumber = signupPhoneE164(this.phoneNumberService, dto.phoneNumber);
    // As POST /auth/register refuses it (UsersService.create): a number another
    // account verified is that account's.
    await this.usersService.assertNoVerifiedHolder(phoneNumber);
    await this.merchantAccounts.assertBusinessLocation(dto.businessInfo);

    const identity = await this.verifyIdentity(dto.idToken, nonceCookie, 'required');

    const linked = await this.usersService.findByGoogleId(identity.googleId);
    if (linked) {
      this.assertNotStaff(linked);
      throw new ConflictException(appError('GOOGLE_ACCOUNT_EXISTS'));
    }
    await this.assertGoogleAccountNotClosed(identity.googleId);

    const existing = await this.usersService.findByEmail(identity.email);
    if (existing) {
      this.assertNotStaff(existing);
    }
    const takeOver = existing ? await this.takeOverTarget(existing) : undefined;
    // A take-over keeps the referral code the email sign-up already named: it
    // went out with that sign-up's user.registered (loyalty credited it), so a
    // second code neither replaces it nor goes out on its own event.
    const referralCode =
      takeOver !== undefined && existing?.referredByCode ? undefined : dto.referralCode;

    const { user } = await this.merchantAccounts.commit(
      async session => {
        if (takeOver) {
          // Google proves who owns the address: the name is theirs, not what
          // the unverified registrant typed (the referral: see referralCode).
          const taken = await this.usersService.takeOverPendingMerchant(
            takeOver.userId,
            identity.googleId,
            {
              phoneNumber,
              firstName: identity.firstName,
              lastName: identity.lastName,
              ...(referralCode ? { referredByCode: referralCode } : {}),
            },
            session,
          );
          if (taken === null) {
            throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
          }
          return taken;
        }
        const created = await this.usersService.createGoogleMerchant(
          {
            googleId: identity.googleId,
            email: identity.email,
            firstName: identity.firstName,
            lastName: identity.lastName,
            ...(identity.picture ? { picture: identity.picture } : {}),
            ...(dto.referralCode ? { referredByCode: dto.referralCode } : {}),
            phoneNumber,
          },
          session,
        );
        return created;
      },
      { businessInfo: dto.businessInfo, contact: { email: identity.email, phoneNumber } },
      takeOver?.establishment,
    );

    this.logger.log('Merchant signed up with Google', {
      userId: user._id.toString(),
      email: maskEmail(user.email),
      takeOver: takeOver !== undefined,
    });
    // A take-over is the same never-used sign-up: its user.registered already
    // went out, so a referral code sent now goes on its own event.
    if (!takeOver) {
      await this.announceRegistered(user, dto.referralCode, phoneNumber);
    } else {
      // The take-over made the account ACTIVE, committed only now.
      await this.usersService.announceStatusWritten(user._id.toString());
      if (referralCode) {
        await this.announceReferral(user, referralCode, phoneNumber);
      }
    }

    const result = await this.issueSession(user, requestInfo);
    return result;
  }

  /** The welcome for a consumer account Google just made usable, once (`claimWelcomeEmail`). */
  private welcome(userId: string): void {
    sendWelcomeInBackground(
      { users: this.usersService, email: this.emailService, logger: this.logger },
      userId,
    );
  }

  private assertGoogleSignInOn(): void {
    if (!isKillSwitchOn(this.configService, KillSwitch.GOOGLE_SIGN_IN)) {
      throw new ForbiddenException(appError('GOOGLE_SIGN_IN_UNAVAILABLE'));
    }
  }

  /**
   * The account behind an email a merchant Google sign-up meets. Only a
   * merchant that registered by email, never verified it and is still PENDING
   * is taken over (Google proves the address), and only while it has at most
   * one establishment, still PENDING. Anything else is someone's account: 409,
   * nothing written. A locked account is refused here, with the answer
   * issueSession gives: found after the commit, it would leave the row taken
   * over with no session.
   */
  private async takeOverTarget(
    existing: UserDocument,
  ): Promise<{ userId: string; establishment: EstablishmentTarget }> {
    if (
      existing.isEmailVerified ||
      existing.role !== UserRole.MERCHANT ||
      existing.status !== UserStatus.PENDING
    ) {
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }
    this.assertNotLocked(existing);
    const userId = existing._id.toString();
    const establishments = await this.merchantAccounts.signupEstablishmentsOf(userId);
    // Two or more: which one this sign-up describes cannot be told.
    if (establishments.length > 1) {
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }
    const [establishment] = establishments;
    if (establishment === undefined) {
      return { userId, establishment: { kind: 'create' } };
    }
    if (establishment.status !== EstablishmentStatus.PENDING) {
      throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
    }
    return {
      userId,
      establishment: { kind: 'replace-pending', establishmentId: establishment._id },
    };
  }

  /**
   * Google's verdict on an ID token (signature, issuer, audience, expiry),
   * then its nonce, then its email. 401 on any failure; a nonce is consumed by
   * the first genuine token that presents it, accepted or not.
   */
  private async verifyIdentity(
    idToken: string,
    nonceCookie: string | undefined,
    policy: NoncePolicy,
  ): Promise<GoogleIdentity> {
    let googlePayload: TokenPayload | undefined;

    try {
      const ticket = await this.oauth2Client.verifyIdToken({
        idToken,
        audience: this.configService.get<string>('GOOGLE_CLIENT_ID') ?? '',
      });
      googlePayload = ticket.getPayload();
    } catch (err) {
      // The reason only: the library's message carries the token, or its
      // payload with the email and the nonce.
      this.logger.warn('Google token verification failed', { reason: googleTokenFailure(err) });
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }

    if (!googlePayload) {
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }

    if (policy === 'required' || googlePayload.nonce !== undefined) {
      await this.assertNonce(googlePayload.nonce, nonceCookie);
    } else if (nonceCookie !== undefined && nonceCookie !== '') {
      // A cookie nonce is good for one attempt, whatever the token carries.
      await this.nonceService.consume(nonceCookie);
    }

    // Explicit email_verified check
    if (!googlePayload.email_verified) {
      throw new UnauthorizedException(appError('GOOGLE_EMAIL_UNVERIFIED'));
    }
    if (!googlePayload.email) {
      throw new UnauthorizedException(appError('GOOGLE_EMAIL_MISSING'));
    }

    return {
      googleId: googlePayload.sub,
      email: googlePayload.email,
      firstName: googlePayload.given_name ?? '',
      lastName: googlePayload.family_name ?? '',
      picture: googlePayload.picture,
    };
  }

  /**
   * The token's nonce must be the one in this browser's `g_nonce` cookie
   * (constant-time comparison), and Redis must still hold it: consumed here,
   * so the same token and cookie never work twice.
   */
  private async assertNonce(claim: string | undefined, cookie: string | undefined): Promise<void> {
    if (cookie === undefined || cookie === '') {
      this.logger.warn('Google token refused: no nonce cookie');
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }
    // Burnt whatever happens next: a cookie nonce is good for one attempt.
    const live = await this.nonceService.consume(cookie);
    if (claim === undefined || !noncesMatch(claim, cookie)) {
      this.logger.warn('Google token refused: nonce does not match');
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }
    if (!live) {
      this.logger.warn('Google token refused: nonce expired or already used');
      throw new UnauthorizedException(appError('GOOGLE_TOKEN_INVALID'));
    }
  }

  private async announceRegistered(
    user: UserDocument,
    referralCode: string | undefined,
    phoneNumber?: string,
  ): Promise<void> {
    try {
      await this.eventBus.emit(
        'user.registered',
        new UserRegisteredEvent(
          user._id.toString(),
          user.email,
          user.role as string,
          new Date(),
          phoneNumber,
          referralCode,
        ),
      );
    } catch (eventError) {
      this.logger.error(
        `Failed to emit user registered event for Google user: ${(eventError as Error).message}`,
      );
    }
  }

  /**
   * The referral code a take-over brings, for the loyalty listener to process
   * as it does at registration. Never fails the sign-up.
   */
  private async announceReferral(
    user: UserDocument,
    referralCode: string,
    phoneNumber: string,
  ): Promise<void> {
    try {
      await this.eventBus.emit(
        USER_REFERRAL_SUBMITTED_EVENT,
        new UserReferralSubmittedEvent(
          user._id.toString(),
          user.email,
          user.role as string,
          referralCode,
          phoneNumber,
        ),
      );
    } catch (eventError) {
      this.logger.error('Failed to emit the referral of a merchant take-over', {
        userId: user._id.toString(),
        error: eventError instanceof Error ? eventError.message : String(eventError),
      });
    }
  }

  /**
   * The sign-in tail shared by every Google route: account state and lockout
   * (as the password sign-in checks them), then tokens, login history,
   * lastLoginAt and the audit entry.
   */
  private async issueSession(
    user: UserDocument,
    requestInfo: RequestInfo,
  ): Promise<GoogleSignInResult> {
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

    this.assertNotLocked(user);

    // Two-step verification on: a challenge, no tokens (the one gate, shared
    // with the password sign-in). The session comes from POST /auth/mfa/verify.
    const mfaToken = await this.mfaChallenges.challengeFor(user);
    if (mfaToken !== null) {
      return { user: this.toUserResponse(user), requiresMFA: true, mfaToken };
    }

    // Google sign-ins had only the entry the Redis device record wrote, and
    // never updated lastLoginAt; they now record what the password sign-in does.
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

  /**
   * Google sign-in is for customers and merchants (owner decision
   * 2026-11-09): staff sign in with their password, and two-step verification
   * when they turned it on. Refused once the verified token names the account,
   * before anything is linked, written or issued.
   */
  private assertNotStaff(user: UserDocument): void {
    if (!isPublicRegistrationRole(user.role)) {
      this.logger.warn('Refused Google sign-in of a staff account', {
        userId: user._id.toString(),
        role: user.role,
      });
      throw new ForbiddenException(appError('GOOGLE_SIGN_IN_STAFF'));
    }
  }

  /** 401 ACCOUNT_LOCKED while the account's lock runs, as the password sign-in answers. */
  private assertNotLocked(user: UserDocument): void {
    if (user.accountLockedUntil && user.accountLockedUntil > new Date()) {
      throw new UnauthorizedException(
        appError('ACCOUNT_LOCKED', undefined, {
          type: 'ACCOUNT_LOCKED',
          blockedUntil: user.accountLockedUntil,
        }),
      );
    }
  }

  /**
   * A closed account keeps its Google id for its 30-day restore window (the
   * anonymisation removes it), and the unique index keeps it from any other
   * account meanwhile. Google proved the caller owns it, so they are told it
   * is inactive, as the password sign-in tells the proven owner of an
   * inactive account: "exists" and "not found" would send them in a loop.
   */
  private async assertGoogleAccountNotClosed(googleId: string): Promise<void> {
    if (await this.usersService.isGoogleIdOnClosedAccount(googleId)) {
      throw new UnauthorizedException(
        appError('ACCOUNT_INACTIVE', undefined, { type: 'ACCOUNT_INACTIVE' }),
      );
    }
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
