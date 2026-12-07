import { OfferStatus, OfferType, Currency } from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types, Query } from 'mongoose';

import { applySoftDeleteFilter } from '../../common/utils/soft-delete-aggregate.util';
import { COMEBACK_REASONS, comebackReasonOf, type ComebackReason } from '../utils/orderable.util';

export type OfferDocument = Offer &
  Document & {
    availableQuantity: number;
    isExpired: boolean;
    isSoldOut: boolean;
    createdAt: Date;
    updatedAt: Date;
  };

export { OfferStatus, OfferType, Currency };

export interface PickupTimeSlot {
  startTime: string;
  endTime: string;
  maxOrders?: number; // Optional — business decides. No limit if unset.
  currentOrders: number;
}

export interface NutritionalInfo {
  calories?: number;
  protein?: number;
  carbs?: number;
  fat?: number;
  allergens?: string[];
  dietaryInfo?: string[]; // ['vegetarian', 'vegan', 'gluten-free', etc.]
}

export interface PriceInfo {
  originalPrice: number;
  discountedPrice: number;
  discountPercentage: number;
  currency: Currency;
}

/**
 * An offer's last comeback: the write that put it back on sale after it ended
 * by stock or by time (`offers/utils/orderable.util.ts`). `seq` counts them,
 * so `<offerId>:<seq>` names one comeback for good; the favourite-back sweep
 * reads `at`. Written only inside the write that makes the comeback.
 */
@Schema({ _id: false })
export class OfferComeback {
  @Prop({ type: Number, required: true, min: 1 })
  seq!: number;

  @Prop({ type: Date, required: true })
  at!: Date;

  @Prop({ type: String, required: true, enum: COMEBACK_REASONS })
  reason!: ComebackReason;
}

const OfferComebackSchema = SchemaFactory.createForClass(OfferComeback);

/**
 * Why an offer was paused: the merchant paused that offer, or paused the whole
 * shop, or the shop's owner's account left ACTIVE (`OwnerHoldService`).
 */
export const OFFER_PAUSE_SCOPES = ['offer', 'shop', 'owner'] as const;
export type OfferPauseScope = (typeof OFFER_PAUSE_SCOPES)[number];

/**
 * The offer's last pause (`OfferStatus.PAUSED`): written by every move into
 * PAUSED and never cleared, so it says why the offer is paused only while its
 * status is PAUSED. Every reader checks the status first. Resuming the shop
 * puts back only the offers its own pause took off sale (`scope: 'shop'`),
 * and the owner's return only those the owner hold took (`scope: 'owner'`).
 */
@Schema({ _id: false })
export class OfferPause {
  @Prop({ type: String, required: true, enum: OFFER_PAUSE_SCOPES })
  scope!: OfferPauseScope;

  @Prop({ type: Date, required: true })
  at!: Date;

  /** Who paused it: the owner or the location manager; none for an owner hold. */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  by?: Types.ObjectId;
}

const OfferPauseSchema = SchemaFactory.createForClass(OfferPause);

/**
 * A listing day offer's dynamic pricing (`.claude/work/dynamic-pricing.md`),
 * copied from its listing when it goes on sale and stepped down by the
 * sweep (`DynamicPricingService`); `pricing.discountedPrice` is always the
 * current level's price. `stoppedAt` is set when the shop sets the price by
 * hand: the sweep leaves the offer alone from then on.
 */
@Schema({ _id: false })
export class OfferDynamicPricing {
  /** The price the day started at: the bag's own price, level 0. */
  @Prop({ type: Number, required: true })
  startPrice!: number;

  @Prop({ type: Number, required: true })
  deepestDiscount!: number;

  /** The five prices, level 0 first (`dynamicPriceLevels`). */
  @Prop({ type: [Number], required: true })
  levels!: number[];

  @Prop({ type: Number, required: true, default: 0 })
  level!: number;

  /** The last fifth of the sale window judged, 0 when none. */
  @Prop({ type: Number, required: true, default: 0 })
  checkpoint!: number;

  /** The Tunis day the "Price reduced" notice was planned for; once a day. */
  @Prop({ type: String })
  noticeDate?: string;

  @Prop({ type: Date })
  stoppedAt?: Date;
}

const OfferDynamicPricingSchema = SchemaFactory.createForClass(OfferDynamicPricing);

