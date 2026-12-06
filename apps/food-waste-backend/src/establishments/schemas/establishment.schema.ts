import {
  DEFAULT_ESTABLISHMENT_LOCATION_SOURCE,
  EstablishmentType,
  EstablishmentStatus,
  ESTABLISHMENT_LOCATION_SOURCES,
  type EstablishmentLocationSource,
  ESTABLISHMENT_SUSPENSION_KINDS,
  ORDER_CANCELLATION_CODES,
  type EstablishmentSuspensionKind,
  type OrderCancellationCode,
} from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Type } from 'class-transformer';
import { isEmail, ValidateNested } from 'class-validator';
import { Document, Types, Query } from 'mongoose';

import { applySoftDeleteFilter } from '../../common/utils/soft-delete-aggregate.util';
import { CoordinatesDto } from '../DTO/cordinates.dto';
import { PUBLIC_SLUG_INDEX } from '../utils/public-slug.util';

export type EstablishmentDocument = Establishment & Document;

// Re-export enums for backward compatibility
export { EstablishmentType, EstablishmentStatus };

export interface BusinessHours {
  monday: { open: string; close: string; closed: boolean };
  tuesday: { open: string; close: string; closed: boolean };
  wednesday: { open: string; close: string; closed: boolean };
  thursday: { open: string; close: string; closed: boolean };
  friday: { open: string; close: string; closed: boolean };
  saturday: { open: string; close: string; closed: boolean };
  sunday: { open: string; close: string; closed: boolean };
}

export interface Address {
  street: string;
  city: string;
  postalCode: string;
  country: string;
  coordinates: {
    type: string;
    coordinates: [number, number];
  };
}

/**
 * Document metadata for tracking uploaded files
 */
export interface DocumentMetadata {
  fileName: string;
  fileSize: number;
  mimeType: string;
  uploadedAt: Date;
  uploadedBy?: string | undefined;
  verified?: boolean | undefined;
  verifiedAt?: Date | undefined;
  verifiedBy?: string | undefined;
  expiryDate?: Date | undefined;
  notes?: string | undefined;
}

/**
 * Enterprise-grade legal documents structure
 * Supports both document IDs/numbers and uploaded file URLs
 */
export interface LegalDocuments {
  // Business registration numbers (text)
  siret?: string | undefined;
  license?: string | undefined;
  vatNumber?: string | undefined;

  // Uploaded document URLs with metadata
  businessLicenseUrl?: string | undefined;
  businessLicenseMetadata?: DocumentMetadata | undefined;

  foodSafetyLicenseUrl?: string | undefined;
  foodSafetyLicenseMetadata?: DocumentMetadata | undefined;

  insuranceDocumentUrl?: string | undefined;
  insuranceDocumentMetadata?: DocumentMetadata | undefined;

  taxCertificateUrl?: string | undefined;
  taxCertificateMetadata?: DocumentMetadata | undefined;

  ownerIdDocumentUrl?: string | undefined;
  ownerIdDocumentMetadata?: DocumentMetadata | undefined;

  // Additional documents
  additionalDocuments?:
    | Array<{
        /** Set by Mongoose on every entry it saves; absent on an entry written by hand. */
        _id?: Types.ObjectId;
        type: string;
        url: string;
        metadata: DocumentMetadata;
      }>
    | undefined;
}

/** An administrator's stop of a shop's publications: see `Establishment.publishingStop`. */
export interface PublishingStop {
  /** The shop's calendar day it holds for (Tunis, `YYYY-MM-DD`). */
  date: string;
  at: Date;
  /** The administrator who cancelled. */
  by: Types.ObjectId;
  /** The offer they cancelled. */
  offerId: Types.ObjectId;
}

/** A store's stop: see `Establishment.tradingStop`. */
export interface TradingStop {
  code: OrderCancellationCode;
  /** When the store stopped: the trial or period end, or the suspension. */
  at: Date;
  /** Admin suspensions only. */
  kind?: EstablishmentSuspensionKind | undefined;
  cancelOpenOrders: boolean;
  /** The admin's reason; the stored text of each cancelled order's reason. */
  reason?: string | undefined;
  settledAt?: Date | undefined;
  /** The last settle that left orders it could not cancel; the sweep takes the least recently tried first. */
  lastTriedAt?: Date | undefined;
}

/** A shop's own pause: see `Establishment.ordersPause`. */
export interface OrdersPause {
  at: Date;
  /** The owner or location manager who paused it. */
  by: Types.ObjectId;
}

