import * as crypto from 'crypto';

import {
  Injectable,
  NotFoundException,
  ConflictException,
  Logger,
  BadRequestException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import * as argon2 from 'argon2';
import { ClientSession, FilterQuery, Model, Types } from 'mongoose';

import type { AppLocale } from '../common/i18n/request-locale';

import { PasswordHistoryService } from '../auth/services/password-history.service';
import { PasswordPolicyService } from '../auth/services/password-policy.service';
import {
  accessTokenSubjectPipeline,
  type AccessTokenSubject,
  type AccessTokenSubjectRow,
  toAccessTokenSubject,
} from '../auth/strategies/access-token-subject';
import {
  USER_AUDIT_LOG_MAX,
  USER_LOGIN_HISTORY_MAX,
  USER_LOCATION_HISTORY_MAX,
} from '../common/constants/document-limits.constant';
import { AdminUserDeletedEvent, AdminUserRestoredEvent } from '../common/events/admin-user.events';
import {
  USER_PASSWORD_CHANGED_EVENT,
  USER_STATUS_WRITTEN_EVENT,
  UserPasswordChangedEvent,
  UserStatusWrittenEvent,
} from '../common/events/user-status.events';
import { USER_EXCLUDED_FIELDS } from '../common/utils/query-optimization.util';
import { EventBusService } from '../common/services/event-bus/event-bus.service';
import { PhoneNumberService } from '../common/services/phone-number.service';
import { CryptoUtil } from '../common/utils/crypto.util';
import { maskEmail } from '../common/utils/mask-email';
import { isTransientTransactionError } from '../common/utils/mongo.utils';
import { RegexSecurityUtil } from '../common/utils/regex-security.util';
import { SmsNotificationService } from '../notifications/services/sms-notification.service';

import { UpdateUserDto } from './DTO/update-user.dto';
import { CreateUserData, IUsersService } from './interfaces/users-service.interface';
import { User, UserDocument, UserRole, UserStatus, IAuditLogDetails } from './schemas/user.schema';
import {
  ACCOUNT_RESTORE_WINDOW_MS,
  anonymizedAccountUpdate,
} from './utils/account-anonymization.util';

import { appError } from '../common/errors';
import { USER_PASSWORD_HASH_OPTIONS } from '../auth/utils/password-hash';
import type { ReauthAccount } from '../auth/utils/recent-authentication';
interface IPaginationMeta {
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

interface IAuditLogEntry {
  action: string;
  timestamp: Date;
  ipAddress: string;
  userAgent: string;
  details: IAuditLogDetails;
}

interface IPhoneVerificationResult {
  success: boolean;
  message: string;
  attemptsRemaining?: number;
}

/**
 * UsersService - Concrete implementation of IUsersService
 *
 * Implements enterprise-grade user management with:
 * - Interface-based dependency inversion
 * - Comprehensive audit logging
 * - GDPR-compliant soft delete
 * - Password history tracking
 * - Account lockout protection
 *
 * @implements {IUsersService}
 */
/**
 * Mongoose .select() exclusion strings for user queries.
 * Centralised here to avoid duplication across query methods.
 *
 * SENSITIVE_FIELDS  — always exclude (passwords, tokens, hashes)
 * INTERNAL_FIELDS   — exclude from client-facing responses (audit, security internals)
 * PROFILE_RESPONSE_FIELDS — SENSITIVE + INTERNAL (used by update/profile endpoints)
 */
const SENSITIVE_FIELDS = [
  '-password',
  '-emailVerificationToken',
  '-phoneVerificationCode',
  '-passwordResetToken',
].join(' ');

const INTERNAL_FIELDS = [
  '-auditLog',
  '-loginHistory',
  '-trustedDevices',
  '-securitySettings',
  '-failedLoginAttempts',
  '-tokenRevocationVersion',
  '-phoneVerificationAttempts',
  '-phoneVerificationExpires',
  '-deletedAt',
  '-isAnonymized',
].join(' ');

const PROFILE_RESPONSE_FIELDS = `${SENSITIVE_FIELDS} ${INTERNAL_FIELDS}`;

/**
 * The access-token subjects of `userIds` in one query (access-token-subject.ts).
 * A function of the model alone, so both lookups below share it and a test can
 * run them on a receiver that holds only `userModel`.
 */
async function loadAccessTokenSubjects(
  userModel: Model<UserDocument>,
  userIds: readonly string[],
): Promise<AccessTokenSubject[]> {
  if (userIds.length === 0) {
    return [];
  }
  const rows = await userModel
    .aggregate<AccessTokenSubjectRow>(accessTokenSubjectPipeline(userIds))
    .exec();
  return rows.map(toAccessTokenSubject);
}

/** A number's pending code: goes with its verification. */
const PHONE_CODE_FIELDS: Record<string, 1> = Object.freeze({
  phoneVerificationCode: 1,
  phoneVerificationExpires: 1,
  phoneVerificationAttempts: 1,
});

/** The account holding this number under ONE_VERIFIED_PHONE_INDEX: verified and not closed. */
const verifiedHolderOf = (normalizedPhone: string): Record<string, unknown> => ({
  phoneNumber: normalizedPhone,
  isPhoneVerified: true,
  deletedAt: null,
});

/** E11000 on the phone number, as opposed to the email. */
const isDuplicatePhone = (error: unknown): boolean => {
  const mongoError = error as { code?: number; keyPattern?: Record<string, unknown> };
  return mongoError.code === 11000 && mongoError.keyPattern?.['phoneNumber'] !== undefined;
};

/** A query run in the caller's transaction when there is one, as is otherwise. */
function inSession<Q extends { session(session: ClientSession): Q }>(
  query: Q,
  session: ClientSession | undefined,
): Q {
  return session ? query.session(session) : query;
}

/** What Google tells us about a person signing up with it. */
export interface GoogleUserData {
  googleId: string;
  email: string;
  firstName: string;
  lastName: string;
  picture?: string;
  referredByCode?: string;
}

/** An account as the two-step checks read it (UsersService.findMfaAccount). */
export interface MfaAccount {
  _id: unknown;
  email: string;
  password?: string | null;
  mfaSettings?: {
    isEnabled?: boolean;
    totpSecret?: string | null;
    pendingTotpSecret?: string | null;
    pendingTotpCreatedAt?: Date | null;
    backupCodes?: string[];
    /**
     * The methods the flow before 2026-11 wrote: an account it turned on keeps
     * its secret only in the active TOTP method (read by `totpSecretOf`).
     */
    methods?: Array<{ type?: string; isActive?: boolean; secret?: string | null }> | null;
  } | null;
}

/** What a Google take-over of an unverified merchant writes besides the link itself. */
type TakeOverProfile = Pick<User, 'phoneNumber' | 'firstName' | 'lastName'> &
  Partial<Pick<User, 'referredByCode'>>;

@Injectable()
export class UsersService implements IUsersService {
  private readonly logger = new Logger(UsersService.name);
  private readonly PHONE_VERIFICATION_CODE_EXPIRY = 10 * 60 * 1000; // 10 minutes
  private readonly MAX_VERIFICATION_ATTEMPTS = 5;
  private readonly VERIFICATION_RATE_LIMIT = 5; // Max 5 requests per hour

  constructor(
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly passwordPolicyService: PasswordPolicyService,
    private readonly phoneNumberService: PhoneNumberService,
    private readonly smsNotificationService: SmsNotificationService,
    private readonly passwordHistoryService: PasswordHistoryService,
    private readonly eventBus: EventBusService,
    private readonly regexSecurityUtil: RegexSecurityUtil,
  ) {}

  // ========================================================================
  // Private helpers
  // ========================================================================

  /**
   * Detect and clean up invalid empty GeoJSON coordinates.
   *
   * MongoDB 2dsphere index crashes with:
   *   "Can't extract geo keys … Point must only contain numeric elements"
   * when `address.coordinates = { type: "Point", coordinates: [] }` or
   * when `address.coordinates = { type: "Point" }` (missing coordinates array).
   *
   * Call this before any `findByIdAndUpdate` that could trigger index
   * validation. If empty coords are found, it merges `$unset` into the
   * provided update ops so the cleanup is atomic with the write.
   *
   * @param userId - The user document to check
   * @param updateOps - The MongoDB update operations object (mutated in place)
   * @returns true if empty coords were found and $unset was added
   */
  private async sanitizeEmptyGeoCoordinates(
    userId: string,
    updateOps: Record<string, unknown>,
  ): Promise<boolean> {
    const existing = await this.userModel
      .findById(userId)
      .select('address.coordinates')
      .lean()
      .exec();

    // Cast to unknown[] — schema types coords as [Number, Number] but
    // at runtime it can be [] (the exact case we're guarding against).
    const geoObj = existing?.address?.coordinates;
    if (!geoObj) {
      return false; // No coordinates sub-document at all — nothing to clean
    }

    const coords = geoObj.coordinates as unknown[] | undefined;
    // Invalid if: coords missing entirely OR empty array (both break 2dsphere)
    if (Array.isArray(coords) && coords.length === 2) {
      return false; // Valid GeoJSON Point — no cleanup needed
    }

    // Merge $unset atomically into the existing update
    const unset = (updateOps['$unset'] as Record<string, unknown>) ?? {};
    unset['address.coordinates'] = 1;
    updateOps['$unset'] = unset;

    this.logger.warn(
      `Sanitizing empty address.coordinates for user ${userId} (prevents 2dsphere index error)`,
    );
    return true;
  }

  // ========================================================================
  // Public API
  // ========================================================================

  /**
   * Stores the language the user's app is in (User.preferences.language), which
   * decides the language of their emails. Called at sign-in and token refresh
   * with the request's Accept-Language; writes only when it changed, so the
   * common case is one indexed read. A malformed id is ignored.
   */
  async rememberLanguage(userId: string, language: AppLocale): Promise<void> {
    if (!Types.ObjectId.isValid(userId)) {
      return;
    }
    await this.userModel
      .updateOne(
        { _id: new Types.ObjectId(userId), 'preferences.language': { $ne: language } },
        { $set: { 'preferences.language': language } },
      )
      .exec();
  }

  /**
   * `session`: the caller's transaction (a merchant sign-up writes the user and
   * its establishment together). Its transient errors are rethrown untouched,
   * so `withTransaction` can retry them.
   */
  async create(
    createUserDto: CreateUserData,
    auditData?: { ipAddress: string; userAgent: string },
    session?: ClientSession,
  ): Promise<UserDocument> {
    // 1. Input validation for required fields
    if (!createUserDto?.email || createUserDto.email.trim() === '') {
      throw new BadRequestException(appError('EMAIL_REQUIRED'));
    }
    if (!createUserDto?.password || createUserDto.password.trim() === '') {
      throw new BadRequestException(appError('PASSWORD_REQUIRED'));
    }
    if (createUserDto?.role !== UserRole.MERCHANT) {
      if (!createUserDto?.firstName || createUserDto.firstName.trim() === '') {
        throw new BadRequestException(appError('FIRST_NAME_REQUIRED'));
      }
      // No last-name check: mobile sign-up asks for the first name only, and
      // RegisterDto validates a last name only when one is sent
      // (.claude/work/signup-first-name-only.md).
    }

    try {
      // 2. Normalize email to lowercase for consistency
      const normalizedEmail = createUserDto.email.trim().toLowerCase();

      // 3. Normalize phone number to E.164 format if provided
      let normalizedPhone: string | undefined;
      if (createUserDto.phoneNumber) {
        // Store in E.164 format for consistency
        normalizedPhone = this.e164Of(createUserDto.phoneNumber);

        this.logger.log(
          `Phone number normalized: ${createUserDto.phoneNumber} -> ${normalizedPhone}`,
        );
      }

      // 4. Validate password strength using PasswordPolicyService
      // Get validation result for audit logging
      const passwordValidation = this.passwordPolicyService.validatePassword(
        createUserDto.password,
        {
          email: normalizedEmail,
          firstName: createUserDto.firstName,
          lastName: createUserDto.lastName,
        },
      );

      // Throw if password is invalid
      if (!passwordValidation.isValid) {
        throw new BadRequestException(appError('PASSWORD_POLICY'));
      }

      // 5. Check for existing user with normalized email OR phone number
      const [existingEmailUser, existingPhoneUser] = await Promise.all([
        inSession(this.userModel.findOne({ email: normalizedEmail, deletedAt: null }), session),
        // Only a verified live holder: an unverified number may repeat.
        normalizedPhone
          ? inSession(this.userModel.findOne(verifiedHolderOf(normalizedPhone)), session)
          : null,
      ]);

      if (existingEmailUser) {
        throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
      }

      if (existingPhoneUser) {
        throw new ConflictException(appError('PHONE_ALREADY_REGISTERED'));
      }

      // 6. Hash password with argon2
      const hashedPassword = await argon2.hash(createUserDto.password, USER_PASSWORD_HASH_OPTIONS);

      // 7. Initialize privacy settings with default values
      const defaultPrivacySettings = {
        tunisianCompliance: {
          dataProcessingConsent: false,
          locationTrackingConsent: false,
          communicationConsent: false,
        },
        internationalCompliance: {
          marketingOptIn: false,
          analyticsOptIn: false,
          thirdPartySharing: false,
          profilingOptIn: false,
          cookiesConsent: false,
          gdprConsentGiven: false,
          ccpaOptOutRequested: false,
        },
        consentRecords: [],
        dataSubjectRights: {
          dataPortabilityRequested: false,
          deletionRequested: false,
          restrictionRequested: false,
          objectionRequested: false,
          pendingRequests: [],
        },
      };

      // 8. Initialize security settings
      const defaultSecuritySettings = {
        passwordStrength: {
          score: passwordValidation.score,
          feedback: passwordValidation.feedback,
          lastChecked: new Date(),
        },
        securityQuestions: [],
        passwordHistory: [hashedPassword], // Initialize with current password
        lastPasswordChange: new Date(),
        loginNotifications: true,
        suspiciousActivityNotifications: true,
      };

      // 9. Create user with explicit status, normalized email and phone
      // Hash the verification token so plaintext is never stored in DB
      const hashedVerificationToken = createUserDto.emailVerificationToken
        ? CryptoUtil.hashToken(createUserDto.emailVerificationToken)
        : undefined;

      const user = new this.userModel({
        ...createUserDto,
        email: normalizedEmail, // Use normalized email
        phoneNumber: normalizedPhone, // Use normalized E.164 phone number
        password: hashedPassword,
        emailVerificationToken: hashedVerificationToken,
        status: UserStatus.PENDING, // Explicit status for email verification
        isEmailVerified: false, // Explicit email verification status
        isPhoneVerified: false, // Phone not verified until verification flow completed
        privacySettings: defaultPrivacySettings,
        // The language the app was in at sign-up, so the very first email
        // (verification) is already in it. Other preferences keep their defaults.
        ...(createUserDto.language !== undefined
          ? { preferences: { language: createUserDto.language } }
          : {}),
        securitySettings: defaultSecuritySettings,
        failedLoginAttempts: 0,
        loginHistory: [],
        auditLog: auditData
          ? [
              {
                action: 'USER_CREATED',
                timestamp: new Date(),
                ipAddress: auditData.ipAddress,
                userAgent: auditData.userAgent,
                details: {
                  registrationMethod: 'standard',
                  passwordStrength: passwordValidation.score,
                  emailNormalized: true,
                  phoneNormalized: !!normalizedPhone,
                  phoneFormat: normalizedPhone ? 'E.164' : undefined,
                },
              },
            ]
          : [],
      });

      // 10. Save user (database unique constraint handles race condition)
      const savedUser = await (session ? user.save({ session }) : user.save());
      this.logger.log(
        `User created successfully: ${maskEmail(savedUser.email)} (password strength: ${passwordValidation.score})`,
      );

      return savedUser;
    } catch (error: unknown) {
      // A write conflict inside the caller's transaction: withTransaction
      // retries it, which a translated error would prevent.
      if (session && isTransientTransactionError(error)) {
        throw error;
      }
      // Handle mongoose duplicate key error (race condition safety)
      const mongoError = error as { code?: number; keyPattern?: Record<string, unknown> };
      if (mongoError.code === 11000) {
        if (
          mongoError.keyPattern?.['email'] !== null &&
          mongoError.keyPattern?.['email'] !== undefined
        ) {
          throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
        }
        // No phone case: a new account is unverified, so one_verified_phone
        // cannot refuse it; a verified holder was already refused above.
        throw new ConflictException(appError('USER_ALREADY_EXISTS'));
      }

      // Ensure no sensitive data is leaked in error messages
      if (error instanceof ConflictException || error instanceof BadRequestException) {
        // Re-throw validation and conflict errors as-is (they're safe)
        throw error;
      }

      // For other errors, log the full error but throw a sanitized version
      this.logger.error(
        `User creation failed for email: ${maskEmail(createUserDto.email)}`,
        (error instanceof Error ? error.stack : undefined) ?? 'No stack trace available',
      );
      throw new BadRequestException(appError('ACCOUNT_CREATE_FAILED'));
    }
  }
  async findAll(
    page = 1,
    limit = 10,
    includeDeleted = false,
  ): Promise<{ users: User[]; total: number; pagination: IPaginationMeta }> {
    const skip = (page - 1) * limit;

    // Build query to exclude soft deleted users by default
    const query = includeDeleted ? {} : { deletedAt: null };

    const [users, total] = await Promise.all([
      this.userModel
        .find(query)
        .select(
          '-password -emailVerificationToken -phoneVerificationCode -passwordResetToken -privacySettings.consentRecords -auditLog',
        )
        .skip(skip)
        .limit(limit)
        .sort({ createdAt: -1 })
        .lean() // ✅ OPTIMIZATION: 50% memory reduction, 10-15% faster
        .exec(),
      this.userModel.countDocuments(query),
    ]);

    return {
      users: users as User[],
      total,
      pagination: {
        page,
        limit,
        totalPages: Math.ceil(total / limit),
        hasNext: page < Math.ceil(total / limit),
        hasPrev: page > 1,
      },
    };
  }
  async findOne(id: string, includeDeleted = false): Promise<User> {
    const query = includeDeleted ? { _id: id } : { _id: id, deletedAt: null };

    const user = await this.userModel
      .findOne(query)
      .select(
        '-password -emailVerificationToken -phoneVerificationCode -passwordResetToken -privacySettings.consentRecords -auditLog',
      )
      .lean() // ✅ OPTIMIZATION: Read-only operation, use lean()
      .exec();

    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    return user as User;
  }
  async findOneWithTokens(id: string): Promise<User> {
    const user = await this.userModel.findById(id).select(USER_EXCLUDED_FIELDS).exec();

    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    return user;
  }

  /**
   * The account an access token names, with only the fields its per-request
   * check reads (see access-token-subject.ts). Soft-deleted accounts are not
   * found. A location manager's assignment is resolved in the same query: it
   * counts only while its point is open and in their company
   * (`toAccessTokenSubject`).
   */
  async findAccessTokenSubject(userId: string): Promise<AccessTokenSubject | null> {
    const [subject] = await loadAccessTokenSubjects(this.userModel, [userId]);
    return subject ?? null;
  }

  /**
   * Several access-token subjects in one query, for re-checking every open
   * WebSocket at once. Same fields, same soft-delete rule and same assignment
   * rule as findAccessTokenSubject; a missing id is simply absent from the
   * result.
   */
  async findAccessTokenSubjects(userIds: readonly string[]): Promise<AccessTokenSubject[]> {
    const subjects = await loadAccessTokenSubjects(this.userModel, userIds);
    return subjects;
  }

  async findByEmail(email: string): Promise<UserDocument | null> {
    // Normalize email to lowercase for case-insensitive matching
    // This matches the normalization done in create() method
    const normalizedEmail = email.trim().toLowerCase();

    // Exclude soft-deleted users to prevent false positives
    const user = await this.userModel
      .findOne({
        email: normalizedEmail,
        deletedAt: null,
      })
      .exec();
    return user;
  }

  async findByEmailVerificationToken(token: string, email?: string): Promise<UserDocument | null> {
    const tokenHash = CryptoUtil.hashToken(token);

    const query: Record<string, unknown> = {
      emailVerificationToken: tokenHash,
      isEmailVerified: false,
      deletedAt: null,
      emailVerificationExpires: { $gt: new Date() },
    };

    // Optional email binding: if provided (e.g., legacy mobile POST), enforce it
    // to prevent cross-account token misuse. Not required because hashToken is
    // cryptographically unique and already uniquely identifies the user.
    if (email) {
      query['email'] = email.trim().toLowerCase();
    }

    const user = await this.userModel.findOne(query).exec();
    return user;
  }

  async findByPasswordResetToken(token: string, email?: string): Promise<UserDocument | null> {
    const tokenHash = CryptoUtil.hashToken(token);

    const query: Record<string, unknown> = {
      passwordResetToken: tokenHash,
      passwordResetExpires: { $gt: new Date() },
      deletedAt: null,
    };

    // Optional email binding for defense-in-depth when caller provides it
    if (email) {
      query['email'] = email.trim().toLowerCase();
    }

    const user = await this.userModel.findOne(query).exec();
    return user;
  }

  /**
   * Marks the email verified and returns the account status afterwards, or
   * `null` when nothing was written: the email was already verified, or the
   * link `token` was used or replaced since it was read.
   *
   * One conditional write, so a link is single use under concurrency: of two
   * requests that both read it, only the first write matches. `token` is the
   * raw link token; omitted only for an account created by server-side code
   * that never mailed one (tests, bootstrap), where the unverified filter is
   * the guard.
   *
   * Only PENDING becomes ACTIVE: a suspended or blocked account that had not
   * verified yet is verified but keeps its status. `$unset` (pipeline stage),
   * not `field: undefined`: Mongoose drops undefined keys, which left the used
   * token stored.
   */
  async verifyEmail(userId: string, token?: string): Promise<UserStatus | null> {
    const updated = await this.userModel
      .findOneAndUpdate(
        {
          _id: new Types.ObjectId(userId),
          isEmailVerified: false,
          ...(token !== undefined ? { emailVerificationToken: CryptoUtil.hashToken(token) } : {}),
        },
        [
          {
            $set: {
              isEmailVerified: true,
              status: {
                $cond: [{ $eq: ['$status', UserStatus.PENDING] }, UserStatus.ACTIVE, '$status'],
              },
            },
          },
          { $unset: ['emailVerificationToken', 'emailVerificationExpires'] },
        ],
        { new: true, projection: { status: 1 } },
      )
      .lean<{ status: UserStatus }>()
      .exec();
    if (updated) {
      await this.announceStatusWritten(userId);
    }
    return updated?.status ?? null;
  }

  async updateEmailVerificationToken(userId: string, token: string, expires: Date): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      emailVerificationToken: CryptoUtil.hashToken(token),
      emailVerificationExpires: expires,
    });
  }

  /**
   * Send phone verification code via SMS
   * Generates a 6-digit code, hashes it, stores in database, and sends via SMS
   * Includes rate limiting and audit logging
   */
  async sendPhoneVerificationCode(
    userId: string,
    phoneNumber: string,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<IPhoneVerificationResult> {
    // 0. SMS off - refuse before touching anything.
    //
    // Above every step below on purpose. Letting it run would hash a code,
    // write it to the user document, and burn one of the five hourly
    // rate-limit slots, all for an SMS that cannot leave the building - then
    // fail at step 10 with "Failed to send verification code. Please try
    // again.", which invites the retry that spends the next slot.
    if (!this.smsNotificationService.isSmsEnabled()) {
      this.logger.warn('Phone verification requested while SMS is disabled', { userId });
      throw new ServiceUnavailableException(appError('PHONE_VERIFICATION_UNAVAILABLE'));
    }

    try {
      // 1. Find user
      const user = await this.userModel.findById(userId);
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      // 2. Normalize and validate phone number
      const normalizedPhone = this.e164Of(phoneNumber);

      // 3. Check if phone is already verified, in whatever format it was typed
      if (user.isPhoneVerified && user.phoneNumber === normalizedPhone) {
        return {
          success: false,
          message: 'Phone number is already verified',
        };
      }

      // 4. Rate limiting: Check recent verification attempts
      const recentAttempts =
        user.auditLog?.filter(
          log =>
            log.action === 'PHONE_VERIFICATION_SENT' &&
            log.timestamp > new Date(Date.now() - 60 * 60 * 1000), // Last hour
        ) ?? [];

      if (recentAttempts.length >= this.VERIFICATION_RATE_LIMIT) {
        this.logger.warn(`Phone verification rate limit exceeded for user ${userId}`);
        return {
          success: false,
          message: 'Too many verification attempts. Please try again later.',
          attemptsRemaining: 0,
        };
      }

      // 5. Only another account's verified number blocks this; checked for the
      // stored number too, as someone may have verified it since it was typed.
      await this.assertNoVerifiedHolder(normalizedPhone, userId);

      // 6. Generate secure 6-digit verification code
      const verificationCode = this.generateVerificationCode();

      // 7. Hash the verification code with argon2
      const hashedCode = await argon2.hash(verificationCode, {
        type: argon2.argon2id,
        memoryCost: 2 ** 16,
        timeCost: 3,
        parallelism: 1,
      });

      // 8. Calculate expiration time
      const codeExpiresAt = new Date(Date.now() + this.PHONE_VERIFICATION_CODE_EXPIRY);

      // 9. Store hashed code and expiration in database. Never verified here:
      // step 3 returned for the verified number, so this is another number, or
      // one still unconfirmed.
      await this.userModel.findByIdAndUpdate(userId, {
        phoneNumber: normalizedPhone,
        isPhoneVerified: false,
        phoneVerificationCode: hashedCode,
        phoneVerificationExpires: codeExpiresAt,
        phoneVerificationAttempts: 0, // Reset attempts on new code
        ...(auditData
          ? {
              $push: {
                auditLog: {
                  $each: [
                    {
                      action: 'PHONE_VERIFICATION_SENT',
                      timestamp: new Date(),
                      ipAddress: auditData.ipAddress,
                      userAgent: auditData.userAgent,
                      details: {
                        phoneNumberMasked: this.maskPhoneNumber(normalizedPhone),
                        expiresAt: codeExpiresAt,
                        attemptsRemaining: this.VERIFICATION_RATE_LIMIT - recentAttempts.length - 1,
                      },
                    },
                  ],
                  $slice: -USER_AUDIT_LOG_MAX,
                },
              },
            }
          : {}),
      });

      // 10. Send verification code via SMS
      const smsResult = await this.smsNotificationService.sendVerificationCode(
        normalizedPhone,
        verificationCode,
      );

      if (!smsResult.success) {
        this.logger.error(
          `Failed to send verification SMS to ${this.maskPhoneNumber(normalizedPhone)}`,
          {
            error: smsResult.error,
          },
        );
        throw new BadRequestException(appError('VERIFICATION_SEND_FAILED'));
      }

      this.logger.log(
        `Phone verification code sent to ${this.maskPhoneNumber(normalizedPhone)} for user ${userId}`,
      );

      return {
        success: true,
        message: 'Verification code sent successfully. Please check your phone.',
        attemptsRemaining: this.VERIFICATION_RATE_LIMIT - recentAttempts.length - 1,
      };
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        throw error;
      }

      this.logger.error(`Failed to send phone verification code for user ${userId}`, {
        error: (error as Error).message,
        stack: (error as Error).stack,
      });
      throw new BadRequestException(appError('VERIFICATION_SEND_FAILED'));
    }
  }

  /**
   * Verify phone number with provided code
   * Validates code against stored hash with timing-safe comparison
   * Includes attempt limiting and audit logging
   */
  async verifyPhoneCode(
    userId: string,
    phoneNumber: string,
    code: string,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<IPhoneVerificationResult> {
    try {
      // 1. Find user
      const user = await this.userModel.findById(userId);
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      // 2. Check if phone is already verified, in whatever format it was typed
      const normalizedPhone = this.e164Of(phoneNumber);
      if (user.isPhoneVerified && user.phoneNumber === normalizedPhone) {
        return {
          success: false,
          message: 'Phone number is already verified',
        };
      }

      // 3. Validate that phone number matches
      if (user.phoneNumber !== normalizedPhone) {
        throw new BadRequestException(appError('PHONE_MISMATCH'));
      }

      // 4. Check if verification code exists
      if (!user.phoneVerificationCode) {
        throw new BadRequestException(appError('VERIFICATION_CODE_MISSING'));
      }

      // 5. Check if code has expired
      const phoneVerificationExpires = user.phoneVerificationExpires;
      if (!phoneVerificationExpires || phoneVerificationExpires < new Date()) {
        await this.userModel.findByIdAndUpdate(userId, {
          $set: { phoneVerificationAttempts: 0 },
          $unset: { phoneVerificationCode: 1, phoneVerificationExpires: 1 },
        });

        throw new BadRequestException(appError('VERIFICATION_CODE_EXPIRED'));
      }

      // 6. Check verification attempts
      const attempts = user.phoneVerificationAttempts ?? 0;
      if (attempts >= this.MAX_VERIFICATION_ATTEMPTS) {
        // The code is removed, not only the counter reset: leaving it stored
        // gave another five guesses at the same code after every lockout.
        await this.userModel.findByIdAndUpdate(userId, {
          $set: { phoneVerificationAttempts: 0 },
          $unset: { phoneVerificationCode: 1, phoneVerificationExpires: 1 },
          ...(auditData
            ? {
                $push: {
                  auditLog: {
                    $each: [
                      {
                        action: 'PHONE_VERIFICATION_MAX_ATTEMPTS',
                        timestamp: new Date(),
                        ipAddress: auditData.ipAddress,
                        userAgent: auditData.userAgent,
                        details: {
                          phoneNumberMasked: this.maskPhoneNumber(normalizedPhone),
                          attempts,
                        },
                      },
                    ],
                    $slice: -USER_AUDIT_LOG_MAX,
                  },
                },
              }
            : {}),
        });

        throw new BadRequestException(appError('VERIFICATION_ATTEMPTS_EXCEEDED'));
      }

      // 7. Verify code using timing-safe comparison (argon2.verify)
      const isCodeValid = await argon2.verify(user.phoneVerificationCode, code);

      // 8. Increment attempt counter
      await this.userModel.findByIdAndUpdate(userId, {
        $inc: { phoneVerificationAttempts: 1 },
      });

      if (!isCodeValid) {
        const remainingAttempts = this.MAX_VERIFICATION_ATTEMPTS - attempts - 1;

        await this.addAuditLog(
          userId,
          'PHONE_VERIFICATION_FAILED',
          auditData?.ipAddress ?? 'unknown',
          auditData?.userAgent ?? 'unknown',
          {
            phoneNumberMasked: this.maskPhoneNumber(normalizedPhone),
            attemptsRemaining: remainingAttempts,
          },
        );

        return {
          success: false,
          message: 'Invalid verification code',
          attemptsRemaining: remainingAttempts,
        };
      }

      // 9. Code is valid - mark phone as verified, unless another account got
      // there first. That read only gives the answer early: of two at once, the
      // unique index lets one in. The write holds only if the number is still
      // the one this code was sent to.
      await this.assertNoVerifiedHolder(normalizedPhone, userId);
      const verified = await this.userModel.findOneAndUpdate(
        { _id: userId, phoneNumber: normalizedPhone },
        {
          $set: { isPhoneVerified: true, phoneVerificationAttempts: 0 },
          $unset: { phoneVerificationCode: 1, phoneVerificationExpires: 1 },
          ...(auditData
            ? {
                $push: {
                  auditLog: {
                    $each: [
                      {
                        action: 'PHONE_VERIFIED',
                        timestamp: new Date(),
                        ipAddress: auditData.ipAddress,
                        userAgent: auditData.userAgent,
                        details: {
                          phoneNumberMasked: this.maskPhoneNumber(normalizedPhone),
                          method: 'sms_code',
                        },
                      },
                    ],
                    $slice: -USER_AUDIT_LOG_MAX,
                  },
                },
              }
            : {}),
        },
        { projection: { _id: 1 } },
      );
      if (!verified) {
        throw new BadRequestException(appError('PHONE_MISMATCH'));
      }

      this.logger.log(
        `Phone number verified successfully for user ${userId}: ${this.maskPhoneNumber(normalizedPhone)}`,
      );

      return {
        success: true,
        message: 'Phone number verified successfully',
      };
    } catch (error) {
      if (isDuplicatePhone(error)) {
        throw new ConflictException(appError('PHONE_ALREADY_REGISTERED'));
      }
      if (
        error instanceof BadRequestException ||
        error instanceof NotFoundException ||
        error instanceof ConflictException
      ) {
        throw error;
      }

      this.logger.error(`Failed to verify phone code for user ${userId}`, {
        error: (error as Error).message,
        stack: (error as Error).stack,
      });
      throw new BadRequestException(appError('PHONE_VERIFICATION_UNAVAILABLE'));
    }
  }

  /**
   * Resend phone verification code
   * Wrapper around sendPhoneVerificationCode with additional logging
   */
  async resendPhoneVerificationCode(
    userId: string,
    phoneNumber: string,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<IPhoneVerificationResult> {
    this.logger.log(`Resending phone verification code for user ${userId}`);
    const result = await this.sendPhoneVerificationCode(userId, phoneNumber, auditData);
    return result;
  }

  /**
   * Generate a secure random 6-digit verification code
   * @private
   */
  private generateVerificationCode(): string {
    // Generate cryptographically secure random 6-digit code
    const code = crypto.randomInt(100000, 999999).toString();
    return code;
  }

  /**
   * Mask phone number for secure logging
   * Shows only last 4 digits
   * @private
   */
  private maskPhoneNumber(phoneNumber?: string): string {
    if (!phoneNumber || phoneNumber.length < 4) {
      return '****';
    }
    const lastFour = phoneNumber.slice(-4);
    return '*'.repeat(phoneNumber.length - 4) + lastFour;
  }

  async setPasswordResetToken(userId: string, token: string, expires: Date): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      passwordResetToken: CryptoUtil.hashToken(token), // Store hashed — raw token stays in email link only
      passwordResetExpires: expires,
    });
  }

  async updatePassword(
    userId: string,
    newPassword: string,
    currentPassword?: string,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<void> {
    const user = await this.userModel.findById(userId).select('+password +securitySettings');
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    if (!user.password) {
      throw new BadRequestException(appError('PASSWORD_OAUTH_ACCOUNT'));
    }

    if (currentPassword) {
      const isValid = await argon2.verify(user.password, currentPassword);
      if (!isValid) {
        throw new BadRequestException(appError('CURRENT_PASSWORD_INCORRECT'));
      }
    }

    // 2. Check password history to prevent reuse
    const currentHistory = user.securitySettings?.passwordHistory ?? [];
    await this.passwordHistoryService.validatePasswordHistory(newPassword, currentHistory);

    // 3. Hash new password using Argon2id with OWASP recommended parameters
    const hashedPassword = await argon2.hash(newPassword, USER_PASSWORD_HASH_OPTIONS);

    // 4. Add current password to history before updating
    const updatedHistory = this.passwordHistoryService.addToHistory(user.password, currentHistory);

    // 5. Build update object - only include $push if auditData is provided
    //
    // The cleared fields MUST go through $unset. Mongoose deletes any key whose
    // value is `undefined` before the update leaves the process
    // (lib/helpers/query/castUpdate.js), so `passwordResetToken: undefined`
    // silently did nothing: the reset token survived its own use and stayed
    // valid for the rest of its one-hour window, making reset links replayable.
    // `accountLockedUntil` had the same problem — a locked account could not be
    // freed by resetting its password even though failedLoginAttempts (0, not
    // undefined, so it did apply) was being cleared right beside it.
    const changedAt = new Date();
    const updateObj: Record<string, unknown> = {
      $set: {
        password: hashedPassword,
        failedLoginAttempts: 0, // Reset failed attempts on password change
        'securitySettings.lastPasswordChange': changedAt,
        'securitySettings.passwordHistory': updatedHistory,
      },
      $unset: {
        passwordResetToken: 1,
        passwordResetExpires: 1,
        accountLockedUntil: 1,
      },
    };

    // Only add audit log if audit data is provided
    if (auditData) {
      updateObj['$push'] = {
        auditLog: {
          $each: [
            {
              action: 'PASSWORD_UPDATED',
              timestamp: new Date(),
              ipAddress: auditData.ipAddress,
              userAgent: auditData.userAgent,
              details: {
                method: 'password_reset',
                historyEnforced: this.passwordHistoryService.isHistoryEnforced(),
                historyCount: this.passwordHistoryService.getPasswordHistoryCount(),
              },
            },
          ],
          $slice: -USER_AUDIT_LOG_MAX,
        },
      };
    }

    await this.userModel.findByIdAndUpdate(userId, updateObj);

    this.logger.log(`Password updated for user ${userId}`, {
      historyTracked: updatedHistory.length,
      historyLimit: this.passwordHistoryService.getPasswordHistoryCount(),
    });
    // The owner's notice (AccountEmailsListener): in the background, so a
    // mail failure never reads as the change failing.
    await this.eventBus.emit(
      USER_PASSWORD_CHANGED_EVENT,
      new UserPasswordChangedEvent(userId, changedAt),
    );
  }

  /**
   * Claims the welcome email for an account that has just become usable: a
   * consumer, ACTIVE, its email verified, never welcomed. A compare-and-set on
   * `welcomeEmailSentAt`, so two paths or two replicas racing send one welcome
   * at most. Null when it is not due (already claimed, another role, not
   * active or not verified). A merchant, a driver or staff is not welcomed:
   * the welcome's copy is a shopper's.
   */
  async claimWelcomeEmail(userId: string): Promise<User | null> {
    const claimed = await this.userModel
      .findOneAndUpdate(
        {
          _id: userId,
          role: UserRole.CONSUMER,
          status: UserStatus.ACTIVE,
          isEmailVerified: true,
          deletedAt: null,
          welcomeEmailSentAt: null,
        },
        { $set: { welcomeEmailSentAt: new Date() } },
        { new: true, timestamps: false },
      )
      .select('email firstName preferences')
      .lean<User>()
      .exec();
    return claimed;
  }

  async update(id: string, updateUserDto: UpdateUserDto): Promise<User> {
    // Flatten nested `address` into dot-notation so MongoDB only
    // updates the provided fields and preserves existing ones
    // (e.g. address.coordinates kept intact when only street/city change).
    const { address, phoneNumber, ...rest } = updateUserDto;
    const updatePayload: Record<string, unknown> = { ...rest };
    const phone = await this.phoneChangeOf(id, phoneNumber);
    Object.assign(updatePayload, phone.set);

    if (address) {
      if (address.street !== undefined) {
        updatePayload['address.street'] = address.street;
      }
      if (address.city !== undefined) {
        updatePayload['address.city'] = address.city;
      }
      if (address.postalCode !== undefined) {
        updatePayload['address.postalCode'] = address.postalCode;
      }
      if (address.country !== undefined) {
        updatePayload['address.country'] = address.country;
      }
      if (address.coordinates?.coordinates?.length === 2) {
        updatePayload['address.coordinates'] = address.coordinates;
      }
    }

    // Sanitize empty coordinates that break the 2dsphere index
    const updateOps: Record<string, unknown> = {
      $set: updatePayload,
      ...(phone.unset ? { $unset: { ...phone.unset } } : {}),
    };
    if (
      updatePayload['address.coordinates'] === null ||
      updatePayload['address.coordinates'] === undefined
    ) {
      await this.sanitizeEmptyGeoCoordinates(id, updateOps);
    }

    let user: UserDocument | null;
    try {
      user = await this.userModel
        .findByIdAndUpdate(id, updateOps, { new: true })
        .select(PROFILE_RESPONSE_FIELDS)
        .exec();
    } catch (error) {
      // Only a verified number kept while its format is corrected can get here.
      if (isDuplicatePhone(error)) {
        throw new ConflictException(appError('PHONE_ALREADY_REGISTERED'));
      }
      throw error;
    }

    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    return user;
  }

  /**
   * What a write naming `phoneNumber` does to the account (nothing when it names
   * none). Null clears the number and its verification: the order gate then asks
   * for a number again. The number it already holds, in any format, keeps its
   * verification. Any other is stored as E.164 and is unverified, its pending
   * code gone, until confirmed by SMS; a number another live account verified is
   * refused, as at sign-up.
   */
  private async phoneChangeOf(
    id: string,
    phoneNumber: string | null | undefined,
  ): Promise<{ set?: Record<string, unknown>; unset?: Record<string, 1> }> {
    if (phoneNumber === undefined) {
      return {};
    }
    if (phoneNumber === null) {
      return {
        set: { isPhoneVerified: false },
        unset: { phoneNumber: 1, ...PHONE_CODE_FIELDS },
      };
    }
    const normalized = this.e164Of(phoneNumber);
    const current = await this.userModel.findById(id).select('phoneNumber').lean().exec();
    if (!current) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    if (current.phoneNumber && this.isSameNumber(current.phoneNumber, normalized)) {
      return { set: { phoneNumber: normalized } };
    }
    await this.assertNoVerifiedHolder(normalized, id);
    return {
      set: { phoneNumber: normalized, isPhoneVerified: false },
      unset: PHONE_CODE_FIELDS,
    };
  }

  /** The number in E.164, the one form stored and compared. */
  private e164Of(phoneNumber: string): string {
    const validation = this.phoneNumberService.validatePhoneNumber(phoneNumber, 'TN');
    const e164 = validation.isValid ? validation.details?.formatted.e164 : undefined;
    if (!e164) {
      throw new BadRequestException(appError('INVALID_PHONE'));
    }
    return e164;
  }

  /** A stored number that is not a valid one (written before validation) is no match. */
  private isSameNumber(stored: string, normalized: string): boolean {
    const validation = this.phoneNumberService.validatePhoneNumber(stored, 'TN');
    return validation.isValid && validation.details?.formatted.e164 === normalized;
  }

  /**
   * 409 PHONE_ALREADY_REGISTERED when an account other than `exceptUserId`
   * (none for a sign-up) holds this E.164 number verified.
   */
  async assertNoVerifiedHolder(normalizedPhone: string, exceptUserId?: string): Promise<void> {
    const holder = await this.userModel.exists({
      ...verifiedHolderOf(normalizedPhone),
      ...(exceptUserId !== undefined ? { _id: { $ne: new Types.ObjectId(exceptUserId) } } : {}),
    });
    if (holder) {
      throw new ConflictException(appError('PHONE_ALREADY_REGISTERED'));
    }
  }

  /**
   * Update user's last known location
   * Stores location in locationPreferences.defaultLocation for:
   * - Location-based offer discovery
   * - Cross-device synchronization
   * - Distance calculations
   *
   * @param userId - User ID
   * @param locationData - Location coordinates and metadata
   * @returns Updated location data with timestamp
   */
  /**
   * 📍 UPDATE LOCATION PREFERENCES (Cross-device sync)
   *
   * Industry best practice: Save location to backend for persistence across devices.
   * Facebook/Instagram pattern: User sets location once, works everywhere.
   *
   * @param userId - User ID
   * @param preferences - Location preferences (coordinates, radius, history)
   * @returns Success status
   */
  async updateLocationPreferences(
    userId: string,
    preferences: {
      defaultLocation?: { latitude: number; longitude: number } | undefined;
      searchRadius?: number | undefined;
      locationHistory?:
        | Array<{
            coordinates: { latitude: number; longitude: number };
            timestamp: Date;
            source?: string | undefined;
          }>
        | undefined;
    },
  ): Promise<void> {
    const updateData: Record<string, unknown> = { updatedAt: new Date() };

    if (preferences.defaultLocation) {
      updateData['locationPreferences.defaultLocation'] = preferences.defaultLocation;
    }

    if (preferences.searchRadius) {
      updateData['locationPreferences.searchRadius'] = preferences.searchRadius;
    }

    const updateOptions: Record<string, unknown> = { $set: updateData };

    if (preferences.locationHistory) {
      updateOptions['$push'] = {
        'locationPreferences.locationHistory': {
          $each: preferences.locationHistory,
          $slice: -USER_LOCATION_HISTORY_MAX,
        },
      };
    }

    await this.userModel.findByIdAndUpdate(userId, updateOptions, { new: true });
    this.logger.log(`Location preferences updated for user: ${userId}`);
  }

  async updateUserLocation(
    userId: string,
    locationData: {
      latitude: number;
      longitude: number;
      locationName?: string | undefined;
      source?: 'gps' | 'network' | 'passive' | 'manual' | 'ip' | undefined;
    },
  ): Promise<{
    latitude: number;
    longitude: number;
    locationName?: string | undefined;
    updatedAt: Date;
  }> {
    const timestamp = new Date();

    // Update locationPreferences.defaultLocation
    const updateData: Record<string, unknown> = {
      'locationPreferences.defaultLocation': {
        latitude: locationData.latitude,
        longitude: locationData.longitude,
      },
      updatedAt: timestamp,
    };

    // Optionally add location to history for tracking
    const historyEntry = {
      coordinates: {
        latitude: locationData.latitude,
        longitude: locationData.longitude,
      },
      timestamp,
      accuracy: null,
      source: locationData.source ?? 'manual',
    };

    const user = await this.userModel
      .findByIdAndUpdate(
        userId,
        {
          $set: updateData,
          $push: {
            'locationPreferences.locationHistory': {
              $each: [historyEntry],
              $slice: -USER_LOCATION_HISTORY_MAX,
            },
          },
        },
        { new: true },
      )
      .select('locationPreferences updatedAt')
      .exec();

    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    this.logger.log('User location updated', {
      userId,
      source: locationData.source ?? 'manual',
      hasLocationName: !!locationData.locationName,
    });

    return {
      latitude: locationData.latitude,
      longitude: locationData.longitude,
      locationName: locationData.locationName,
      updatedAt: timestamp,
    };
  }

  // REMOVED: addRefreshToken / removeRefreshToken / clearAllRefreshTokens.
  //
  // These maintained the plaintext `user.refreshTokens` array, which nothing
  // read for authentication. Every call site already performed the real
  // revocation immediately beforehand — `tokenService.revokeAllUserTokens()`
  // plus `markTokenInvalidation()` and `incrementTokenRevocationVersion()` —
  // and was annotated "Backward compatibility". Deleting them removes writes,
  // not a security control.
  //
  // To revoke sessions, use TokenService: `revokeAllUserTokens(userId, reason)`
  // for every device, or `endSession(jti)` for one.

  /**
   * Mark token invalidation timestamp
   * Used for token fixation attack prevention
   * Tokens issued before this timestamp will be rejected
   *
   * @param userId - User ID
   */
  async markTokenInvalidation(userId: string): Promise<void> {
    try {
      await this.userModel.findByIdAndUpdate(userId, {
        lastTokenInvalidation: new Date(),
      });

      this.logger.log('Token invalidation timestamp set', { userId });
    } catch (error) {
      this.logger.error('Error marking token invalidation', {
        userId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }

  /**
   * Increment token revocation version
   * Forces logout from all devices by incrementing version: JwtStrategy and
   * refresh both reject a token whose `ver` is not the current version.
   *
   * @param userId - User ID
   * @returns The new version, read from the same atomic update, so a flow that
   *   revokes and then issues tokens (forced password change) issues them at
   *   the version that is now current.
   */
  async incrementTokenRevocationVersion(userId: string): Promise<number> {
    try {
      const updated = await this.userModel
        .findByIdAndUpdate(
          userId,
          // The invalidation time says the same thing for refresh tokens that
          // do not record their version (stored before tokenVersion existed),
          // so the sessions list can tell they are ended too.
          { $inc: { tokenRevocationVersion: 1 }, $set: { lastTokenInvalidation: new Date() } },
          { new: true, projection: { tokenRevocationVersion: 1 } },
        )
        .lean<{ tokenRevocationVersion?: number }>()
        .exec();
      if (updated === null) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      this.logger.log('Token revocation version incremented', { userId });
      return updated.tokenRevocationVersion ?? 0;
    } catch (error) {
      this.logger.error('Error incrementing token revocation version', {
        userId,
        error: error instanceof Error ? error.message : 'Unknown error',
      });
      throw error;
    }
  }

  async updateLastLogin(
    userId: string,
    ipAddress: string,
    userAgent: string,
    location?: string,
  ): Promise<void> {
    const now = new Date();

    const updateOps: Record<string, unknown> = {
      $set: { lastLoginAt: now },
      $push: {
        loginHistory: {
          $each: [{ ipAddress, userAgent, timestamp: now, location }],
          $slice: -USER_LOGIN_HISTORY_MAX,
        },
        auditLog: {
          $each: [
            {
              action: 'LOGIN_SUCCESS',
              timestamp: now,
              ipAddress,
              userAgent,
              details: { location },
            },
          ],
          $slice: -USER_AUDIT_LOG_MAX,
        },
      },
    };

    // Sanitize invalid empty coordinates before writing (prevents 2dsphere crash)
    await this.sanitizeEmptyGeoCoordinates(userId, updateOps);

    await this.userModel.findByIdAndUpdate(userId, updateOps);
  }

  /**
   * Closes an account: self delete, admin soft delete, privacy `soft_delete`.
   * A user row is never removed (`account-anonymization.util.ts`): this one
   * keeps its personal data for ACCOUNT_RESTORE_WINDOW_MS so an admin can
   * restore it, then `anonymizeClosedAccounts` anonymises it.
   *
   * One atomic update (DELETED, `deletedAt`, token version bumped so every
   * session dies, audit entry), then `admin.user.deleted` so the listeners end
   * sessions, cancel open orders, clear device tokens and erase issue reports.
   * An account already closed is left as it is (a double-submitted request
   * succeeds without a second event); an unknown id is 404.
   *
   * @param adminContext - omitted for self-deletion / system actions
   */
  async softDelete(
    id: string,
    reason: string,
    auditData: { ipAddress: string; userAgent: string },
    adminContext?: { adminId: string; adminEmail: string },
  ): Promise<void> {
    const closed = await this.closeAccountRow(id, reason, auditData, adminContext, 'soft_delete');
    if (!closed) {
      const alreadyClosed = await this.userModel.exists({ _id: id, deletedAt: { $ne: null } });
      if (!alreadyClosed) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }
      return;
    }
    await this.emitAccountDeleted(id, reason, adminContext, false);
    await this.announceStatusWritten(id);

    this.logger.log(`User soft deleted: ${id}, reason: ${reason}`);
  }

  /**
   * Erases an account now: privacy `anonymization` and `complete_deletion`,
   * admin hard delete. Closed first if still open, then anonymised; the row
   * stays, so orders, payments, refunds and reviews keep pointing at it.
   * `admin.user.deleted` goes out with `hardDelete = true` (the orders
   * listener also clears their delivery addresses), and `erasureNotifiedAt`
   * records that it was published; if the process dies first, or publishing
   * throws, the daily task publishes it again. It records publication, not
   * every listener's success: the in-process bus does not wait for listeners.
   *
   * Idempotent: on an anonymised row the update writes the values it already
   * holds, and every listener of the event tolerates a repeat.
   */
  async eraseAccount(
    id: string,
    reason: string,
    auditData: { ipAddress: string; userAgent: string },
    adminContext?: { adminId: string; adminEmail: string },
  ): Promise<void> {
    const user = await this.userModel.findById(id).select('deletedAt').lean();
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    if (!user.deletedAt) {
      // A concurrent close makes this a no-op; the anonymisation below runs either way.
      await this.closeAccountRow(id, reason, auditData, adminContext, 'erasure');
    }
    // timestamps: false, or Mongoose appends an updatedAt stage and a rerun is no longer a no-op.
    await this.userModel.updateOne({ _id: id }, anonymizedAccountUpdate(new Date()), {
      timestamps: false,
    });
    await this.announceStatusWritten(id);
    await this.notifyErasure(id, reason, adminContext);

    this.logger.log(`User erased (anonymised, row kept): ${id}, reason: ${reason}`);
  }

  /**
   * The daily ClosedAccountAnonymizationTask:
   * 1. anonymises every account closed more than ACCOUNT_RESTORE_WINDOW_MS ago
   *    (the write re-checks the state, so an account restored between the read
   *    and the write is left alone);
   * 2. publishes `admin.user.deleted` for every anonymised account it was
   *    never published for (`erasureNotifiedAt` null): a crash or a publish
   *    failure after the anonymisation, or a row anonymised by the migration.
   * One account failing is logged and the others carry on; its state in
   * MongoDB makes the next run pick it up.
   */
  async anonymizeClosedAccounts(
    now: Date = new Date(),
  ): Promise<{ anonymized: number; notified: number }> {
    const due = {
      status: UserStatus.DELETED,
      deletedAt: { $lte: new Date(now.getTime() - ACCOUNT_RESTORE_WINDOW_MS) },
    };
    const closed = await this.userModel.find(due).select('_id').lean();

    let anonymized = 0;
    for (const { _id } of closed) {
      try {
        const result = await this.userModel.updateOne(
          { _id, ...due },
          anonymizedAccountUpdate(now),
          { timestamps: false },
        );
        anonymized += result.modifiedCount;
        if (result.modifiedCount === 1) {
          await this.announceStatusWritten(String(_id));
        }
      } catch (error) {
        this.logger.error(
          `Closed account ${String(_id)} not anonymised, retried next run: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const unnotified = await this.userModel
      .find({ status: UserStatus.ANONYMIZED, erasureNotifiedAt: null })
      .select('_id')
      .lean();
    let notified = 0;
    for (const { _id } of unnotified) {
      try {
        await this.notifyErasure(String(_id), 'Account anonymised', undefined);
        notified += 1;
      } catch (error) {
        this.logger.error(
          `Erasure of account ${String(_id)} not published, retried next run: ${
            error instanceof Error ? error.message : String(error)
          }`,
        );
      }
    }

    const result = { anonymized, notified };
    return result;
  }

  /** The close write shared by softDelete and eraseAccount; false when the account was not open. */
  private async closeAccountRow(
    id: string,
    reason: string,
    auditData: { ipAddress: string; userAgent: string },
    adminContext: { adminId: string; adminEmail: string } | undefined,
    method: 'soft_delete' | 'erasure',
  ): Promise<boolean> {
    const now = new Date();
    const result = await this.userModel.updateOne(
      { _id: id, deletedAt: null },
      {
        $set: {
          status: UserStatus.DELETED,
          deletedAt: now,
          deletionReason: reason,
          lastTokenInvalidation: now,
        },
        // validateRefreshToken() rejects any token whose `ver` claim is stale.
        $inc: { tokenRevocationVersion: 1 },
        $push: {
          auditLog: {
            $each: [
              {
                action: 'USER_SOFT_DELETED',
                timestamp: now,
                ipAddress: auditData.ipAddress,
                userAgent: auditData.userAgent,
                details: { reason, method, adminId: adminContext?.adminId },
              },
            ],
            $slice: -USER_AUDIT_LOG_MAX,
          },
        },
      },
    );
    const closed = result.modifiedCount === 1;
    return closed;
  }

  /** Publishes the erasure to the listeners, then records that it was published. */
  private async notifyErasure(
    id: string,
    reason: string,
    adminContext: { adminId: string; adminEmail: string } | undefined,
  ): Promise<void> {
    await this.emitAccountDeleted(id, reason, adminContext, true);
    await this.userModel.updateOne(
      { _id: id },
      { $set: { erasureNotifiedAt: new Date() } },
      { timestamps: false },
    );
  }

  /**
   * Tells every listener the account's status was written
   * (`user.status_written`): each reads the account itself. Public for a
   * write committed in a caller's transaction (`takeOverPendingMerchant`),
   * announced once it commits.
   */
  async announceStatusWritten(id: string): Promise<void> {
    await this.eventBus.emit(USER_STATUS_WRITTEN_EVENT, new UserStatusWrittenEvent(id));
  }

  private async emitAccountDeleted(
    id: string,
    reason: string,
    adminContext: { adminId: string; adminEmail: string } | undefined,
    erased: boolean,
  ): Promise<void> {
    await this.eventBus.emit(
      'admin.user.deleted',
      new AdminUserDeletedEvent(
        id,
        adminContext?.adminId ?? 'system',
        adminContext?.adminEmail ?? 'system',
        erased,
        reason,
      ),
    );
  }

  /**
   * Reopens an account closed less than ACCOUNT_RESTORE_WINDOW_MS ago.
   * - anonymised: nothing left to restore (`USER_ANONYMIZED`);
   * - closed longer ago: its data is due to be erased (`USER_RESTORE_WINDOW_ENDED`),
   *   even if the daily task has not run yet;
   * - its email registered again meanwhile: 409 `EMAIL_ALREADY_REGISTERED`;
   * - its number verified by another account meanwhile: restored, unverified,
   *   the number kept. The unique index says so, not a read beforehand.
   * Any closed account (`deletedAt` set) qualifies whatever its status, as
   * before: rows closed by older code carry other statuses.
   */
  async restore(
    id: string,
    auditData: { ipAddress: string; userAgent: string },
    adminContext?: { adminId: string; adminEmail: string },
  ): Promise<User> {
    const user = await this.userModel.findById(id).select('deletedAt status isAnonymized').lean();
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    if (user.status === UserStatus.ANONYMIZED || user.isAnonymized) {
      throw new BadRequestException(appError('USER_ANONYMIZED'));
    }
    if (!user.deletedAt) {
      throw new BadRequestException(appError('USER_NOT_DELETED'));
    }
    const windowStart = new Date(Date.now() - ACCOUNT_RESTORE_WINDOW_MS);
    if (user.deletedAt <= windowStart) {
      throw new BadRequestException(appError('USER_RESTORE_WINDOW_ENDED'));
    }

    let restoredUser: UserDocument | null;
    try {
      restoredUser = await this.restoreRowOrUnverified(id, windowStart, auditData, adminContext);
    } catch (error) {
      if ((error as { code?: number }).code === 11000) {
        throw new ConflictException(appError('EMAIL_ALREADY_REGISTERED'));
      }
      throw error;
    }

    if (!restoredUser) {
      // Changed between the read and the write: say what it is now.
      const current = await this.userModel.findById(id).select('isAnonymized').lean();
      throw new BadRequestException(
        appError(current?.isAnonymized === true ? 'USER_ANONYMIZED' : 'USER_NOT_DELETED'),
      );
    }
    this.logger.log(`User restored: ${id}`);
    await this.announceStatusWritten(id);

    await this.eventBus.emit(
      'admin.user.restored',
      new AdminUserRestoredEvent(
        id,
        adminContext?.adminId ?? 'system',
        adminContext?.adminEmail ?? 'system',
        'Account restored by admin',
      ),
    );

    return restoredUser;
  }

  private async restoreRowOrUnverified(
    id: string,
    windowStart: Date,
    auditData: { ipAddress: string; userAgent: string },
    adminContext?: { adminId: string; adminEmail: string },
  ): Promise<UserDocument | null> {
    try {
      const restored = await this.restoreRow(id, windowStart, auditData, adminContext, false);
      return restored;
    } catch (error) {
      if (!isDuplicatePhone(error)) {
        throw error;
      }
      const restored = await this.restoreRow(id, windowStart, auditData, adminContext, true);
      return restored;
    }
  }

  private async restoreRow(
    id: string,
    windowStart: Date,
    auditData: { ipAddress: string; userAgent: string },
    adminContext: { adminId: string; adminEmail: string } | undefined,
    numberTaken: boolean,
  ): Promise<UserDocument | null> {
    const restored = await this.userModel
      .findOneAndUpdate(
        {
          _id: id,
          deletedAt: { $gt: windowStart },
          status: { $ne: UserStatus.ANONYMIZED },
          isAnonymized: { $ne: true },
        },
        {
          $set: {
            status: UserStatus.ACTIVE,
            deletedAt: null,
            ...(numberTaken ? { isPhoneVerified: false } : {}),
          },
          $unset: { deletionReason: '', ...(numberTaken ? PHONE_CODE_FIELDS : {}) },
          $push: {
            auditLog: {
              $each: [
                {
                  action: 'USER_RESTORED',
                  timestamp: new Date(),
                  ipAddress: auditData.ipAddress,
                  userAgent: auditData.userAgent,
                  details: {
                    method: 'admin_restore',
                    adminId: adminContext?.adminId,
                    ...(numberTaken ? { phoneVerificationCleared: true } : {}),
                  },
                },
              ],
              $slice: -USER_AUDIT_LOG_MAX,
            },
          },
        },
        { new: true },
      )
      .select(USER_EXCLUDED_FIELDS);
    return restored;
  }

  /**
   * Atomic increment of the failed-login audit counter.
   * Lockout decisions are made by AuthSecurityService (Redis).
   * This method only persists the count and the audit-log entry.
   */
  async incrementFailedLoginAttempts(
    userId: string,
    ipAddress: string,
    userAgent: string,
  ): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      $inc: { failedLoginAttempts: 1 },
      $push: {
        auditLog: {
          $each: [
            {
              action: 'LOGIN_FAILED',
              timestamp: new Date(),
              ipAddress,
              userAgent,
            },
          ],
          $slice: -USER_AUDIT_LOG_MAX,
        },
      },
    });
  }

  /**
   * Clears the lockout only. Status is not touched: login calls this after it
   * has checked `status === ACTIVE`, and an unlock must never reactivate a
   * suspended, closed or anonymised account (that has its own paths).
   */
  async resetFailedLoginAttempts(userId: string): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      $set: { failedLoginAttempts: 0 },
      $unset: { accountLockedUntil: 1 },
    });
  }

  async isAccountLocked(userId: string): Promise<boolean> {
    const user = await this.userModel.findById(userId);
    if (!user) {
      return false;
    }

    if (user.accountLockedUntil && user.accountLockedUntil > new Date()) {
      return true;
    }

    // Auto-unlock if lock period has expired
    if (user.accountLockedUntil && user.accountLockedUntil <= new Date()) {
      await this.resetFailedLoginAttempts(userId);
      return false;
    }

    return false;
  }

  async unlockAccount(
    userId: string,
    adminUserId: string,
    auditData: { ipAddress: string; userAgent: string },
  ): Promise<void> {
    // `$unset`, not `accountLockedUntil: undefined`: Mongoose drops undefined
    // keys, so a document that already held a lock date kept it and login kept
    // refusing it after an unlock. Nothing in src writes a lock date today: the
    // live lock is the Redis attempt counter, which the admin controller clears
    // before calling this. Status is left as it is: `status: ACTIVE` here
    // revived suspended, closed and anonymised accounts, which only the status
    // and restore paths may change.
    await this.userModel.findByIdAndUpdate(userId, {
      $set: { failedLoginAttempts: 0 },
      $unset: { accountLockedUntil: 1 },
      $push: {
        auditLog: {
          $each: [
            {
              action: 'ACCOUNT_UNLOCKED',
              timestamp: new Date(),
              ipAddress: auditData.ipAddress,
              userAgent: auditData.userAgent,
              details: { unlockedBy: adminUserId, method: 'admin_action' },
            },
          ],
          $slice: -USER_AUDIT_LOG_MAX,
        },
      },
    });

    this.logger.log(`Account unlocked by admin ${adminUserId}: ${userId}`);
  }

  async addAuditLog(
    userId: string,
    action: string,
    ipAddress: string,
    userAgent: string,
    details: IAuditLogDetails = {},
  ): Promise<void> {
    await this.userModel.findByIdAndUpdate(userId, {
      $push: {
        auditLog: {
          $each: [
            {
              action,
              timestamp: new Date(),
              ipAddress,
              userAgent,
              details,
            },
          ],
          $slice: -USER_AUDIT_LOG_MAX,
        },
      },
    });
  }

  async getAuditLog(userId: string, limit = 100): Promise<IAuditLogEntry[]> {
    const user = await this.userModel.findById(userId).select('auditLog').exec();

    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    return (user.auditLog ?? [])
      .sort((a, b) => b.timestamp.getTime() - a.timestamp.getTime())
      .slice(0, limit);
  }

  async searchUsers(
    query: string,
    page = 1,
    limit = 10,
  ): Promise<{ users: User[]; total: number }> {
    // ✅ OPTIMIZATION: Limit max page size to prevent DOS
    const safeLimit = Math.min(limit, 100);
    const skip = (page - 1) * safeLimit;

    const filter: Record<string, unknown> = { deletedAt: null };
    this.regexSecurityUtil.addWordsSearch(filter, query, [
      'firstName',
      'lastName',
      { path: 'email', literal: true },
    ]);

    const [users, total] = await Promise.all([
      this.userModel
        .find(filter)
        .select(
          '-password -emailVerificationToken -phoneVerificationCode -passwordResetToken -privacySettings -auditLog',
        )
        .skip(skip)
        .limit(safeLimit)
        .sort({ createdAt: -1 })
        .lean() // ✅ OPTIMIZATION: Read-only search, use lean()
        .exec(),
      this.userModel.countDocuments(filter),
    ]);

    return { users: users as User[], total };
  }

  async getComplianceSummary(userId: string): Promise<{
    tunisiaCompliant: boolean;
    gdprCompliant: boolean;
    ccpaCompliant: boolean;
    lastConsentUpdate: Date | null;
    pendingActions: string[];
  }> {
    const user = await this.userModel.findById(userId).select('privacySettings').exec();
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }

    const privacy = user.privacySettings;
    const pendingActions: string[] = [];

    // Check Tunisia compliance
    const tunisiaCompliant =
      privacy?.tunisianCompliance?.dataProcessingConsent === true &&
      privacy?.tunisianCompliance?.communicationConsent === true;

    // Check GDPR compliance
    const gdprCompliant = privacy?.internationalCompliance?.gdprConsentGiven === true;

    // Check CCPA compliance
    const ccpaCompliant = privacy?.internationalCompliance?.ccpaOptOutRequested !== true;

    // Determine pending actions
    if (!tunisiaCompliant) {
      pendingActions.push('🇹🇳 Tunisia consent required');
    }
    if (!gdprCompliant) {
      pendingActions.push('🌍 GDPR consent required');
    }
    if (privacy?.dataSubjectRights?.deletionRequested === true) {
      pendingActions.push('Data deletion request pending');
    }

    return {
      tunisiaCompliant,
      gdprCompliant,
      ccpaCompliant,
      lastConsentUpdate: privacy?.lastConsentRefresh ?? null,
      pendingActions,
    };
  }

  async updateDeviceInfo(
    userId: string,
    deviceInfo: {
      deviceId: string;
      deviceFingerprint: string;
      deviceName: string;
      platform: string;
      browser: string;
      ipAddress: string;
      userAgent: string;
      lastActiveAt: Date;
    },
  ): Promise<void> {
    try {
      const user = await this.userModel.findById(userId);
      if (!user) {
        throw new NotFoundException(appError('USER_NOT_FOUND'));
      }

      // Check if device already exists
      const existingDeviceIndex =
        user.trustedDevices?.findIndex(device => device.deviceId === deviceInfo.deviceId) ?? -1;

      const deviceData = {
        deviceId: deviceInfo.deviceId,
        deviceFingerprint: deviceInfo.deviceFingerprint,
        deviceName: deviceInfo.deviceName,
        platform: deviceInfo.platform,
        browser: deviceInfo.browser,
        ipAddress: deviceInfo.ipAddress,
        userAgent: deviceInfo.userAgent,
        isTrusted: false, // New devices are not trusted by default
        lastUsedAt: deviceInfo.lastActiveAt,
        expiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), // 90 days
      };

      if (existingDeviceIndex >= 0) {
        // Update existing device
        await this.userModel.findByIdAndUpdate(userId, {
          $set: {
            [`trustedDevices.${existingDeviceIndex}`]: {
              ...user.trustedDevices[existingDeviceIndex],
              ...deviceData,
            },
          },
        });
      } else {
        // Add new device
        await this.userModel.findByIdAndUpdate(userId, {
          $push: {
            trustedDevices: deviceData,
          },
        });
      }

      // Add audit log entry
      await this.addAuditLog(
        userId,
        'DEVICE_INFO_UPDATED',
        deviceInfo.ipAddress,
        deviceInfo.userAgent,
        {
          deviceId: deviceInfo.deviceId,
          platform: deviceInfo.platform,
          browser: deviceInfo.browser,
          action: existingDeviceIndex >= 0 ? 'updated' : 'added',
        },
      );

      this.logger.log(`Device info updated for user ${userId}: ${deviceInfo.deviceId}`);
    } catch (error) {
      this.logger.error(`Failed to update device info for user ${userId}:`, error);
      throw error;
    }
  }

  async getAuthenticationStats(
    fromDate: Date,
    toDate: Date,
  ): Promise<{
    totalUsers: number;
    activeUsers: number;
    successfulLogins: number;
    failedLogins: number;
    lockedAccounts: number;
    newRegistrations: number;
  }> {
    try {
      const [totalUsers, activeUsers, lockedAccounts, newRegistrations, loginHistoryData] =
        await Promise.all([
          // Total users (excluding deleted)
          this.userModel.countDocuments({ deletedAt: null }),

          // Active users (logged in within the period)
          this.userModel.countDocuments({
            deletedAt: null,
            lastLoginAt: { $gte: fromDate, $lte: toDate },
          }),

          // Currently locked accounts
          this.userModel.countDocuments({
            deletedAt: null,
            accountLockedUntil: { $gt: new Date() },
          }),

          // New registrations in the period
          this.userModel.countDocuments({
            deletedAt: null,
            createdAt: { $gte: fromDate, $lte: toDate },
          }),

          // Login history aggregation for success/failed counts
          this.userModel.aggregate([
            { $match: { deletedAt: null } },
            { $unwind: { path: '$loginHistory', preserveNullAndEmptyArrays: true } },
            {
              $match: {
                'loginHistory.timestamp': { $gte: fromDate, $lte: toDate },
              },
            },
            {
              $group: {
                _id: '$loginHistory.success',
                count: { $sum: 1 },
              },
            },
          ]),
        ]);

      // Process login history results
      let successfulLogins = 0;
      let failedLogins = 0;

      loginHistoryData.forEach((item: { _id: boolean; count: number }) => {
        if (item._id === true) {
          successfulLogins = item.count;
        } else if (item._id === false) {
          failedLogins = item.count;
        }
      });

      return {
        totalUsers,
        activeUsers,
        successfulLogins,
        failedLogins,
        lockedAccounts,
        newRegistrations,
      };
    } catch (error) {
      this.logger.error('Error getting authentication statistics:', error);
      return {
        totalUsers: 0,
        activeUsers: 0,
        successfulLogins: 0,
        failedLogins: 0,
        lockedAccounts: 0,
        newRegistrations: 0,
      };
    }
  }

  // MFA-related methods for backward compatibility with MFA service
  async findById(id: string): Promise<UserDocument | null> {
    try {
      return await this.userModel.findById(id).exec();
    } catch (error) {
      this.logger.error(`Error finding user by ID ${id}:`, error);
      return null;
    }
  }

  /**
   * Two-step verification writes. Each one is a single conditional update
   * that says whether it applied; the ones a concurrent request could
   * overwrite (setup, renewal) compare the value the caller read, so two
   * requests racing on the same account cannot both win. Secrets and codes
   * are never logged.
   */

  /**
   * What re-authentication reads of an account (ReauthenticationService):
   * its password hash, if it has one, and nothing else. 404 USER_NOT_FOUND
   * for no such account or a closed one.
   */
  async findReauthAccount(userId: string): Promise<ReauthAccount> {
    const user = await this.userModel
      .findOne({ _id: userId, deletedAt: null })
      .select({ password: 1 })
      .lean<ReauthAccount>()
      .exec();
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    return user;
  }

  /**
   * What the two-step checks read of an account: its email (the authenticator
   * label), whether it has a password, and its two-step state. 404
   * USER_NOT_FOUND for no such account or a closed one.
   */
  async findMfaAccount(userId: string): Promise<MfaAccount> {
    const user = await this.userModel
      .findOne({ _id: userId, deletedAt: null })
      .select({
        email: 1,
        password: 1,
        'mfaSettings.isEnabled': 1,
        'mfaSettings.totpSecret': 1,
        'mfaSettings.pendingTotpSecret': 1,
        'mfaSettings.pendingTotpCreatedAt': 1,
        'mfaSettings.backupCodes': 1,
        'mfaSettings.methods.type': 1,
        'mfaSettings.methods.isActive': 1,
        'mfaSettings.methods.secret': 1,
      })
      .lean<MfaAccount>()
      .exec();
    if (!user) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    return user;
  }

  /**
   * Starts a setup: the pending secret and when it was made (it is confirmed
   * within ten minutes or not at all). Compare-and-swap on the pending secret
   * the caller read (`expectedPending`, null for none): a setup already
   * pending is replaced only by a request that saw it, so of two setups
   * racing one wins. False when nothing was written: two-step is on, or the
   * pending secret changed since it was read.
   */
  async startTotpSetup(
    userId: string,
    expectedPending: string | null,
    pendingSecret: string,
    createdAt: Date,
  ): Promise<boolean> {
    const result = await this.userModel
      .updateOne(
        {
          _id: userId,
          'mfaSettings.isEnabled': { $ne: true },
          // null also matches a missing field: no setup pending.
          'mfaSettings.pendingTotpSecret': expectedPending,
        },
        {
          $set: {
            'mfaSettings.pendingTotpSecret': pendingSecret,
            'mfaSettings.pendingTotpCreatedAt': createdAt,
          },
        },
      )
      .exec();
    return result.matchedCount === 1;
  }

  /**
   * Turns two-step on: `totpSecret` (sealed by MfaService) and the hashed
   * backup codes, while `pendingSecret`, as stored, is still the pending
   * secret the first code was checked against. False when it no longer is (a
   * new setup, a concurrent confirm) or two-step is on.
   */
  async activatePendingTotp(
    userId: string,
    pendingSecret: string,
    totpSecret: string,
    hashedBackupCodes: string[],
    activatedAt: Date,
  ): Promise<boolean> {
    const result = await this.userModel
      .updateOne(
        {
          _id: userId,
          'mfaSettings.pendingTotpSecret': pendingSecret,
          'mfaSettings.isEnabled': { $ne: true },
        },
        {
          $set: {
            'mfaSettings.isEnabled': true,
            'mfaSettings.totpSecret': totpSecret,
            'mfaSettings.backupCodes': hashedBackupCodes,
            'mfaSettings.lastAuthAt': activatedAt,
          },
          $unset: {
            'mfaSettings.pendingTotpSecret': 1,
            'mfaSettings.pendingTotpCreatedAt': 1,
          },
        },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  /**
   * Spends one backup code (its hash), atomically: of two requests with the
   * same code only one removes it. The codes left after it, or null when the
   * account has no such code or two-step is off (nothing written).
   */
  async consumeBackupCode(userId: string, hashedCode: string): Promise<string[] | null> {
    const updated = await this.userModel
      .findOneAndUpdate(
        { _id: userId, 'mfaSettings.isEnabled': true, 'mfaSettings.backupCodes': hashedCode },
        {
          $pull: { 'mfaSettings.backupCodes': hashedCode },
          $set: { 'mfaSettings.lastAuthAt': new Date() },
        },
        { new: true, projection: { 'mfaSettings.backupCodes': 1 } },
      )
      .lean<{ mfaSettings?: { backupCodes?: string[] } }>()
      .exec();
    return updated === null ? null : (updated.mfaSettings?.backupCodes ?? []);
  }

  /**
   * Puts back a backup code spent for an action that did not go through.
   * Only into the set it came from: `left` is what consumeBackupCode
   * returned, and a set renewed since (none of those codes in it) or two-step
   * turned off is left alone, so a code never comes back into a new set.
   */
  async restoreBackupCode(userId: string, hashedCode: string, left: string[]): Promise<boolean> {
    const result = await this.userModel
      .updateOne(
        {
          _id: userId,
          'mfaSettings.isEnabled': true,
          'mfaSettings.backupCodes':
            left.length > 0 ? { $in: left, $ne: hashedCode } : { $size: 0 },
        },
        { $addToSet: { 'mfaSettings.backupCodes': hashedCode } },
      )
      .exec();
    return result.modifiedCount === 1;
  }

  /** Records that a two-step code was accepted now. */
  async recordMfaUse(userId: string): Promise<void> {
    await this.userModel
      .updateOne({ _id: userId }, { $set: { 'mfaSettings.lastAuthAt': new Date() } })
      .exec();
  }

  /**
   * Replaces the backup codes (hashed). Compare-and-swap on the codes the
   * caller read (`expected`, in stored order): of two renewals racing, the
   * one that wrote first wins and the other changes nothing. False when
   * nothing was written: two-step is off, or the codes changed since.
   */
  async replaceBackupCodes(
    userId: string,
    expected: string[],
    hashedBackupCodes: string[],
  ): Promise<boolean> {
    const result = await this.userModel
      .updateOne(
        {
          _id: userId,
          'mfaSettings.isEnabled': true,
          // None left: an empty list, or no list at all (never written).
          'mfaSettings.backupCodes': expected.length > 0 ? expected : { $in: [null, []] },
        },
        { $set: { 'mfaSettings.backupCodes': hashedBackupCodes } },
      )
      .exec();
    return result.matchedCount === 1;
  }

  /**
   * Turns two-step off and removes its secret, pending setup and backup codes
   * (`$unset`: an `undefined` in an update is dropped by Mongoose). False
   * when it was already off. Emergency tokens (retired, E10) are removed by
   * the release step.
   */
  async disableMfa(userId: string): Promise<boolean> {
    const result = await this.userModel
      .updateOne(
        { _id: userId, 'mfaSettings.isEnabled': true },
        {
          $set: {
            'mfaSettings.isEnabled': false,
            'mfaSettings.methods': [],
            'mfaSettings.backupCodes': [],
          },
          $unset: {
            'mfaSettings.totpSecret': 1,
            'mfaSettings.pendingTotpSecret': 1,
            'mfaSettings.pendingTotpCreatedAt': 1,
          },
        },
      )
      .exec();
    return result.matchedCount === 1;
  }

  /**
   * Atomically sets a new hashed password and clears requiresPasswordChange.
   * Used by the force-password-change flow for admin-created accounts.
   */
  async completePasswordChange(userId: string, hashedPassword: string): Promise<void> {
    const result = await this.userModel.findByIdAndUpdate(userId, {
      $set: { password: hashedPassword, requiresPasswordChange: false },
    });
    if (!result) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    this.logger.log(`Force password change completed for user ${userId}`);
  }

  // ─── Google Sign-In Methods ────────────────────────────────────────────────

  async findByGoogleId(googleId: string): Promise<UserDocument | null> {
    const user = await this.userModel.findOne({ googleId, deletedAt: null }).exec();
    return user;
  }

  /**
   * A closed account still holds this Google id: one in its restore window
   * (the anonymisation unsets googleId), which the unique index keeps.
   */
  async isGoogleIdOnClosedAccount(googleId: string): Promise<boolean> {
    const closed = await this.userModel.exists({ googleId, deletedAt: { $ne: null } });
    return closed !== null;
  }

  async linkGoogleId(userId: string, googleId: string): Promise<UserDocument> {
    const updated = await this.userModel
      .findByIdAndUpdate(userId, { $set: { googleId, authProvider: 'google' } }, { new: true })
      .exec();
    if (!updated) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    return updated;
  }

  /**
   * Bumps the revocation version only if it is still `expected`: one atomic
   * compare-and-set, so two requests acting on the same version cannot both
   * bump it (the second would end sessions created after the first). False
   * when the version has moved on or the account is gone.
   */
  async incrementTokenRevocationVersionFrom(userId: string, expected: number): Promise<boolean> {
    const current =
      expected === 0
        ? { $or: [{ tokenRevocationVersion: 0 }, { tokenRevocationVersion: { $exists: false } }] }
        : { tokenRevocationVersion: expected };
    const updated = await this.userModel
      .findOneAndUpdate(
        { _id: userId, deletedAt: null, ...current },
        { $inc: { tokenRevocationVersion: 1 }, $set: { lastTokenInvalidation: new Date() } },
        { projection: { _id: 1 } },
      )
      .lean()
      .exec();
    return updated !== null;
  }

  async linkGoogleToSquattedAccount(userId: string, googleId: string): Promise<UserDocument> {
    const updated = await this.takeOverUnverified({ _id: userId }, googleId);
    if (!updated) {
      throw new NotFoundException(appError('USER_NOT_FOUND'));
    }
    await this.announceStatusWritten(userId);
    return updated;
  }

  /**
   * Google merchant sign-up taking over a merchant row that registered by
   * email and never verified it (Google proves the address, so the name is
   * the Google owner's; the caller passes a referral code only when the row
   * has none). Inside the sign-up transaction. Null when the row is no longer
   * a PENDING, unverified merchant (verified or changed meanwhile): the
   * caller refuses and aborts. The account is ACTIVE only once the caller's
   * transaction commits, so the caller announces it then
   * (`announceStatusWritten`), never this write.
   */
  async takeOverPendingMerchant(
    userId: string,
    googleId: string,
    profile: TakeOverProfile,
    session: ClientSession,
  ): Promise<UserDocument | null> {
    const updated = await this.takeOverUnverified(
      {
        _id: userId,
        role: UserRole.MERCHANT,
        status: UserStatus.PENDING,
        isEmailVerified: false,
      },
      googleId,
      profile,
      session,
    );
    return updated;
  }

  /**
   * The one take-over write: Google linked, the address verified, the account
   * ACTIVE, the squatter's password gone and every session it opened ended.
   */
  private async takeOverUnverified(
    filter: FilterQuery<UserDocument>,
    googleId: string,
    extra: Partial<TakeOverProfile> = {},
    session?: ClientSession,
  ): Promise<UserDocument | null> {
    const updated = await this.userModel
      .findOneAndUpdate(
        { ...filter, deletedAt: null },
        {
          $set: {
            ...extra,
            googleId,
            authProvider: 'google',
            isEmailVerified: true,
            status: UserStatus.ACTIVE,
            // With the bump below: the squatter's refresh tokens, including
            // ones that do not record their version, are ended.
            lastTokenInvalidation: new Date(),
          },
          $inc: { tokenRevocationVersion: 1 },
          $unset: { password: '' },
        },
        { new: true, ...(session ? { session } : {}) },
      )
      .exec();
    return updated;
  }

  async createGoogleUser(data: GoogleUserData): Promise<UserDocument> {
    const saved = await this.saveGoogleUser(data, UserRole.CONSUMER);
    return saved;
  }

  /**
   * A merchant who signed up with Google, inside the sign-up transaction that
   * also writes its establishment. ACTIVE and verified: Google proved the
   * email; the establishment still waits for the admin review.
   */
  async createGoogleMerchant(
    data: GoogleUserData & { phoneNumber: string },
    session: ClientSession,
  ): Promise<UserDocument> {
    const saved = await this.saveGoogleUser(data, UserRole.MERCHANT, session);
    return saved;
  }

  private async saveGoogleUser(
    data: GoogleUserData & { phoneNumber?: string },
    role: UserRole.CONSUMER | UserRole.MERCHANT,
    session?: ClientSession,
  ): Promise<UserDocument> {
    const doc = new this.userModel({
      googleId: data.googleId,
      email: data.email.trim().toLowerCase(),
      firstName: data.firstName,
      lastName: data.lastName,
      ...(data.picture ? { profileImage: data.picture } : {}),
      ...(data.referredByCode ? { referredByCode: data.referredByCode } : {}),
      ...(data.phoneNumber ? { phoneNumber: data.phoneNumber } : {}),
      authProvider: 'google',
      role,
      status: UserStatus.ACTIVE,
      isEmailVerified: true,
      isPhoneVerified: false,
    });
    const saved = await (session ? doc.save({ session }) : doc.save());
    return saved;
  }

  // ─── Organization / Location Manager Methods ──────────────────────────────

  /**
   * Create a location manager user for multi-location org support.
   * The password MUST be pre-hashed by the caller (invitation service).
   * This method does NOT hash the password again.
   */
  async createLocationManager(data: {
    email: string;
    password: string;
    firstName: string;
    lastName: string;
    role: UserRole;
    status: UserStatus;
    isEmailVerified: boolean;
    organizationId: string;
    assignedEstablishmentId: string;
    phoneNumber?: string;
  }): Promise<UserDocument> {
    const doc = new this.userModel({
      email: data.email,
      password: data.password,
      firstName: data.firstName,
      lastName: data.lastName,
      role: data.role,
      status: data.status,
      isEmailVerified: data.isEmailVerified,
      organizationId: new Types.ObjectId(data.organizationId),
      assignedEstablishmentId: new Types.ObjectId(data.assignedEstablishmentId),
      ...(data.phoneNumber ? { phoneNumber: data.phoneNumber } : {}),
    });
    const saved = await doc.save();
    return saved;
  }
}