/** One item an offer holds (`OFFER_ITEM_IDS`); `name` only on an `other` item. */
@Schema({ _id: false })
export class OfferItem {
  @Prop({ type: String, required: true })
  id!: string;

  @Prop({ type: String })
  name?: string;
}

const OfferItemSchema = SchemaFactory.createForClass(OfferItem);

@Schema({ timestamps: true })
export class Offer {
  @Prop({ required: true, trim: true, minlength: 5, maxlength: 100 })
  title!: string;

  @Prop({ required: true, trim: true, maxlength: 1000 })
  description!: string;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Establishment' })
  establishmentId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  merchantId!: Types.ObjectId;

  @Prop({ type: String, enum: OfferType, required: true })
  type!: OfferType;

  @Prop({ type: String, enum: OfferStatus, default: OfferStatus.DRAFT })
  status!: OfferStatus;

  @Prop({
    required: true,
    type: {
      originalPrice: { type: Number, required: true, min: 0 },
      discountedPrice: { type: Number, required: true, min: 0 },
      discountPercentage: { type: Number, required: true, min: 40, max: 90 },
      currency: { type: String, enum: Currency, required: true, default: Currency.TND },
    },
    validate: {
      validator(priceInfo: PriceInfo) {
        return (
          priceInfo.discountedPrice < priceInfo.originalPrice &&
          priceInfo.discountPercentage ===
            Math.round(
              ((priceInfo.originalPrice - priceInfo.discountedPrice) / priceInfo.originalPrice) *
                100,
            )
        );
      },
      message: 'Price validation failed',
    },
  })
  pricing!: PriceInfo;

  @Prop({ required: true, min: 1, max: 1000 })
  totalQuantity!: number;

  @Prop({ default: 0, min: 0 })
  reservedQuantity!: number;

  @Prop({ default: 0, min: 0 })
  soldQuantity!: number;

  @Prop({ type: [String], default: [] })
  images!: string[];

  @Prop({ type: [String], default: [] })
  categories!: string[];

  /** What the shop says the offer holds; absent on offers made before items existed. */
  @Prop({ type: [OfferItemSchema], default: undefined })
  items?: OfferItem[];

  @Prop({
    type: {
      calories: Number,
      protein: Number,
      carbs: Number,
      fat: Number,
      allergens: [String],
      dietaryInfo: [String],
    },
  })
  nutritionalInfo?: NutritionalInfo;

  @Prop({ required: true })
  availableFrom!: Date;

  @Prop({ required: true })
  availableUntil!: Date;

  @Prop({
    required: true,
    type: [
      {
        startTime: { type: String, required: true, match: /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/ },
        endTime: { type: String, required: true, match: /^([01]?[0-9]|2[0-3]):[0-5][0-9]$/ },
        maxOrders: { type: Number, min: 1 },
        currentOrders: { type: Number, default: 0, min: 0 },
      },
    ],
    validate: {
      validator(slots: PickupTimeSlot[]) {
        return (
          slots.length > 0 &&
          slots.every(slot => {
            // Treat "00:00" end time as midnight (end of day),
            // which is always after any start time.
            const endIsValid = slot.endTime === '00:00' || slot.startTime < slot.endTime;
            return endIsValid && slot.currentOrders <= (slot.maxOrders ?? Infinity);
          })
        );
      },
      message: 'Invalid pickup time slots',
    },
  })
  pickupTimeSlots!: PickupTimeSlot[];

  @Prop({ type: [String], default: [] })
  tags!: string[];

  @Prop()
  estimatedWeight?: string;

  @Prop({ default: 0, min: 0 })
  viewCount!: number;

  // Tracks which users have already been counted — atomic dedup via $addToSet / $ne
  @Prop({ type: [Types.ObjectId], default: [] })
  viewedBy!: Types.ObjectId[];

  @Prop({ default: 0, min: 0 })
  favoriteCount!: number;

  @Prop({ default: true })
  isActive!: boolean;

  // =============================================================================
  // FEATURING SYSTEM - Hybrid Manual + Auto
  // =============================================================================

  /**
   * Manual featuring flag - Set by admins only
   * Persists until admin explicitly removes it
   */
  @Prop({ default: false })
  isFeaturedManual!: boolean;

