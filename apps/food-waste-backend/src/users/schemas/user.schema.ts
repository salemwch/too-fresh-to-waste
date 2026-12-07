import { UserRole, UserStatus } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { applyStandardSchemaConfig } from 'src/common/utils/schema-config.util';

import { ConsentType, ConsentStatus, LegalBasis } from '../interfaces/privacy-consent.interface';

// Import and re-export UserRole and UserStatus from centralized location
// This maintains backward compatibility for any remaining imports from this file
export { UserRole, UserStatus };

// Interface for audit log entry details
export interface IAuditLogDetails {
  registrationMethod?: string | undefined;
  location?: string | undefined;
  method?: string | undefined;
  reason?: string | undefined;
  unlockedBy?: string | undefined;
  attempt?: number | undefined;
  maxAttempts?: number | undefined;
  deviceInfo?: string | undefined;
  deviceId?: string | undefined;
  excludedSession?: string | undefined;
  sessionId?: string | undefined;
  previousValue?: string | undefined;
  newValue?: string | undefined;
  ipv6?: string | undefined;
  userAgent?: string | undefined;
  referrer?: string | undefined;
  feature?: string | undefined;
  module?: string | undefined;
  action?: string | undefined;
  result?: string | undefined;
  errorCode?: string | undefined;
  duration?: number | undefined;
  timestamp?: Date | undefined;
  updatedFields?: string[] | undefined;
  changes?: Record<string, unknown> | undefined;
  resetTo?: string | undefined;
  source?: string | undefined;
  metadata?: Record<string, string | number | boolean> | undefined;
  // Allow additional dynamic fields for flexible audit logging
  [key: string]: string | number | boolean | Date | string[] | Record<string, unknown> | undefined;
}

export type UserDocument = User & Document;

@Schema({ timestamps: true })
export class User {
  @Prop({ required: true })
  email!: string;

  @Prop({ type: String })
  password?: string;

  @Prop({ type: String, enum: ['local', 'google', 'facebook', 'apple'], default: 'local' })
  authProvider!: string;

  @Prop({ type: String })
  googleId?: string;

  @Prop({ required: false, default: '' })
  firstName: string = '';

  @Prop({ required: false, default: '' })
  lastName: string = '';

  @Prop()
  phoneNumber?: string;

  @Prop({ type: String, enum: UserRole, default: UserRole.CONSUMER })
  role!: UserRole;

  @Prop({ type: Types.ObjectId, ref: 'Organization' })
  organizationId?: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment' })
  assignedEstablishmentId?: Types.ObjectId;

  @Prop({ type: String, enum: UserStatus, default: UserStatus.PENDING })
  status!: UserStatus;

  @Prop({ default: false })
  isEmailVerified!: boolean;

  @Prop({ default: false })
  isPhoneVerified!: boolean;

  @Prop()
  avatar?: string;

  @Prop({
    type: {
      street: String,
      city: String,
      postalCode: String,
      country: String,
      coordinates: {
        type: { type: String, enum: ['Point'] },
        coordinates: { type: [Number], default: undefined },
      },
    },
  })
  address?:
    | {
        street: string;
        city: string;
        postalCode: string;
        country: string;
        coordinates?:
          | {
              type: string;
              coordinates: [number, number];
            }
          | undefined;
      }
    | undefined;

  /**
   * REMOVED — `refreshTokens: string[]`.
   *
   * This held refresh tokens as **plaintext**. It was written on login/logout
   * but never read for authentication: `auth.service.refreshTokens()` validates
   * exclusively against the `RefreshToken` collection, which stores a SHA-256
   * hash (`token.service.ts`) plus rotation, family-theft detection and TTLs.
   *
   * That made it pure downside. A raw token from this array is still a working
   * credential — validation hashes whatever is presented and looks it up — so a
   * database dump handed out live bearer tokens in exchange for nothing.
   *
   * Removal is behaviour-neutral by construction; the field had no readers.
   * Existing documents are cleaned up by
   * `scripts/migrations/unset-legacy-refresh-tokens.ts`.
   *
   * If you need per-session revocation, use the RefreshToken collection —
   * it already supports it. Do not reintroduce a token array here.
   */

  /**
   * Token Security Tracking
   * Timestamp of last security event requiring token invalidation
   * Used to prevent token fixation attacks by rejecting tokens
   * issued before this timestamp
   */
  @Prop()
  lastTokenInvalidation?: Date;

