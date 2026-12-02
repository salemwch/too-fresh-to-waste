import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { applyStandardSchemaConfig } from '../../common/utils/schema-config.util';

export type ListingOfferEventDocument = ListingOfferEvent & Document;

/**
 * What happened to a listing's offer: put on sale (`published`, once, when
 * the listing made it), taken off sale before its window ended
 * (`cancelled`), and put back on sale from cancelled (`reopened`).
 */
export const LISTING_OFFER_EVENT_TYPES = ['published', 'cancelled', 'reopened', 'deleted'] as const;

export type ListingOfferEventType = (typeof LISTING_OFFER_EVENT_TYPES)[number];

/**
 * One step in the life of the offer a Surprise Bag listing put on sale for
 * one day (`.claude/work/merchant-daily-availability.md`, Cancel and reopen),
 * for audit. Append-only, and written in the transaction of the change it
 * records, so neither is ever saved without the other. A reopening puts the
 * same offer back on sale, so the offer still counts once, however often it
 * was cancelled and reopened: count offers, never these.
 */
@Schema({ collection: 'listing_offer_events' })
export class ListingOfferEvent {
  @Prop({ type: Types.ObjectId, ref: 'Offer', required: true })
  offerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'BagListing', required: true })
  listingId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  /** The Tunis day the listing made the offer for (`Offer.availabilityDate`). */
  @Prop({ type: String, required: true })
  date!: string;

  @Prop({ type: String, enum: LISTING_OFFER_EVENT_TYPES, required: true })
  type!: ListingOfferEventType;

  /** The status it moved from; absent on `published`, which made the offer. */
  @Prop({ type: String })
  from?: string;

  /** Who did it, and in which role; absent when the platform did. */
  @Prop({ type: Types.ObjectId, ref: 'User' })
  by?: Types.ObjectId;

  @Prop({ type: String })
  role?: string;

  @Prop({ type: Date, required: true })
  at!: Date;
}

export const ListingOfferEventSchema = SchemaFactory.createForClass(ListingOfferEvent);
applyStandardSchemaConfig(ListingOfferEventSchema);

/** One publication per offer: the listing's day goes on sale once, then only reopens. */
ListingOfferEventSchema.index(
  { offerId: 1 },
  {
    name: 'listing_offer_events_one_publication',
    unique: true,
    partialFilterExpression: { type: 'published' },
  },
);

/** What happened to a shop's bags on one day, in order. */
ListingOfferEventSchema.index(
  { establishmentId: 1, date: 1, at: 1 },
  { name: 'listing_offer_events_shop_day' },
);