  /**
   * Auto-featuring flag - Managed by cron job
   * Set automatically when offer is urgent (≤1.5h remaining, existed ≥2h)
   */
  @Prop({ default: false })
  isFeaturedAuto!: boolean;

  /**
   * Timestamp when offer was featured (manual or auto)
   * Used for audit trail and analytics
   */
  @Prop()
  featuredAt?: Date;

  /**
   * User ID who manually featured the offer
   * Only set for manual featuring (admin action)
   */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  featuredBy?: Types.ObjectId;

  // =============================================================================
  // PICKUP CATEGORIZATION - Merchant-Controlled
  // =============================================================================

  /**
   * Pickup Today flag - Set by merchant when creating/editing offer
   * Shows offer in "Pickup Today" section on mobile app
   */
  @Prop({ default: false })
  isPickupToday!: boolean;

  /**
   * Pickup Tomorrow flag - Set by merchant when creating/editing offer
   * Shows offer in "Pickup Tomorrow" section on mobile app
   */
  @Prop({ default: false })
  isPickupTomorrow!: boolean;

  @Prop({ default: false })
  isRecurring!: boolean;

  @Prop({
    type: {
      monday: Boolean,
      tuesday: Boolean,
      wednesday: Boolean,
      thursday: Boolean,
      friday: Boolean,
      saturday: Boolean,
      sunday: Boolean,
    },
  })
  recurringDays?: {
    monday: boolean;
    tuesday: boolean;
    wednesday: boolean;
    thursday: boolean;
    friday: boolean;
    saturday: boolean;
    sunday: boolean;
  };

  @Prop()
  specialInstructions?: string;

  @Prop()
  cancellationDeadline?: Date;

  @Prop()
  lastModifiedBy?: Types.ObjectId;

  @Prop()
  publishedAt?: Date;

  @Prop()
  expiredAt?: Date;

  /** Absent until the offer's first comeback. */
  @Prop({ type: OfferComebackSchema })
  comeback?: OfferComeback;

  /** Absent until the offer is first paused; see `OfferPause`. */
  @Prop({ type: OfferPauseSchema })
  pause?: OfferPause;

  /**
   * The Surprise Bag listing that put this offer on sale, for the one day in
   * `availabilityDate`. Absent on an offer the merchant made by hand. Such an
   * offer is never reactivated or offered as a shortcut: its listing makes the
   * next day's offer. Written only when the offer is created.
   */
  @Prop({ type: Types.ObjectId, ref: 'BagListing' })
  listingId?: Types.ObjectId;

  /** The Tunisia day (`YYYY-MM-DD`) its listing made it for; set with `listingId`. */
  @Prop({ type: String })
  availabilityDate?: string;