  /**
   * Global token revocation - force logout from all devices
   * Incremented on password change, account compromise, etc.
   */
  @Prop({ default: 0 })
  tokenRevocationVersion!: number;

  @Prop()
  emailVerificationToken?: string;

  @Prop()
  emailVerificationExpires?: Date;

  @Prop()
  phoneVerificationCode?: string;

  @Prop()
  phoneVerificationExpires?: Date;

  @Prop({ default: 0 })
  phoneVerificationAttempts?: number;

  @Prop()
  passwordResetToken?: string;

  @Prop()
  passwordResetExpires?: Date;

  @Prop({ default: Date.now })
  lastLoginAt?: Date;
  @Prop({ type: String, default: null })
  profileImage!: string;

  /** null = choice not yet made, true = anonymous, false = show real name */
  @Prop({ type: Boolean, default: null })
  leaderboardAnonymous!: boolean | null;

  @Prop({ type: Number, default: 0 })
  listingStreak!: number;

  @Prop({ type: Number, default: 0 })
  longestStreak!: number;

  /**
   * YYYY-MM-DD in Africa/Tunis timezone: the last calendar day an offer was
   * created, or the last day a streak freeze covered. See
   * sustainability/utils/listing-streak.ts.
   */
  @Prop({ type: String, default: null })
  lastListedDate!: string | null;

  @Prop({ type: Number, default: 0 })
  streakFreezeCount!: number;

  @Prop({ type: Boolean, default: false })
  requiresPasswordChange!: boolean;

  @Prop({ type: [String], default: [] })
  permissions!: string[];

  @Prop({ type: String })
  invitedBy?: string;

  // Mongoose timestamps automatically adds these fields
  createdAt?: Date;
  updatedAt?: Date;

  @Prop({
    type: {
      defaultLocation: {
        latitude: Number,
        longitude: Number,
      },
      searchRadius: { type: Number, default: 5000 },
      savedLocations: [
        {
          id: String,
          name: String,
          coordinates: {
            latitude: Number,
            longitude: Number,
          },
          address: {
            street: String,
            city: String,
            postalCode: String,
            country: String,
            formattedAddress: String,
          },
          category: { type: String, enum: ['home', 'work', 'favorite', 'other'] },
          createdAt: { type: Date, default: Date.now },
        },
      ],
      locationHistory: [
        {
          coordinates: {
            latitude: Number,
            longitude: Number,
          },
          timestamp: { type: Date, default: Date.now },
          accuracy: Number,
          source: { type: String, enum: ['gps', 'network', 'passive', 'manual', 'ip'] },
        },
      ],
      autoDetectLocation: { type: Boolean, default: true },
      shareLocation: { type: Boolean, default: true },
    },
  })
  locationPreferences?: {
    defaultLocation?:
      | {
          latitude: number;
          longitude: number;
        }
      | undefined;
    searchRadius: number;
    savedLocations: Array<{
      id: string;
      name: string;
      coordinates: {
        latitude: number;
        longitude: number;
      };
      address: {
        street?: string | undefined;
        city: string;
        postalCode: string;
        country: string;
        formattedAddress?: string | undefined;
      };
      category: 'home' | 'work' | 'favorite' | 'other';
      createdAt: Date;
    }>;
    locationHistory: Array<{
      coordinates: {
        latitude: number;
        longitude: number;
      };
      timestamp: Date;
      accuracy: number;
      source: 'gps' | 'network' | 'passive' | 'manual' | 'ip';
    }>;
    autoDetectLocation: boolean;
    shareLocation: boolean;
  };