/** The hold of a shop whose owner's account is not ACTIVE: see `Establishment.ownerHold`. */
export interface OwnerHold {
  at: Date;
  /** The owner's account status the hold was written for (`UserStatus`), for support. */
  status: string;
}

@Schema({ timestamps: true })
export class Establishment {
  @Prop({ required: true, trim: true, minlength: 2, maxlength: 100 })
  name!: string;

  @Prop({ required: true, trim: true, maxlength: 500 })
  description!: string;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  ownerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Organization' })
  organizationId?: Types.ObjectId;

  @Prop({ type: String, enum: EstablishmentType, required: true })
  type!: EstablishmentType;

  @Prop({ type: String, enum: EstablishmentStatus, default: EstablishmentStatus.PENDING })
  status!: EstablishmentStatus;

  @ValidateNested()
  @Type(() => CoordinatesDto)
  coordinates!: CoordinatesDto;
  @Prop({
    required: true,
    type: {
      street: { type: String, required: true },
      city: { type: String, required: true },
      postalCode: { type: String, required: true },
      country: { type: String, required: true },
      coordinates: {
        type: { type: String, enum: ['Point'], default: 'Point' },
        coordinates: {
          type: [Number],
          required: true,
          validate: {
            validator(coords: number[]) {
              const [longitude, latitude] = coords;
              return (
                coords.length === 2 &&
                longitude !== undefined &&
                latitude !== undefined &&
                longitude >= -180 &&
                longitude <= 180 &&
                latitude >= -90 &&
                latitude <= 90
              );
            },
            message: 'Invalid coordinates format',
          },
        },
      },
    },
  })
  address!: Address;

  @Prop({
    required: true,
    match: [/^\+?[1-9]\d{1,14}$/, 'Please enter a valid phone number'],
  })
  phoneNumber!: string;

  // The shop's public contact email: given at sign-up, and a shop may remove
  // it (owner, 2026-12-04; PATCH /establishments/:id). The sign-in email is
  // the user's, and stays required there.
  @Prop({
    lowercase: true,
    // The check @IsEmail runs on the user's email (class-validator, validator.js
    // defaults): a merchant sign-up writes the signed-up email here inside its
    // transaction, and the old hand-written pattern refused a plus address, an
    // apostrophe or a long top-level domain, so the whole sign-up failed.
    validate: {
      validator: (value: string) => isEmail(value),
      message: 'Please enter a valid email',
    },
  })
  email?: string;

  @Prop()
  googlePlaceId?: string;

  /**
   * Where the location came from: `google_places` (it has a googlePlaceId) or
   * `manual` (entered by hand at sign-up, no place id; the admin review shows
   * "Added by hand"). No migration: the default hydrates stored documents on
   * read; an aggregate reads them raw, so its readers default it too
   * (EstablishmentMapper).
   */
  @Prop({
    type: String,
    enum: [...ESTABLISHMENT_LOCATION_SOURCES],
    default: DEFAULT_ESTABLISHMENT_LOCATION_SOURCE,
  })
  locationSource!: EstablishmentLocationSource;

  @Prop()
  website?: string;

  @Prop({ type: [String], default: [] })
  images!: string[];

  @Prop({ type: [String], default: [] })
  cuisineTypes!: string[];

  @Prop({
    type: {
      monday: { open: String, close: String, closed: { type: Boolean, default: false } },
      tuesday: { open: String, close: String, closed: { type: Boolean, default: false } },
      wednesday: { open: String, close: String, closed: { type: Boolean, default: false } },
      thursday: { open: String, close: String, closed: { type: Boolean, default: false } },
      friday: { open: String, close: String, closed: { type: Boolean, default: false } },
      saturday: { open: String, close: String, closed: { type: Boolean, default: false } },
      sunday: { open: String, close: String, closed: { type: Boolean, default: false } },
    },
  })
  businessHours?: BusinessHours;

