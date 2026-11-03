import type { AppLocale } from '../../common/i18n/request-locale';
import type { CreateUserDto } from '../DTO/create-user.dto';
import type { UpdateUserDto } from '../DTO/update-user.dto';
import type { UserDocument, UserRole, UserStatus, User } from '../schemas/user.schema';

/**
 * What a server-side workflow passes to UsersService.create. `role` is chosen
 * by that workflow - public sign-up resolves it with
 * resolvePublicRegistrationRole, the admin bootstrap sets ADMIN - and is never
 * copied unchecked from an HTTP body.
 */
export type CreateUserData = Omit<CreateUserDto, 'role'> & {
  role?: UserRole | undefined;
  emailVerificationToken?: string | undefined;
  emailVerificationExpires?: Date | undefined;
  profileImage?: string | undefined;
  /** The app language at sign-up; stored as preferences.language (email language). */
  language?: AppLocale | undefined;
};

/**
 * Interface for Users Service
 *
 * Abstraction layer for user management operations.
 * Enables dependency inversion and facilitates testing with mocks.
 *
 * @enterprise-pattern Dependency Inversion Principle (SOLID)
 * @testing Enables easy mocking and substitution in unit tests
 */
export interface IUsersService {
  /**
   * Create a new user account
   * @param createUserDto User creation data
   * @param auditData Optional audit information (IP, user agent)
   * @returns Created user document
   */
  create(
    createUserDto: CreateUserData,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<UserDocument>;

  /**
   * Find all users with pagination
   */
  findAll(
    page?: number,
    limit?: number,
    includeDeleted?: boolean,
  ): Promise<{
    users: User[];
    total: number;
    pagination: {
      page: number;
      limit: number;
      totalPages: number;
      hasNext: boolean;
      hasPrev: boolean;
    };
  }>;

  /**
   * Find user by ID
   */
  findOne(id: string, includeDeleted?: boolean): Promise<User>;

  /**
   * Find user by email
   */
  findByEmail(email: string): Promise<UserDocument | null>;

  /**
   * Find user by ID (alternative signature for MFA service)
   */
  findById(id: string): Promise<UserDocument | null>;

  /**
   * Find user with refresh tokens included
   */
  findOneWithTokens(id: string): Promise<User>;

  /**
   * Verify user email address. Returns the status afterwards, or null when the
   * link was already used or replaced (nothing written).
   */
  verifyEmail(userId: string, token?: string): Promise<UserStatus | null>;

  /**
   * Update email verification token
   */
  updateEmailVerificationToken(userId: string, token: string, expires: Date): Promise<void>;

  /**
   * Update user password
   */
  updatePassword(
    userId: string,
    newPassword: string,
    currentPassword?: string,
    auditData?: { ipAddress: string; userAgent: string },
  ): Promise<void>;

  /**
   * Atomically set a new hashed password and clear requiresPasswordChange.
   * Used by the force-password-change flow for admin-created accounts.
   */
  completePasswordChange(userId: string, hashedPassword: string): Promise<void>;

  /**
   * Update user profile
   */
  update(id: string, updateUserDto: UpdateUserDto): Promise<User>;

  /**
   * Update user status
   */
  updateStatus(id: string, status: UserStatus): Promise<User>;

  // REMOVED: addRefreshToken / removeRefreshToken / clearAllRefreshTokens.
  // They maintained the plaintext `user.refreshTokens` array, which no auth
  // path read. Revocation lives in TokenService against the hashed
  // RefreshToken collection. See the note on user.schema.ts.

  /**
   * Mark token invalidation timestamp (for token rotation)
   */
  markTokenInvalidation(userId: string): Promise<void>;

  /**
   * Increment token revocation version (force logout from all devices)
   */
  incrementTokenRevocationVersion(userId: string): Promise<number>;

  /**
   * Update last login information
   */
  updateLastLogin(
    userId: string,
    ipAddress: string,
    userAgent: string,
    location?: string,
  ): Promise<void>;

  /**
   * Atomic increment of the failed-login audit counter.
   * Lockout decisions are owned by AuthSecurityService (Redis).
   */
  incrementFailedLoginAttempts(userId: string, ipAddress: string, userAgent: string): Promise<void>;

  /**
   * Reset failed login attempts
   */
  resetFailedLoginAttempts(userId: string): Promise<void>;

  /**
   * Check if account is locked
   */
  isAccountLocked(userId: string): Promise<boolean>;

  /**
   * Soft delete user (GDPR compliant)
   */
  softDelete(
    id: string,
    reason: string,
    auditData: { ipAddress: string; userAgent: string },
  ): Promise<void>;

  /**
   * Restore soft-deleted user
   */
  restore(
    id: string,
    auditData: { ipAddress: string; userAgent: string },
    adminContext?: { adminId: string; adminEmail: string },
  ): Promise<User>;
}

/**
 * Injection token for IUsersService
 * Use this token in constructor injection instead of the concrete class
 *
 * @example
 * constructor(@Inject(USERS_SERVICE_TOKEN) private readonly usersService: IUsersService) {}
 */
export const USERS_SERVICE_TOKEN = Symbol('IUsersService');