  // 🇹🇳 Tunisia + 🌍 International Privacy Compliance Fields
  @Prop({
    type: {
      // 🇹🇳 Tunisia Base Compliance (Law No. 2004-63)
      tunisianCompliance: {
        dataProcessingConsent: { type: Boolean, default: false },
        locationTrackingConsent: { type: Boolean, default: false },
        communicationConsent: { type: Boolean, default: false },
        consentGivenAt: Date,
        consentVersion: String,
        legalBasisTunisia: { type: String, enum: Object.values(LegalBasis) },
      },

      // 🌍 International Extended Compliance (GDPR/CCPA)
      internationalCompliance: {
        marketingOptIn: { type: Boolean, default: false },
        analyticsOptIn: { type: Boolean, default: false },
        thirdPartySharing: { type: Boolean, default: false },
        profilingOptIn: { type: Boolean, default: false },
        cookiesConsent: { type: Boolean, default: false },
        gdprConsentGiven: { type: Boolean, default: false },
        ccpaOptOutRequested: { type: Boolean, default: false },
      },

      // Consent Records
      consentRecords: [
        {
          consentType: { type: String, enum: Object.values(ConsentType) },
          status: { type: String, enum: Object.values(ConsentStatus) },
          legalBasis: { type: String, enum: Object.values(LegalBasis) },
          givenAt: Date,
          withdrawnAt: Date,
          expiresAt: Date,
          ipAddress: String,
          userAgent: String,
          consentVersion: String,
          processingPurpose: String,
          dataCategories: [String],
          retentionPeriod: Number,
          thirdParties: [String],
        },
      ],

      // Data Subject Rights
      dataSubjectRights: {
        dataPortabilityRequested: { type: Boolean, default: false },
        deletionRequested: { type: Boolean, default: false },
        restrictionRequested: { type: Boolean, default: false },
        objectionRequested: { type: Boolean, default: false },
        lastExportDate: Date,
        pendingRequests: [String],
      },

      // Compliance Metadata
      lastPrivacyPolicyUpdate: Date,
      lastConsentRefresh: Date,
      privacyOfficerNotified: { type: Boolean, default: false },
    },
    default: () => ({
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
    }),
  })
  privacySettings?: {
    tunisianCompliance: {
      dataProcessingConsent: boolean;
      locationTrackingConsent: boolean;
      communicationConsent: boolean;
      consentGivenAt?: Date;
      consentVersion?: string;
      legalBasisTunisia?: LegalBasis;
    };
    internationalCompliance: {
      marketingOptIn: boolean;
      analyticsOptIn: boolean;
      thirdPartySharing: boolean;
      profilingOptIn: boolean;
      cookiesConsent: boolean;
      gdprConsentGiven: boolean;
      ccpaOptOutRequested: boolean;
    };
    consentRecords: Array<{
      consentType: ConsentType;
      status: ConsentStatus;
      legalBasis: LegalBasis;
      givenAt: Date;
      withdrawnAt?: Date;
      expiresAt?: Date;
      ipAddress: string;
      userAgent: string;
      consentVersion: string;
      processingPurpose: string;
      dataCategories: string[];
      retentionPeriod: number;
      thirdParties?: string[];
    }>;
    dataSubjectRights: {
      dataPortabilityRequested: boolean;
      deletionRequested: boolean;
      restrictionRequested: boolean;
      objectionRequested: boolean;
      lastExportDate?: Date;
      pendingRequests: string[];
    };
    lastPrivacyPolicyUpdate?: Date;
    lastConsentRefresh?: Date;
    privacyOfficerNotified: boolean;
  };

  @Prop({ type: String, default: null })
  referredByCode?: string | null;

  // Soft Delete Fields
  @Prop({ default: null })
  deletedAt?: Date;

  @Prop()
  deletionReason?: string;

  @Prop({ default: false })
  isAnonymized!: boolean;

  @Prop()
  anonymizedAt?: Date;

  /**
   * When `admin.user.deleted` (hardDelete) was published for this anonymised
   * account, for its listeners to erase what lives elsewhere (order delivery
   * addresses, sessions, device tokens). Null on an anonymised row means not
   * yet: the daily ClosedAccountAnonymizationTask publishes it until it goes
   * through (publish failure, crash after the write, rows the migration
   * anonymised). It records publication; the in-process bus does not wait
   * for the listeners themselves.
   */
  @Prop({ type: Date, default: null })
  erasureNotifiedAt?: Date | null;

  /**
   * When the welcome email was claimed for this account (`claimWelcomeEmail`,
   * a compare-and-set): at most one welcome, whichever sign-up path made the
   * account usable first. Null: not sent.
   */
  @Prop({ type: Date, default: null })
  welcomeEmailSentAt?: Date | null;

  // Security & Audit Fields
  @Prop({
    type: [
      {
        action: String,
        timestamp: { type: Date, default: Date.now },
        ipAddress: String,
        userAgent: String,
        details: Object,
      },
    ],
    default: [],
  })
  auditLog!: Array<{
    action: string;
    timestamp: Date;
    ipAddress: string;
    userAgent: string;
    details: IAuditLogDetails;
  }>;