  @Prop({
    type: {
      // Business registration numbers
      siret: String,
      license: String,
      vatNumber: String,

      // Document URLs
      businessLicenseUrl: String,
      businessLicenseMetadata: {
        fileName: String,
        fileSize: Number,
        mimeType: String,
        uploadedAt: Date,
        uploadedBy: String,
        verified: Boolean,
        verifiedAt: Date,
        verifiedBy: String,
        expiryDate: Date,
        notes: String,
      },

      foodSafetyLicenseUrl: String,
      foodSafetyLicenseMetadata: {
        fileName: String,
        fileSize: Number,
        mimeType: String,
        uploadedAt: Date,
        uploadedBy: String,
        verified: Boolean,
        verifiedAt: Date,
        verifiedBy: String,
        expiryDate: Date,
        notes: String,
      },

      insuranceDocumentUrl: String,
      insuranceDocumentMetadata: {
        fileName: String,
        fileSize: Number,
        mimeType: String,
        uploadedAt: Date,
        uploadedBy: String,
        verified: Boolean,
        verifiedAt: Date,
        verifiedBy: String,
        expiryDate: Date,
        notes: String,
      },

      taxCertificateUrl: String,
      taxCertificateMetadata: {
        fileName: String,
        fileSize: Number,
        mimeType: String,
        uploadedAt: Date,
        uploadedBy: String,
        verified: Boolean,
        verifiedAt: Date,
        verifiedBy: String,
        expiryDate: Date,
        notes: String,
      },

      ownerIdDocumentUrl: String,
      ownerIdDocumentMetadata: {
        fileName: String,
        fileSize: Number,
        mimeType: String,
        uploadedAt: Date,
        uploadedBy: String,
        verified: Boolean,
        verifiedAt: Date,
        verifiedBy: String,
        expiryDate: Date,
        notes: String,
      },

      // Additional documents array. `type` is spelled `{ type: String }`: a
      // bare `type: String` made Mongoose read the whole entry as `[String]`,
      // so no additional document could be saved and an establishment holding
      // one could not be saved at all. Each entry has its own `_id`, the id
      // `GET /establishments/:id/documents/additional/url?documentId=` opens.
      additionalDocuments: [
        {
          type: { type: String },
          url: String,
          metadata: {
            fileName: String,
            fileSize: Number,
            mimeType: String,
            uploadedAt: Date,
            uploadedBy: String,
            verified: Boolean,
            verifiedAt: Date,
            verifiedBy: String,
            expiryDate: Date,
            notes: String,
          },
        },
      ],
    },
  })
  legalDocuments?: LegalDocuments;

  @Prop({ default: 0, min: 0, max: 5 })
  averageRating!: number;

  @Prop({ default: 0, min: 0 })
  totalReviews!: number;

  @Prop({ default: 0, min: 0 })
  totalOffers!: number;

  @Prop({ default: 0, min: 0 })
  completedOrders!: number;

  /**
   * Outstanding platform commission, in TND. **The establishment owes this.**
   *
   * Not a balance the merchant holds - the opposite. Every completed order
   * accrues 19% of its food subtotal here, and occasional later orders settle
   * it. Between settlements the merchant is credited the **full** order price,
   * which is the entire point of the model.
   *
   * `default: 0` rather than `required` on purpose: `required` is a write
   * validator only and does nothing for the establishments already stored, so
   * without a default every pre-existing document would hydrate this as
   * `undefined` and the first `$inc` would produce `NaN`.
   *
   * The 50% cap means this cannot be a bare `$inc` - the new value depends on
   * the old one. It is therefore read and written **inside the existing
   * `session.withTransaction()`** in the pickup-confirmation path, where
   * MongoDB's snapshot isolation turns a concurrent update into a write
   * conflict that the transaction retries. Mutating it outside a transaction
   * would silently lose an accrual under PM2 cluster mode.
   *
   * **May be negative**, and there is deliberately no `min: 0`. A negative
   * balance is a credit the merchant holds, which happens when a refunded
   * order's commission had already been collected by an earlier settlement.
   * Clamping it at zero discarded that credit and left the merchant
   * permanently overcharged for a sale that no longer existed. The credit is
   * consumed by subsequent accruals, so it resolves itself as they keep
   * trading.
   *
   * See `calculateCommissionSettlement` in `order-pricing.util.ts` and
   * `CommissionService.applyForOrder`.
   */
  @Prop({ default: 0 })
  commissionDue!: number;

  /**
   * The part of `commissionDue` an open collection round is still taking from
   * TFTW-controlled orders (0: no round open). The rest of `commissionDue`
   * waits for the next round. Always `0 <= collecting <= max(commissionDue, 0)`.
   * Written only with `commissionDue`, in the same transaction
   * (`CommissionService`); see `decideCommission`.
   */
  @Prop({ default: 0 })
  commissionCollecting!: number;

