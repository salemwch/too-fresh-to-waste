import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type BagSuggestionDismissalDocument = BagSuggestionDismissal & Document;

/**
 * A shop's "Not now" on one daily bag suggestion (`BagSuggestionsService`):
 * the suggestion stays hidden for the shop, on every device, until `until`.
 * One per shop and suggestion; MongoDB removes it once `until` has passed
 * (TTL), and the reads ignore one the TTL monitor has not reached yet.
 */
@Schema({ collection: 'bag_suggestion_dismissals', timestamps: true })
export class BagSuggestionDismissal {
  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  /** The suggestion's `key` (`bagSuggestionKey`). */
  @Prop({ type: String, required: true })
  key!: string;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  dismissedBy!: Types.ObjectId;

  @Prop({ type: Date, required: true })
  until!: Date;

  createdAt?: Date;
  updatedAt?: Date;
}

export const BagSuggestionDismissalSchema = SchemaFactory.createForClass(BagSuggestionDismissal);

/** One per shop and suggestion: two "Not now" at once write one record. */
BagSuggestionDismissalSchema.index(
  { establishmentId: 1, key: 1 },
  { name: 'bag_suggestion_dismissals_shop_key', unique: true },
);

/** Gone once it no longer hides anything. */
BagSuggestionDismissalSchema.index(
  { until: 1 },
  { name: 'bag_suggestion_dismissals_until_ttl', expireAfterSeconds: 0 },
);