  @Prop({ default: 0 })
  noShowCount!: number;

  @Prop({ default: 0 })
  failedLoginAttempts!: number;

  @Prop()
  accountLockedUntil?: Date;

  @Prop({
    type: [
      {
        ipAddress: String,
        userAgent: String,
        timestamp: { type: Date, default: Date.now },
        location: String,
      },
    ],
    default: [],
  })
  loginHistory!: Array<{
    ipAddress: string;
    userAgent: string;
    timestamp: Date;
    location?: string | undefined;
  }>;

  // Multi-Factor Authentication (MFA) Settings
  @Prop({
    type: {
      isEnabled: { type: Boolean, default: false },
      methods: [
        {
          type: { type: String, enum: ['totp', 'sms', 'email', 'backup_codes'] },
          isActive: { type: Boolean, default: false },
          secret: String, // For TOTP
          backupCodes: [String], // Encrypted backup codes
          phoneNumber: String, // For SMS
          email: String, // For email
          createdAt: { type: Date, default: Date.now },
          lastUsedAt: Date,
          verified: { type: Boolean, default: false },
        },
      ],
      lastAuthAt: Date,
      requireForSensitiveActions: { type: Boolean, default: true },
      trustDeviceDays: { type: Number, default: 30 },
      // Additional fields for MFA service compatibility
      pendingTotpSecret: String,
      // When the pending secret was made: it is confirmed within ten minutes or not at all.
      pendingTotpCreatedAt: Date,
      totpSecret: String,
      backupCodes: [String],
    },
  })
  mfaSettings?: {
    isEnabled: boolean;
    methods: Array<{
      type: 'totp' | 'sms' | 'email' | 'backup_codes';
      isActive: boolean;
      secret?: string;
      backupCodes?: string[];
      phoneNumber?: string;
      email?: string;
      createdAt: Date;
      lastUsedAt?: Date;
      verified: boolean;
    }>;
    lastAuthAt?: Date;
    requireForSensitiveActions: boolean;
    trustDeviceDays: number;
    // Additional fields for MFA service compatibility
    pendingTotpSecret?: string;
    pendingTotpCreatedAt?: Date;
    totpSecret?: string;
    backupCodes?: string[];
  };

  // Trusted Devices Management
  @Prop({
    type: [
      {
        deviceId: String,
        deviceFingerprint: String,
        deviceName: String,
        platform: String,
        browser: String,
        ipAddress: String,
        userAgent: String,
        isTrusted: { type: Boolean, default: false },
        trustedAt: Date,
        lastUsedAt: { type: Date, default: Date.now },
        expiresAt: Date,
        location: String,
        revokedAt: Date,
        revokedReason: String,
      },
    ],
    default: [],
  })
  trustedDevices!: Array<{
    deviceId: string;
    deviceFingerprint: string;
    deviceName: string;
    platform: string;
    browser: string;
    ipAddress: string;
    userAgent: string;
    isTrusted: boolean;
    trustedAt?: Date | undefined;
    lastUsedAt: Date;
    expiresAt?: Date | undefined;
    location?: string | undefined;
    revokedAt?: Date | undefined;
    revokedReason?: string | undefined;
  }>;

  // Enhanced Security Settings
  @Prop({
    type: {
      passwordStrength: {
        score: { type: Number, min: 0, max: 4 },
        feedback: [String],
        lastChecked: Date,
      },
      securityQuestions: [
        {
          question: String,
          answerHash: String, // Hashed answer
          createdAt: { type: Date, default: Date.now },
        },
      ],
      backupEmail: String,
      recoveryPhrase: String, // Encrypted
      lastPasswordChange: Date,
      passwordHistory: [String], // Hashed previous passwords
      requirePasswordChangeAt: Date,
      loginNotifications: { type: Boolean, default: true },
      suspiciousActivityNotifications: { type: Boolean, default: true },
    },
  })
  securitySettings?: {
    passwordStrength: {
      score: number;
      feedback: string[];
      lastChecked?: Date;
    };
    securityQuestions: Array<{
      question: string;
      answerHash: string;
      createdAt: Date;
    }>;
    backupEmail?: string;
    recoveryPhrase?: string;
    lastPasswordChange?: Date;
    passwordHistory: string[];
    requirePasswordChangeAt?: Date;
    loginNotifications: boolean;
    suspiciousActivityNotifications: boolean;
  };