  /**
   * Bumped by every driver accept that locks what he pays this store
   * (`CommissionService.lockStorePay`), inside the accept's transaction. It
   * carries no meaning of its own: the write is what makes two accepts on one
   * store conflict, so the second is retried on a snapshot that sees the
   * first one's lock. An `$inc`: a real change every time, so the conflict
   * never depends on how the server treats an update that changes nothing.
   * Proven by the racing test in `drivers/__tests__/driver-pay-lock` (with a
   * plain read instead, five racers locked 20 TND of a 5.500 round).
   */
  @Prop({ default: 0 })
  payLockSeq!: number;

  @Prop({ default: true })
  isActive!: boolean;

  @Prop({ default: false })
  isVerified!: boolean;

  @Prop({
    type: String,
    enum: ['trial', 'paid', 'suspended'],
    default: 'trial',
  })
  subscriptionStatus!: 'trial' | 'paid' | 'suspended';

  @Prop({ type: Date })
  trialEndsAt?: Date;

  @Prop({ type: Date })
  trialExpiringNotifiedAt?: Date;

  @Prop({ type: String, enum: ['monthly', 'yearly'] })
  subscriptionCycle?: 'monthly' | 'yearly';

  @Prop({ type: String, enum: ['standard', 'pro'] })
  subscriptionTier?: 'standard' | 'pro';

  @Prop({ type: Date })
  subscriptionExpiresAt?: Date;

  @Prop({ type: String })
  lastPaymentRef?: string;

  @Prop({ type: String, enum: ['standard', 'pro'] })
  pendingTier?: 'standard' | 'pro';

  @Prop({ type: String, enum: ['monthly', 'yearly'] })
  pendingCycle?: 'monthly' | 'yearly';

  /** What the pending payment was started for, TTC, in millimes: the amount the webhook must see captured. */
  @Prop({ type: Number })
  pendingAmountMillimes?: number;

  /**
   * The moment this store stopped trading and what is left to do about it
   * (`StoreStopService`): withdraw its offers, cancel its open orders unless
   * an admin chose to keep them, tell each customer, then `settledAt`. Kept
   * on the store so a crash part way is finished by the next sweep. Absent
   * while the store trades; a later stop replaces it.
   */
  @Prop({
    type: {
      _id: false,
      code: { type: String, enum: ORDER_CANCELLATION_CODES, required: true },
      at: { type: Date, required: true },
      kind: { type: String, enum: ESTABLISHMENT_SUSPENSION_KINDS },
      cancelOpenOrders: { type: Boolean, required: true },
      reason: { type: String },
      settledAt: { type: Date },
      lastTriedAt: { type: Date },
    },
  })
  tradingStop?: TradingStop;

  /**
   * The shop's own pause (`ShopPauseService`): its owner or location manager
   * stopped taking orders for now. Its offers on sale were paused with it
   * (`Offer.pause.scope` 'shop'), no offer can be put on sale
   * (`assertCanPublish`) and order creation refuses the shop; orders already
   * placed run their course. Not a stop: nothing is cancelled, and only the
   * shop lifts it (an administrator suspends instead). Absent while the shop
   * takes orders; private to the shop (not a `PUBLIC_FIELDS` entry).
   */
  @Prop({
    type: {
      _id: false,
      at: { type: Date, required: true },
      by: { type: Types.ObjectId, ref: 'User', required: true },
    },
  })
  ordersPause?: OrdersPause;

  /**
   * The shop's owner's account is not ACTIVE (PENDING, SUSPENDED, BLOCKED or
   * closed), so the shop takes no new order (`OwnerHoldService`). Its offers
   * on sale were paused with it (`Offer.pause.scope` 'owner'), nothing goes
   * on sale (the publish gate answers ESTABLISHMENT_SUSPENDED, and the sale
   * claim refuses it) and the shop's own Resume is refused; orders already
   * placed run their course. Order creation reads the owner itself, so a
   * hold not written yet refuses no less. Lifted only when the owner is
   * ACTIVE again. Absent while the owner is ACTIVE; private to the shop (not
   * a `PUBLIC_FIELDS` entry).
   */
  @Prop({
    type: {
      _id: false,
      at: { type: Date, required: true },
      status: { type: String, required: true },
    },
  })
  ownerHold?: OwnerHold;

