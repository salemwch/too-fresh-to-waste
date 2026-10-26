import {
  SocialPlatform,
  SocialPostKind,
  SocialPostRefusalReason,
  SocialPostStatus,
} from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

/**
 * A link a customer sent for a bag they saved: their video or photo post that
 * tags @toofreshtowaste and the shop (`SocialPostsService`). An admin or
 * moderator approves it, which adds the points once, or refuses it with a
 * reason, after which the bag's link box opens again.
 *
 * `live` is true while the claim is pending or approved and absent once it is
 * refused. The two unique indexes below are partial on it, so they hold only
 * for live claims: one live claim per order (a video or a photo, never both,
 * and not a second one while the first waits), and one live claim per post
 * (the same post cannot be sent twice, by anyone). A refused link frees both,
 * so the customer can fix the post and send the same link again.
 */
@Schema({ collection: 'socialpostclaims', timestamps: true })
export class SocialPostClaim {
  @Prop({ type: Types.ObjectId, required: true })
  userId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, required: true })
  establishmentId!: Types.ObjectId;

  /** What the customer says they posted. */
  @Prop({ type: String, enum: Object.values(SocialPostKind), required: true })
  kind!: SocialPostKind;

  /** The link as sent: trimmed, `https`, opened by the moderator. */
  @Prop({ type: String, required: true })
  url!: string;

  /** The post, platform-wide (`parseSocialPostLink`). */
  @Prop({ type: String, required: true })
  urlKey!: string;

  @Prop({ type: String, enum: Object.values(SocialPlatform), required: true })
  platform!: SocialPlatform;

  @Prop({
    type: String,
    enum: Object.values(SocialPostStatus),
    required: true,
    default: SocialPostStatus.PENDING,
  })
  status!: SocialPostStatus;

  /** Set while pending or approved; unset when refused. See the class comment. */
  @Prop({ type: Boolean })
  live?: boolean;

  /** What was approved: the moderator may approve a video as a photo. */
  @Prop({ type: String, enum: Object.values(SocialPostKind) })
  approvedKind?: SocialPostKind;

  /** The points added on approval. */
  @Prop({ type: Number })
  pointsAwarded?: number;

  @Prop({ type: String, enum: Object.values(SocialPostRefusalReason) })
  refusalReason?: SocialPostRefusalReason;

  /** The admin or moderator who decided. */
  @Prop({ type: Types.ObjectId })
  decidedBy?: Types.ObjectId;

  @Prop({ type: Date })
  decidedAt?: Date;

  createdAt!: Date;
  updatedAt!: Date;
}

export type SocialPostClaimDocument = SocialPostClaim & Document;
export const SocialPostClaimSchema = SchemaFactory.createForClass(SocialPostClaim);

/** One live claim per order: a video or a photo, never both, never two at once. */
SocialPostClaimSchema.index(
  { orderId: 1 },
  { unique: true, partialFilterExpression: { live: true }, name: 'uniq_live_claim_per_order' },
);
/** One live claim per post, across every customer. */
SocialPostClaimSchema.index(
  { urlKey: 1 },
  { unique: true, partialFilterExpression: { live: true }, name: 'uniq_live_claim_per_post' },
);
/** The bag's link box: its latest claim, refused ones included. */
SocialPostClaimSchema.index({ orderId: 1, createdAt: -1 });
/** The moderation queue: pending oldest first; approved or refused newest decided first. */
SocialPostClaimSchema.index({ status: 1, createdAt: 1 });
SocialPostClaimSchema.index({ status: 1, decidedAt: -1 });