  // User Preferences Management
  @Prop({
    type: {
      // App Preferences
      theme: { type: String, enum: ['light', 'dark', 'auto'], default: 'auto' },
      language: { type: String, default: 'en' },
      timezone: { type: String, default: 'UTC' },
      currency: { type: String, default: 'USD' },

      // Notification Preferences
      notifications: {
        email: {
          marketing: { type: Boolean, default: false },
          orderUpdates: { type: Boolean, default: true },
          newOffers: { type: Boolean, default: true },
          weeklyDigest: { type: Boolean, default: false },
          securityAlerts: { type: Boolean, default: true },
        },
        push: {
          orderUpdates: { type: Boolean, default: true },
          nearbyOffers: { type: Boolean, default: true },
          favoriteStoreOffers: { type: Boolean, default: true },
          newMessages: { type: Boolean, default: true },
        },
        sms: {
          orderConfirmation: { type: Boolean, default: false },
          securityAlerts: { type: Boolean, default: true },
        },
      },

      // Privacy Preferences
      privacy: {
        profileVisibility: {
          type: String,
          enum: ['public', 'friends', 'private'],
          default: 'private',
        },
        showOnlineStatus: { type: Boolean, default: false },
        allowDataAnalytics: { type: Boolean, default: false },
        allowPersonalization: { type: Boolean, default: true },
      },

      // Search & Discovery Preferences
      discovery: {
        maxDistance: { type: Number, default: 5000 }, // meters
        preferredCategories: [String],
        excludedCategories: [String],
        minDiscount: { type: Number, default: 0 },
        showExpiringSoon: { type: Boolean, default: true },
        autoSaveSearches: { type: Boolean, default: false },
      },
    },
  })
  preferences?: {
    theme: 'light' | 'dark' | 'auto';
    language: string;
    timezone: string;
    currency: string;
    notifications: {
      email: {
        marketing: boolean;
        orderUpdates: boolean;
        newOffers: boolean;
        weeklyDigest: boolean;
        securityAlerts: boolean;
      };
      push: {
        orderUpdates: boolean;
        nearbyOffers: boolean;
        favoriteStoreOffers: boolean;
        newMessages: boolean;
      };
      sms: {
        orderConfirmation: boolean;
        securityAlerts: boolean;
      };
    };
    privacy: {
      profileVisibility: 'public' | 'friends' | 'private';
      showOnlineStatus: boolean;
      allowDataAnalytics: boolean;
      allowPersonalization: boolean;
    };
    discovery: {
      maxDistance: number;
      preferredCategories: string[];
      excludedCategories: string[];
      minDiscount: number;
      showExpiringSoon: boolean;
      autoSaveSearches: boolean;
    };
  };
}

export const UserSchema = SchemaFactory.createForClass(User);

// ============================================
// PRE-VALIDATE HOOK: Sanitize invalid GeoJSON coordinates
// ============================================
// MUST run in pre('validate'), NOT pre('save').
// Mongoose execution order: pre('validate') → validate → pre('save') → save.
// If placed in pre('save'), validation fails first and this hook never runs.
UserSchema.pre('validate', function (next) {
  const doc = this as UserDocument;
  const coords = doc.address?.coordinates;
  if (coords) {
    const innerCoords = coords.coordinates;
    const hasValidCoords =
      Array.isArray(innerCoords) &&
      innerCoords.length === 2 &&
      typeof innerCoords[0] === 'number' &&
      typeof innerCoords[1] === 'number';
    const hasValidType = coords.type === 'Point';

    if (!hasValidCoords || !hasValidType) {
      new Logger('UserSchema').warn(
        `Sanitized invalid address.coordinates for user ${doc._id}: ${JSON.stringify({ type: coords.type, coordinates: innerCoords })}`,
      );
      // Remove the invalid coordinates sub-document and ensure
      // Mongoose sends $unset to MongoDB on save
      if (doc.address) {
        doc.address.coordinates = undefined;
        doc.markModified('address.coordinates');
      }
    }
  }
  next();
});