  /**
   * An administrator cancelled one of the shop's offers: the shop publishes
   * nothing more on `date`, its calendar day (`assertPublishingNotStopped`).
   * Written in the cancel's transaction; it ends by itself the next day, or
   * when an administrator lifts it (`DELETE
   * /admin/establishments/:id/publishing-stop`). Not a stop of trading:
   * offers already on sale stay, and orders are taken. Private to the shop
   * and the administrators (not a `PUBLIC_FIELDS` entry).
   */
  @Prop({
    type: {
      _id: false,
      date: { type: String, required: true },
      at: { type: Date, required: true },
      by: { type: Types.ObjectId, ref: 'User', required: true },
      offerId: { type: Types.ObjectId, ref: 'Offer', required: true },
    },
  })
  publishingStop?: PublishingStop;

  /**
   * Raised by every write that puts one of the shop's offers on sale
   * (`EstablishmentsService.claimForSale`), in that write's transaction.
   * The shop's pause and an administrator's cancel write this document too,
   * so either one and a publication at the same moment conflict in MongoDB
   * and one of them retries, judging the other: an offer never stays on sale
   * in a paused shop, nor goes on sale after the cancel. A count of writes,
   * not of offers; never shown.
   */
  @Prop({ type: Number, default: 0, select: false })
  saleRevision!: number;

  @Prop({ default: false })
  acceptsReservations!: boolean;

  @Prop()
  rejectionReason?: string;

  @Prop()
  verifiedAt?: Date;

  /**
   * The address of the store's public impact page (`/m/<publicSlug>`), from
   * its name and city (`public-slug.util.ts`). Claimed once, when the store is
   * first approved, and never changed after: a merchant prints it on a
   * sticker and links it from Instagram, so a rename must not break it.
   * Absent until then (the `public-store-identity` release step catches up
   * any approved store without one).
   */
  @Prop({ type: String })
  publicSlug?: string;

  /**
   * Founding Partner since this date: approved on or before 2026-12-31
   * (`founding-partner.util.ts`). Written once, at approval or by migration
   * 20261123-02, never derived and never revoked. Absent for every other store.
   */
  @Prop({ type: Date })
  foundingPartnerAt?: Date;

  @Prop()
  lastActiveAt?: Date;

  @Prop({
    type: {
      scheduledReactivation: {
        // Written by the retired Bull path; kept so old documents still read.
        jobId: String,
        scheduledFor: Date,
        scheduledAt: Date,
        status: {
          type: String,
          enum: ['pending', 'completed', 'cancelled', 'failed'],
          default: 'pending',
        },
        cancelledAt: Date,
        completedAt: Date,
        failedAt: Date,
        error: String,
        // Who scheduled it: the automatic reactivation is audited under them.
        scheduledByAdminId: String,
        scheduledByAdminEmail: String,
      },
    },
    default: {},
  })
  metadata?: {
    scheduledReactivation?: {
      jobId?: string;
      scheduledFor: Date;
      scheduledAt: Date;
      status: 'pending' | 'completed' | 'cancelled' | 'failed';
      cancelledAt?: Date;
      completedAt?: Date;
      failedAt?: Date;
      error?: string;
      scheduledByAdminId?: string;
      scheduledByAdminEmail?: string;
    };
  };

  // Soft Delete Fields
  @Prop({ default: false })
  isDeleted!: boolean;

  @Prop()
  deletedAt?: Date;

  @Prop({ type: String })
  deletedBy?: string;

  @Prop()
  deletionReason?: string;
}

export const EstablishmentSchema = SchemaFactory.createForClass(Establishment);

// =============================================================================
// PERFORMANCE INDEXES - Base Coverage
// =============================================================================

/**
 * Geospatial Index - Establishment Location
 * - Primary index for location-based searches
 * - Supports $near, $geoWithin, $geoIntersects operators
 * - Query pattern: find({ 'address.coordinates': { $near: userLocation } })
 * - Strategy: GeoJSON Point format [longitude, latitude]
 */
EstablishmentSchema.index({ 'address.coordinates': '2dsphere' });

/**
 * Owner Management Index
 * - Enables merchants to filter their establishments by status
 * - Query pattern: find({ ownerId, status: 'active' })
 */
EstablishmentSchema.index({ ownerId: 1, status: 1 });

/**
 * Public Listing Index
 * - Optimizes filtering by status and type
 * - Query pattern: find({ status: 'active', type: 'restaurant' })
 */
EstablishmentSchema.index({ status: 1, type: 1 });

