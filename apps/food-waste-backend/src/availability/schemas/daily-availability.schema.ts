import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { applyStandardSchemaConfig } from '../../common/utils/schema-config.util';

export type DailyAvailabilityDocument = DailyAvailability & Document;

/** Why the day's bags could not go on sale: the refusal's error code, shown in the shop's language. */
@Schema({ _id: false })
export class DayFailure {
  @Prop({ type: String, required: true })
  code!: string;

  @Prop({ type: Date, required: true })
  at!: Date;
}

export const DayFailureSchema = SchemaFactory.createForClass(DayFailure);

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

/** A shop's bags for one day (`GET /establishments/:id/bag-listings/today`). */
DailyAvailabilitySchema.index(
  { establishmentId: 1, date: 1 },
  { name: 'daily_availability_shop_day' },
);