// ============================================
// 🔧 SCHEMA CONFIGURATION
// ============================================
// ✅ BEST PRACTICE: Use _id only (MongoDB convention)
// Apply standard schema configuration to ensure consistent API responses
applyStandardSchemaConfig(UserSchema);

// ============================================
// 📊 DATABASE INDEXES FOR PERFORMANCE
// ============================================

/**
 * Phone Number Index - Optimizes phone number lookups
 * - Single field index for fast phone number queries
 * - Sparse index (only indexes documents with phoneNumber field)
 * - Supports queries: findOne({ phoneNumber: '+21620123456' })
 */
UserSchema.index({ phoneNumber: 1 }, { sparse: true });

/**
 * Compound Index - Phone Verification Status
 * - Optimizes queries checking phone number AND verification status
 * - Lookup only: `ONE_VERIFIED_PHONE_INDEX` holds the one-account rule
 * - Supports queries: find({ phoneNumber: '...', isPhoneVerified: true })
 */
UserSchema.index({ phoneNumber: 1, isPhoneVerified: 1 }, { sparse: true });

/**
 * One account per verified phone number (owner, 2026-11-07). The database holds
 * the rule; the writers in UsersService check first so the caller gets
 * PHONE_ALREADY_REGISTERED. Unverified numbers may repeat, so typing someone
 * else's number cannot block them, and a closed account frees its number, as
 * email does. `$type: 'string'`: a verified flag with no number is not a claim
 * on a number, and would otherwise collide with every other such row on the
 * null key.
 */
export const ONE_VERIFIED_PHONE_INDEX = {
  fields: { phoneNumber: 1 },
  options: {
    name: 'one_verified_phone',
    unique: true,
    partialFilterExpression: {
      phoneNumber: { $type: 'string' },
      isPhoneVerified: true,
      deletedAt: null,
    },
  },
} as const;
UserSchema.index(ONE_VERIFIED_PHONE_INDEX.fields, ONE_VERIFIED_PHONE_INDEX.options);

/**
 * Phone Verification Expiration Index
 * - Optimizes cleanup jobs that expire old verification codes
 * - TTL-like behavior for manual cleanup operations
 * - Supports queries: find({ phoneVerificationExpires: { $lt: new Date() } })
 */
UserSchema.index({ phoneVerificationExpires: 1 }, { sparse: true });

/**
 * Email Partial Unique Index
 * - Enforces email uniqueness ONLY among non-deleted users (deletedAt is null or missing)
 * - Deleted users (deletedAt = Date) are excluded from the constraint,
 *   allowing re-registration with the same email as a brand-new account
 *
 * A database holding the older `email_1` (unique over every account) is
 * rebuilt to this one by migration 20261106-01, uniqueness held throughout.
 */
UserSchema.index({ email: 1 }, { unique: true, partialFilterExpression: { deletedAt: null } });

/**
 * Compound Index - User Status and Role
 * - Optimizes admin queries filtering by status and role
 * - Supports queries: find({ status: 'active', role: 'merchant' })
 */
UserSchema.index({ status: 1, role: 1 });

/**
 * Audit Log Timestamp Index
 * - Optimizes rate limiting queries on audit logs
 * - Supports queries: find({ 'auditLog.timestamp': { $gte: oneHourAgo } })
 * - Critical for phone verification rate limiting
 */
UserSchema.index({ 'auditLog.timestamp': 1 });

/**
 * =============================================================================
 * ENTERPRISE-GRADE PERFORMANCE INDEXES
 * =============================================================================
 * Added per production readiness audit recommendations
 */

/**
 * Compound Index - Role + Status + Created
 * - Optimizes admin dashboard queries filtering by role and status
 * - Sorted by creation date for pagination
 * - Supports queries: find({ role: 'merchant', status: 'active' }).sort({ createdAt: -1 })
 * - Query pattern: User management, reporting, analytics
 */
UserSchema.index({ role: 1, status: 1, createdAt: -1 });

/**
 * Soft Delete Index
 * - Optimizes queries excluding soft-deleted users
 * - Sparse index (only documents with deletedAt field)
 * - Supports queries: find({ deletedAt: { $exists: true } })
 * - Query pattern: GDPR compliance, data retention policies
 */
UserSchema.index({ deletedAt: 1 }, { sparse: true });

/**
 * Archive Cron Index
 * - Optimizes the nightly archive query: find({ status: 'deleted', deletedAt: { $lte: 30d ago } })
 * - Compound index covers both the status filter and deletedAt range scan
 */