// isActive_1_isVerified_1 removed — prefix-covered by isActive_1_isVerified_1_status_1_averageRating_-1

/**
 * Full-Text Search Index
 * - Enables text search across name and description
 * - Query pattern: find({ $text: { $search: 'pizza italian' } })
 */
EstablishmentSchema.index({ name: 'text', description: 'text' });

// =============================================================================
// ENTERPRISE-GRADE OPTIMIZATION INDEXES
// =============================================================================
// Added per production readiness audit recommendations

/**
 * Google Place ID Lookup Index
 * - Enables deduplication and lookup by Google Place ID
 * - Sparse index (only establishments linked to Google Places)
 * - Query pattern: findOne({ googlePlaceId: 'ChIJ...' })
 */
EstablishmentSchema.index({ googlePlaceId: 1 }, { sparse: true });

/**
 * Email Contact Lookup Index
 * - Enables email-based establishment lookup during onboarding
 * - Prevents duplicate establishment registration
 * - Query pattern: findOne({ email: 'contact@restaurant.com' })
 */
EstablishmentSchema.index({ email: 1 });

/**
 * Phone Number Contact Index
 * - Enables phone-based verification and contact
 * - Query pattern: findOne({ phoneNumber: '+33612345678' })
 */
EstablishmentSchema.index({ phoneNumber: 1 });

/**
 * Premium Listing Index
 * - Optimizes queries for verified, active establishments sorted by rating
 * - Query pattern: find({ isActive: true, isVerified: true, status: 'active' }).sort({ averageRating: -1 })
 * - Use case: "Top-rated restaurants near you"
 */
EstablishmentSchema.index({
  isActive: 1,
  isVerified: 1,
  status: 1,
  averageRating: -1,
});

/**
 * Location + Type + Rating Compound Index
 * - Optimizes geospatial queries with type filtering and rating sort
 * - Used for advanced search: "Best bakeries within 5km"
 * - Query pattern: $geoNear aggregation with type and rating filters
 */
EstablishmentSchema.index({
  type: 1,
  isActive: 1,
  averageRating: -1,
});

/**
 * Verification Audit Index
 * - Tracks verification timeline for compliance
 * - Query pattern: find({ isVerified: true, verifiedAt: { $gte: startDate } })
 */
EstablishmentSchema.index({ isVerified: 1, verifiedAt: 1 }, { sparse: true });

// One store per public address (`public-slug.util.ts`).
EstablishmentSchema.index(PUBLIC_SLUG_INDEX.key, PUBLIC_SLUG_INDEX.options);

/**
 * Pending Verification Queue Index
 * - Optimizes admin approval workflows
 * - Query pattern: find({ status: 'pending', isVerified: false }).sort({ createdAt: 1 })
 */
EstablishmentSchema.index({ status: 1, isVerified: 1, createdAt: 1 });

/**
 * Activity Tracking Index
 * - Identifies inactive establishments for re-engagement
 * - Query pattern: find({ lastActiveAt: { $lt: thirtyDaysAgo }, isActive: true })
 */
EstablishmentSchema.index({ lastActiveAt: 1, isActive: 1 }, { sparse: true });

/**
 * Performance Analytics Index
 * - Enables merchant performance dashboards
 * - Query pattern: find({ ownerId }).aggregate(completedOrders, totalOffers, averageRating)
 */
EstablishmentSchema.index({
  ownerId: 1,
  completedOrders: -1,
  averageRating: -1,
});

/**
 * Rejection Analysis Index
 * - Tracks rejected establishments for compliance
 * - Query pattern: find({ status: 'rejected', rejectionReason: { $exists: true } })
 */
EstablishmentSchema.index({ status: 1, rejectionReason: 1 }, { sparse: true });

/**
 * Document Verification Index
 * - Optimizes queries for establishments with missing documents
 * - Query pattern: find({ 'legalDocuments.businessLicenseUrl': { $exists: false } })
 */
EstablishmentSchema.index(
  {
    'legalDocuments.businessLicenseMetadata.verified': 1,
    'legalDocuments.foodSafetyLicenseMetadata.verified': 1,
  },
  { sparse: true },
);

/**
 * City + Type Discovery Index
 * - Enables city-wide establishment browsing
 * - Query pattern: find({ 'address.city': 'Paris', type: 'restaurant', isActive: true })
 */
EstablishmentSchema.index({ 'address.city': 1, type: 1, isActive: 1 });