  /** Only on a listing day offer whose listing had dynamic pricing on when it went on sale. */
  @Prop({ type: OfferDynamicPricingSchema })
  dynamicPricing?: OfferDynamicPricing;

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

export const OfferSchema = SchemaFactory.createForClass(Offer);

// ✅ BEST PRACTICE: Use _id only (MongoDB convention)
// Apply standard schema configuration to ensure consistent API responses
import { applyStandardSchemaConfig } from 'src/common/utils/schema-config.util';
applyStandardSchemaConfig(OfferSchema);

// =============================================================================
// INDEXES — 14 targeted indexes (trimmed from 30)
// =============================================================================

// Establishment offer listing: find({ establishmentId, status })
OfferSchema.index({ establishmentId: 1, status: 1 });

// Establishment last-offer lookup: admin $lookup sort { createdAt: -1 } + limit 1
OfferSchema.index({ establishmentId: 1, createdAt: -1 });

// Merchant dashboard: find({ merchantId, status })
OfferSchema.index({ merchantId: 1, status: 1 });

// Availability & expiration cron: find({ status, availableFrom: {$lte}, availableUntil: {$gte} })
OfferSchema.index({ status: 1, availableFrom: 1, availableUntil: 1 });

// Category browsing: find({ categories, status })
OfferSchema.index({ categories: 1, status: 1 });

// Tag discovery: find({ tags: {$in} })
OfferSchema.index({ tags: 1 });

// Featured offers (manual): find({ status, isFeaturedManual }).sort({ createdAt: -1 })
// Subsumes the simpler {isFeaturedManual:1, status:1} index
OfferSchema.index({ status: 1, isFeaturedManual: 1, availableFrom: 1, createdAt: -1 });

// Featured offers (auto): find({ status, isFeaturedAuto }).sort({ createdAt: -1 })
// Subsumes the simpler {isFeaturedAuto:1, status:1} index
OfferSchema.index({ status: 1, isFeaturedAuto: 1, availableFrom: 1, createdAt: -1 });

// Mobile "Pickup Today" section: find({ isPickupToday: true, status })
OfferSchema.index({ isPickupToday: 1, status: 1 });

// Mobile "Pickup Tomorrow" section: find({ isPickupTomorrow: true, status })
OfferSchema.index({ isPickupTomorrow: 1, status: 1 });

// Auto-featuring cron (every 5 min): find({ status, createdAt: {$lte}, availableUntil })
OfferSchema.index({ status: 1, createdAt: 1, availableUntil: 1, isFeaturedAuto: 1 });

// Newest offers sort: find({}).sort({ createdAt: -1 })
OfferSchema.index({ createdAt: -1 });

// Unread since 2026-10-18: offer search uses the shared word search
// (RegexSecurityUtil), not $text. Kept for this release only, because the
// version still serving during a deploy (and a rollback) does use $text.
// Drop it with a migration in a later release (expand/contract, CLAUDE.md).
OfferSchema.index({ title: 'text', description: 'text' });

// Type-based filtering: find({ type, status }).sort({ createdAt: -1 })
OfferSchema.index({ type: 1, status: 1, createdAt: -1 });

// Soft-delete recovery: find({ isDeleted: true, deletedAt })
OfferSchema.index({ isDeleted: 1, deletedAt: 1 }, { sparse: true });

// =============================================================================
// PRE-QUERY MIDDLEWARE - Auto-filter soft-deleted records
// =============================================================================

/**
 * Pre-find middleware to automatically exclude soft-deleted offers
 * Applies to: find, findOne, findOneAndUpdate, etc.
 */
OfferSchema.pre<Query<OfferDocument[], OfferDocument>>(/^find/, function (next) {
  const queryOptions = this.getOptions() as Record<string, unknown> | undefined;
  if (queryOptions?.['includeDeleted'] !== true) {
    this.where({ isDeleted: { $ne: true } });
  }
  next();
});

/**
 * Pre-aggregate middleware to exclude soft-deleted offers.
 * $geoNear-safe: merges into `query` instead of prepending a `$match`.
 * Bypass with: .setOptions({ includeDeleted: true })
 */
OfferSchema.pre('aggregate', function () {
  const options = (this as { options?: Record<string, unknown> }).options;
  if (options?.['includeDeleted'] !== true) {
    applySoftDeleteFilter(this);
  }
});

// =============================================================================
// VIRTUAL FIELDS
// =============================================================================

OfferSchema.virtual('availableQuantity').get(function () {
  return this.totalQuantity - this.reservedQuantity - this.soldQuantity;
});

OfferSchema.virtual('isExpired').get(function () {
  return new Date() > this.availableUntil;
});

OfferSchema.virtual('isSoldOut').get(function () {
  const available = this.totalQuantity - this.reservedQuantity - this.soldQuantity;
  return available <= 0;
});

/**
 * Computed isFeatured - Combines manual and auto featuring
 * Returns true if EITHER manual OR auto featuring is active
 */
OfferSchema.virtual('isFeatured').get(function () {
  return this.isFeaturedManual || this.isFeaturedAuto;
});

OfferSchema.pre('save', function (next) {
  const now = new Date();
  const availableQuantity = this.totalQuantity - this.reservedQuantity - this.soldQuantity;

  if (
    this.isModified('availableUntil') ||
    this.isModified('totalQuantity') ||
    this.isModified('reservedQuantity') ||
    this.isModified('soldQuantity')
  ) {
    if (now > this.availableUntil) {
      this.status = OfferStatus.EXPIRED;
      this.expiredAt = now;
    } else if (availableQuantity <= 0 && this.status === OfferStatus.ACTIVE) {
      this.status = OfferStatus.SOLD_OUT;
    } else if (availableQuantity > 0 && this.status === OfferStatus.SOLD_OUT) {
      this.status = OfferStatus.ACTIVE;
      // Only OffersService.create saves an offer today, and a new offer is
      // never a comeback. A later save() reopening a stored one stamps like
      // every other reopening. With no stamp yet the whole subdocument is set
      // (an $inc beside a $set of the parent would conflict); after that it is
      // an $inc, so a concurrent stamp is not lost.
      const reason = this.isNew
        ? null
        : comebackReasonOf(
            { status: OfferStatus.SOLD_OUT, availableUntil: this.availableUntil },
            this,
            now,
          );
      if (reason !== null) {
        if (this.comeback === undefined || this.comeback === null) {
          this.set('comeback', { seq: 1, at: now, reason });
        } else {
          this.$inc('comeback.seq', 1);
          this.set('comeback.at', now);
          this.set('comeback.reason', reason);
        }
      }
    }
  }

  next();
});

/**
 * Indexes below were declared only in the former ALL_INDEXES constant, never on
 * this schema. Because `autoIndex` is off in production, that constant was what
 * production actually had — so these are live indexes, and dropping the constant
 * without declaring them here would have removed them. Names are kept verbatim:
 * the same key pattern cannot exist under two names.
 *
 * Not ported: `{ isFeatured, status, createdAt }`. There is no `isFeatured`
 * field — the persisted flags are `isFeaturedManual` / `isFeaturedAuto`, and
 * `isFeatured` is only a search-DTO filter name that `offers.service.ts`
 * translates. That index matches no document and should be dropped in
 * production; `verify-indexes.ts` reports it as EXTRA.
 */

/** Merchant offer management, newest first. */
OfferSchema.index(
  { merchantId: 1, status: 1, createdAt: -1 },
  { name: 'idx_offers_merchantId_status_createdAt' },
);

/** Establishment offer listing, newest first. */
OfferSchema.index(
  { establishmentId: 1, status: 1, createdAt: -1 },
  { name: 'idx_offers_establishmentId_status_createdAt' },
);

/**
 * Public availability window. `offers.service.ts` adds `isActive: true`
 * alongside `status`, so both equality keys lead, then the two range keys.
 */
OfferSchema.index(
  { status: 1, isActive: 1, availableFrom: 1, availableUntil: 1 },
  { name: 'idx_offers_active_availability' },
);

/** Correlated $lookup inside the nearby-offers $geoNear pipeline. */
OfferSchema.index(
  { establishmentId: 1, status: 1, isActive: 1, availableUntil: 1, availableFrom: 1 },
  { name: 'idx_offers_establishment_active_window' },
);

/** Expiring-offers sweep and cron jobs. */
OfferSchema.index({ availableUntil: 1, status: 1 }, { name: 'idx_offers_availableUntil_status' });

/** The favourite-back sweep: recent comebacks, read from their stamp. */
OfferSchema.index(
  { 'comeback.at': 1 },
  { name: 'offers_comeback_at', partialFilterExpression: { 'comeback.at': { $exists: true } } },
);

/**
 * One live offer per Surprise Bag listing and day: two workers or a double
 * tap publishing the same day both try to insert, and the second gets
 * E11000. Only offers a listing made are indexed (`$type`, so a stored null
 * is not), and only live ones: a deleted offer lets go of its day, which a
 * new publication may then take (`OffersService.softDeleteOne`).
 */
OfferSchema.index(
  { listingId: 1, availabilityDate: 1 },
  {
    name: 'offers_listing_day',
    unique: true,
    partialFilterExpression: { listingId: { $type: 'objectId' }, isDeleted: false },
  },
);

/**
 * The offers the dynamic pricing sweep reads every five minutes
 * (`DynamicPricingService.run`): only those with dynamic pricing, a few a day.
 */
OfferSchema.index(
  { status: 1, availableUntil: 1 },
  {
    name: 'offers_dynamic_pricing_sweep',
    partialFilterExpression: { 'dynamicPricing.startPrice': { $exists: true } },
  },
);

/** Price-range filtering. */
OfferSchema.index(
  { 'pricing.discountedPrice': 1, status: 1 },
  { name: 'idx_offers_discountedPrice_status' },
);

/** Sort by biggest discount. */
OfferSchema.index(
  { 'pricing.discountPercentage': -1, status: 1 },
  { name: 'idx_offers_discountPercentage_status' },
);