UserSchema.index({ status: 1, deletedAt: 1 }, { sparse: true });

/**
 * Anonymization Index
 * - Optimizes queries for anonymized users
 * - Supports compliance reporting and data audit trails
 * - Query pattern: find({ isAnonymized: true, anonymizedAt: { $gte: startDate } })
 */
UserSchema.index({ isAnonymized: 1, anonymizedAt: 1 }, { sparse: true });

/**
 * Last Login Activity Index
 * - Optimizes queries for user activity tracking and dormant account detection
 * - Supports queries: find({ lastLoginAt: { $lt: thirtyDaysAgo } })
 * - Query pattern: Re-engagement campaigns, security audits
 */
UserSchema.index({ lastLoginAt: 1 }, { sparse: true });

/**
 * Account Lock Security Index
 * - Optimizes queries checking for locked accounts
 * - Sparse index for active locks only
 * - Supports queries: find({ accountLockedUntil: { $gt: new Date() } })
 * - Query pattern: Security monitoring, automated unlock jobs
 */
UserSchema.index({ accountLockedUntil: 1 }, { sparse: true });

/**
 * Failed Login Attempts Index
 * - Optimizes security queries for accounts approaching lockout
 * - Compound with status for active monitoring
 * - Supports queries: find({ failedLoginAttempts: { $gte: 3 }, status: 'active' })
 * - Query pattern: Brute force detection, security dashboards
 */
UserSchema.index({ failedLoginAttempts: 1, status: 1 });

/**
 * Email Verification Pending Index
 * - Optimizes queries for unverified users
 * - Supports automated reminder emails and cleanup jobs
 * - Query pattern: find({ isEmailVerified: false, createdAt: { $lt: sevenDaysAgo } })
 */
UserSchema.index({ isEmailVerified: 1, createdAt: -1 });

/**
 * Geospatial 2dsphere Index - User Address Coordinates
 * - Enables geospatial queries for user location-based features
 * - Supports $near, $geoWithin, $geoIntersects operators
 * - Query pattern: find({ 'address.coordinates': { $near: { $geometry: point } } })
 * - Use case: User proximity searches, delivery radius calculation
 * - Strategy: Coordinate format [longitude, latitude] per GeoJSON standard
 */
/*
 * No `sparse: true` here. MongoDB rejects an index that sets both `sparse` and
 * `partialFilterExpression` ("cannot mix ... options"), so this index previously
 * failed to build in every environment and user geo queries had no index at all.
 * It went unnoticed because index creation was never verified per key — only
 * counted. `partialFilterExpression` already restricts which documents are
 * indexed, and is the option MongoDB recommends over `sparse`.
 * Ref: https://www.mongodb.com/docs/manual/core/index-partial/
 */
UserSchema.index(
  { 'address.coordinates': '2dsphere' },
  {
    partialFilterExpression: {
      'address.coordinates.type': { $eq: 'Point' },
      'address.coordinates.coordinates': { $exists: true },
    },
  },
);

/**
 * MFA Status Index
 * - Optimizes queries for MFA-enabled users
 * - Supports security compliance reporting
 * - Query pattern: find({ 'mfaSettings.isEnabled': true })
 */
UserSchema.index({ 'mfaSettings.isEnabled': 1 });

/**
 * Privacy Compliance Index
 * - Optimizes GDPR/CCPA compliance queries
 * - Tracks consent status and data subject rights
 * - Query pattern: find({ 'privacySettings.dataSubjectRights.deletionRequested': true })
 */
UserSchema.index(
  {
    'privacySettings.dataSubjectRights.deletionRequested': 1,
    'privacySettings.dataSubjectRights.dataPortabilityRequested': 1,
  },
  { sparse: true },
);

/**
 * Google Sign-In Identity Index
 * - Prevents duplicate Google accounts (one googleId = one user)
 * - Sparse: only indexes documents where googleId is set
 */
UserSchema.index({ googleId: 1 }, { unique: true, sparse: true });

/**
 * Organization Membership Index
 * - Enables fast lookup of all users belonging to an organization
 * - Sparse: only indexes location managers and org owners
 * - Query pattern: find({ organizationId: new Types.ObjectId(orgId) })
 */
UserSchema.index({ organizationId: 1 }, { sparse: true });