/**
 * Scheduled Reactivation Index
 * - Manages automated reactivation jobs
 * - Query pattern: find({ 'metadata.scheduledReactivation.status': 'pending' })
 */
EstablishmentSchema.index(
  {
    'metadata.scheduledReactivation.status': 1,
    'metadata.scheduledReactivation.scheduledFor': 1,
  },
  { sparse: true },
);

/**
 * Trial Expiry Scanner Index
 * - Powers the daily trial-expiry cron that finds merchants whose free trial has ended
 * - Query pattern: find({ subscriptionStatus: 'trial', trialEndsAt: { $lt: now } })
 * - Also covers expiring-soon queries with a date range on trialEndsAt
 */
EstablishmentSchema.index({ subscriptionStatus: 1, trialEndsAt: 1 }, { sparse: true });

/**
 * Soft Delete Recovery Index
 * - Optimizes queries for deleted establishments (data retention compliance)
 * - Sparse index (only deleted establishments)
 * - Query pattern: find({ isDeleted: true, deletedAt: { $gte: startDate } })
 */
EstablishmentSchema.index({ isDeleted: 1, deletedAt: 1 }, { sparse: true });

/**
 * Organization Lookup Index
 * - Enables multi-location queries scoped to an organization
 * - Sparse: only indexes establishments that belong to an organization
 * - Query pattern: find({ organizationId: new Types.ObjectId(orgId) })
 */
EstablishmentSchema.index({ organizationId: 1 }, { sparse: true });

// =============================================================================
// PRE-QUERY MIDDLEWARE - Auto-filter soft-deleted records
// =============================================================================

/**
 * Any saved status change cancels a pending scheduled reactivation.
 *
 * A schedule belongs to one suspension. Trial extension, mark-as-paid, the
 * establishment status endpoints and the admin status change all save the
 * document; without this, a status change on any of them would leave the old
 * date pending, and the sweep would act on it during a later suspension. The
 * admin path writes a new schedule after its save, so re-suspending with a date
 * still works. The sweep itself uses findOneAndUpdate, which does not run this
 * hook, and marks its own record completed.
 */
EstablishmentSchema.pre('save', function (next) {
  const schedule = this.metadata?.scheduledReactivation;
  if (
    !this.isNew &&
    this.isModified('status') &&
    schedule?.status === 'pending' &&
    schedule.scheduledFor !== undefined
  ) {
    schedule.status = 'cancelled';
    schedule.cancelledAt = new Date();
    this.markModified('metadata.scheduledReactivation');
  }
  next();
});

/**
 * Pre-find middleware to automatically exclude soft-deleted establishments
 * Applies to: find, findOne, findOneAndUpdate, etc.
 */
EstablishmentSchema.pre<Query<EstablishmentDocument[], EstablishmentDocument>>(
  /^find/,
  function (next) {
    const queryOptions = this.getOptions() as Record<string, unknown> | undefined;
    if (queryOptions?.['includeDeleted'] !== true) {
      this.where({ isDeleted: { $ne: true } });
    }
    next();
  },
);

/**
 * Pre-aggregate middleware to exclude soft-deleted establishments.
 * $geoNear-safe: merges into `query` instead of prepending a `$match`.
 * Bypass with: .setOptions({ includeDeleted: true })
 */
EstablishmentSchema.pre('aggregate', function () {
  const options = (this as { options?: Record<string, unknown> }).options;
  if (options?.['includeDeleted'] !== true) {
    applySoftDeleteFilter(this);
  }
});

/**
 * Indexes below were declared only in the former ALL_INDEXES constant, never on
 * this schema. Because `autoIndex` is off in production, that constant was what
 * production actually had — so these are live indexes, and dropping the constant
 * without declaring them here would have removed them. Names are kept verbatim:
 * the same key pattern cannot exist under two names.
 */

/** Owner dashboard: an owner's establishments, newest first. */
EstablishmentSchema.index(
  { ownerId: 1, createdAt: -1 },
  { name: 'idx_establishments_ownerId_createdAt' },
);

/** Default public listing — active establishments, newest first. */
EstablishmentSchema.index(
  { isActive: 1, status: 1, createdAt: -1 },
  { name: 'idx_establishments_isActive_status_createdAt' },
);

/** Browse by type, best-rated first. */
EstablishmentSchema.index(
  { type: 1, averageRating: -1 },
  { name: 'idx_establishments_type_averageRating' },
);
