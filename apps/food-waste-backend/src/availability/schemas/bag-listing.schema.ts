import { Currency, DYNAMIC_PRICING } from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { applyStandardSchemaConfig } from '../../common/utils/schema-config.util';
import { BAG_LISTING_STATUSES, type BagListingStatus } from '../utils/bag-listing-setup.util';

export type BagListingDocument = BagListing & Document;

/** One day of the weekly schedule: whether the bag goes on sale that day, and how many. */
@Schema({ _id: false })
export class BagDay {
  @Prop({ type: Boolean, required: true })
  enabled!: boolean;

  @Prop({ type: Number, required: true, min: 1, max: 1000 })
  quantity!: number;
}

const BagDaySchema = SchemaFactory.createForClass(BagDay);

/** The weekly schedule, one entry per day (`WEEKDAYS`). */
@Schema({ _id: false })
export class BagWeek {
  @Prop({ type: BagDaySchema, required: true })
  monday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  tuesday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  wednesday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  thursday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  friday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  saturday!: BagDay;

  @Prop({ type: BagDaySchema, required: true })
  sunday!: BagDay;
}

const BagWeekSchema = SchemaFactory.createForClass(BagWeek);

/** When customers collect, `HH:mm` Tunisia time, the same day (an end of 00:00 is midnight). */
@Schema({ _id: false })
export class BagPickupWindow {
  @Prop({ type: String, required: true })
  start!: string;

  @Prop({ type: String, required: true })
  end!: string;
}

const BagPickupWindowSchema = SchemaFactory.createForClass(BagPickupWindow);

/** The price as offers store it (`validatedOfferPricing`): the same 40-90 % rule. */
@Schema({ _id: false })
export class BagPricing {
  @Prop({ type: Number, required: true })
  originalPrice!: number;

  @Prop({ type: Number, required: true })
  discountedPrice!: number;

  @Prop({ type: Number, required: true })
  discountPercentage!: number;

  @Prop({ type: String, enum: Object.values(Currency), required: true })
  currency!: Currency;
}

const BagPricingSchema = SchemaFactory.createForClass(BagPricing);

/**
 * Dynamic pricing of the bag (`.claude/work/dynamic-pricing.md`): off unless
 * the shop switched it on. Each day's offer starts at the bag's own price and
 * may step down to `deepestDiscount` percent off (`dynamicPriceLevels`).
 */
@Schema({ _id: false })
export class BagDynamicPricing {
  @Prop({ type: Boolean, required: true, default: false })
  enabled!: boolean;

  @Prop({
    type: Number,
    required: true,
    min: DYNAMIC_PRICING.minDeepestDiscount,
    max: DYNAMIC_PRICING.maxDeepestDiscount,
    default: DYNAMIC_PRICING.defaultDeepestDiscount,
  })
  deepestDiscount!: number;
}

const BagDynamicPricingSchema = SchemaFactory.createForClass(BagDynamicPricing);

/**
 * The merchant's promise that every bag holds food worth at least
 * `originalPrice` at normal prices, whatever is in it that day. Given for one
 * original price: a new price needs a new promise.
 */
@Schema({ _id: false })
export class BagValuePromise {
  @Prop({ type: Number, required: true })
  originalPrice!: number;

  @Prop({ type: Date, required: true })
  acceptedAt!: Date;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  acceptedBy!: Types.ObjectId;
}

const BagValuePromiseSchema = SchemaFactory.createForClass(BagValuePromise);

/**
 * A Surprise Bag the shop sets up once and puts on sale day after day, from
 * its weekly schedule (`.claude/work/merchant-daily-availability.md`, Bag
 * setup). Each day's offer is a normal offer that carries this listing's id
 * (`Offer.listingId`). Every part but the shop is optional while the listing
 * is `setup_needed`; `missingSetup` says what is left, and a listing is active
 * only when nothing is.
 */
@Schema({ collection: 'bag_listings', timestamps: true })
export class BagListing {
  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  /** The offer's title: 5-100 characters, as an offer's. */
  @Prop({ type: String, trim: true })
  name?: string;

  /** Shown to customers: 20-1000 characters, as an offer's. */
  @Prop({ type: String, trim: true })
  description?: string;

  /** Canonical `OFFER_CATEGORY_IDS`, copied to each day's offer. */
  @Prop({ type: [String], default: [] })
  categories!: string[];

  @Prop({ type: BagPricingSchema })
  pricing?: BagPricing;

  /** Absent until the shop first sets it: read as off. */
  @Prop({ type: BagDynamicPricingSchema })
  dynamicPricing?: BagDynamicPricing;

  @Prop({ type: BagValuePromiseSchema })
  valuePromise?: BagValuePromise;

  @Prop({ type: String })
  image?: string;

  @Prop({ type: BagPickupWindowSchema })
  pickupWindow?: BagPickupWindow;

  /** `HH:mm`, before the pickup ends: when the bags go on sale (the alert comes 20 minutes before). */
  @Prop({ type: String })
  saleTime?: string;

  @Prop({ type: BagWeekSchema })
  weekly?: BagWeek;

  /** Puts the day's bags on sale at the sale time with no Yes; off unless the shop switched it on. */
  @Prop({ type: Boolean, default: false })
  autoPublish!: boolean;

  @Prop({ type: String, enum: BAG_LISTING_STATUSES, default: 'setup_needed' })
  status!: BagListingStatus;

  /** The bag every shop gets when it starts trading; one per shop. */
  @Prop({ type: Boolean, default: false })
  isDefault!: boolean;

  /**
   * Raised by every write. A write names the revision it read, so of two
   * edits judged on the same listing only the first is written
   * (`DAILY_BAG_CHANGED`).
   */
  @Prop({ type: Number, default: 0 })
  revision!: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const BagListingSchema = SchemaFactory.createForClass(BagListing);
applyStandardSchemaConfig(BagListingSchema);

/** A shop's listings, oldest first. */
BagListingSchema.index(
  { establishmentId: 1, createdAt: 1 },
  { name: 'bag_listings_establishment_created' },
);

/** The active bags the one-minute sweep reads (`DailyBagsSweepService.run`). */
BagListingSchema.index({ status: 1 }, { name: 'bag_listings_status' });

/**
 * One default bag per shop: two activations at once create it once (E11000
 * for the second). Also built by the release step `default-bag-listings`
 * before it writes, since release steps run before the schema indexes sync.
 */
export const ONE_DEFAULT_BAG_PER_SHOP_INDEX = {
  key: { establishmentId: 1 },
  options: {
    name: 'bag_listings_one_default_per_shop',
    unique: true,
    partialFilterExpression: { isDefault: true },
  },
} as const;

BagListingSchema.index(ONE_DEFAULT_BAG_PER_SHOP_INDEX.key, ONE_DEFAULT_BAG_PER_SHOP_INDEX.options);
