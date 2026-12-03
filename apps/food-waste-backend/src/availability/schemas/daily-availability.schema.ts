import { DAY_FAILURE_CODES, type DayFailureCode } from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { applyStandardSchemaConfig } from '../../common/utils/schema-config.util';

export type DailyAvailabilityDocument = DailyAvailability & Document;

/**
 * Why the day's bags could not go on sale: the refusal's error code, shown in
 * the shop's language. Only a code of `DAY_FAILURE_CODES`: the enum refuses
 * any other on a new day, and every write of a failure runs the validators
 * (`DailyBagsService.recordFailure`).
 */
@Schema({ _id: false })
export class DayFailure {
  @Prop({ type: String, required: true, enum: DAY_FAILURE_CODES })
  code!: DayFailureCode;

  @Prop({ type: Date, required: true })
  at!: Date;
}

const DayFailureSchema = SchemaFactory.createForClass(DayFailure);

/**
 * One alert of the day (the prompt to publish, or the automatic notice), at
 * most once per bag per day (`DailyBagAlertsService`). No defaults: a day the
 * sweep never alerted has none.
 */
@Schema({ _id: false })
export class DayAlert {
  /**
   * Claimed before sending (compare-and-set from null), so two sweeps at once
   * send one alert; set back to null only when a retry is owed.
   */
  @Prop({ type: Date })
  sentAt?: Date | null;

  /** Sends tried so far, at most `DAILY_BAG_MAX_ATTEMPTS`. */
  @Prop({ type: Number })
  attempts?: number;

  /** Who it reached, or will never reach (no device, alerts off): a retry skips them. */
  @Prop({ type: [Types.ObjectId], default: undefined })
  reached?: Types.ObjectId[];
}

const DayAlertSchema = SchemaFactory.createForClass(DayAlert);

/**
 * What the shop decided for one Surprise Bag on one day
 * (`.claude/work/merchant-daily-availability.md`, One bag, one day). Absent
 * until the shop acts on that day: the day then follows the listing's week.
 * It stores no state of its own; where the day stands is derived from these
 * fields, the listing and the published offer's own status (`dayPlan`).
 */
@Schema({ collection: 'daily_availability', timestamps: true })
export class DailyAvailability {
  @Prop({ type: Types.ObjectId, ref: 'BagListing', required: true })
  listingId!: Types.ObjectId;

  /** The listing's shop, so a shop's day is one query. */
  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  /** The Tunisia day, `YYYY-MM-DD`. */
  @Prop({ type: String, required: true })
  date!: string;

  /** Today's number of bags, set by the shop; beats the week's. */
  @Prop({ type: Number, min: 1, max: 1000 })
  quantity?: number;

  /** The shop paused this bag for the day: nothing goes on sale. */
  @Prop({ type: Boolean, default: false })
  skipped!: boolean;

  /** The offer that put the day's bags on sale; written once, in the publication's transaction. */
  @Prop({ type: Types.ObjectId, ref: 'Offer' })
  offerId?: Types.ObjectId;

  /** The last refused publication; cleared when the day goes on sale. */
  @Prop({ type: DayFailureSchema })
  failure?: DayFailure;

  /** The alert 20 minutes before a bag that asks every day goes on sale. */
  @Prop({ type: DayAlertSchema })
  prompt?: DayAlert;

  /** The notice 15 minutes before an automatic bag goes on sale. */
  @Prop({ type: DayAlertSchema })
  notice?: DayAlert;

  /** The sweep's automatic publications tried today, at most `DAILY_BAG_MAX_ATTEMPTS`. */
  @Prop({ type: Number })
  autoAttempts?: number;

  createdAt?: Date;
  updatedAt?: Date;
}

export const DailyAvailabilitySchema = SchemaFactory.createForClass(DailyAvailability);
applyStandardSchemaConfig(DailyAvailabilitySchema);

/** One record per bag per day: two first actions at once write one (the upsert's retry finds it). */
DailyAvailabilitySchema.index(
  { listingId: 1, date: 1 },
  { name: 'daily_availability_listing_day', unique: true },
);

/**
 * The days given a quantity, by date: the one-minute sweep's first read
 * (`DailyBagsSweepService.run`), so a day the week leaves off is swept too.
 * Only rows with a quantity are indexed; the query names the same condition.
 */
DailyAvailabilitySchema.index(
  { date: 1 },
  {
    name: 'daily_availability_day_quantity',
    partialFilterExpression: { quantity: { $exists: true } },
  },
);

/** A shop's bags for one day (`GET /establishments/:id/bag-listings/today`). */
DailyAvailabilitySchema.index(
  { establishmentId: 1, date: 1 },
  { name: 'daily_availability_shop_day' },
);
