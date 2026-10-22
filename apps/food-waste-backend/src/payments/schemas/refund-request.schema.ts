import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type RefundRequestDocument = RefundRequest & Document;

@Schema({ timestamps: true, collection: 'refund_requests' })
export class RefundRequest {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  requestedBy!: Types.ObjectId;

  @Prop({
    type: String,
    enum: ['consumer_cancel', 'merchant_cancel', 'anomalous_payment', 'admin'],
    required: true,
  })
  reason!: string;

  @Prop({ type: Number, required: true })
  amount!: number;

  @Prop({ type: String, default: 'TND' })
  currency!: string;

  @Prop({ type: String })
  providerReference?: string;

  @Prop({
    type: String,
    enum: ['pending', 'approved', 'completed', 'rejected'],
    default: 'pending',
  })
  status!: string;

  @Prop({ type: String })
  externalRefundReference?: string;

  @Prop({ type: Types.ObjectId, ref: 'User' })
  completedBy?: Types.ObjectId;

  @Prop({ type: Date })
  completedAt?: Date;

  @Prop({ type: String })
  notes?: string;

  /*
   * Support outbox (order-issues/support-case-mailer.service.ts). Nothing
   * refunds a case automatically: a person does it in the Konnect dashboard,
   * so support must hear about every consumer_cancel and merchant_cancel case.
   * Sent after the case commits; a 5-minute sweep retries what failed.
   *
   * Cases with no `supportEmailAttempts` were written by a version without
   * the outbox: the sweep mails them only when created from
   * SUPPORT_OUTBOX_LAUNCH (cases the previous version opened during the
   * deploy), never older ones.
   */
  @Prop({ type: Date, default: null })
  supportEmailSentAt?: Date | null;

  @Prop({ type: Number, default: 0, min: 0 })
  supportEmailAttempts?: number;

  /** When the last send was claimed; a claim younger than the sweep's lease is left alone. */
  @Prop({ type: Date, default: null })
  supportEmailLastAttemptAt?: Date | null;

  /** Not tried again before this: the claim's lease, then the retry delay. */
  @Prop({ type: Date, default: null })
  supportEmailNextAttemptAt?: Date | null;

  /** When the one "still not sent" alert went out (at most once per case). */
  @Prop({ type: Date, default: null })
  supportEmailAlertedAt?: Date | null;

  /**
   * Why this case can never be mailed (its report or order no longer exists).
   * Set once; the sweep stops trying it and support is alerted once.
   */
  @Prop({ type: String, default: null })
  supportEmailNotSendable?: string | null;
}

export const RefundRequestSchema = SchemaFactory.createForClass(RefundRequest);

/*
 * A refund case belongs to a captured payment, not to an order: one order can
 * have several (a superseded attempt captured late, then the attempt that
 * paid). Unique per order meant the second captured payment silently got no
 * case, and an order with an anomalous case could not be refunded at all.
 * Replaces { orderId: 1 } unique - see scripts/migrations/scope-refund-request-index.ts.
 */
RefundRequestSchema.index(
  { providerReference: 1 },
  { unique: true, partialFilterExpression: { providerReference: { $type: 'string' } } },
);
RefundRequestSchema.index({ orderId: 1, createdAt: -1 });
RefundRequestSchema.index({ status: 1, createdAt: -1 });
// The support-email sweep: unsent cases, oldest first.
RefundRequestSchema.index({ supportEmailSentAt: 1, createdAt: 1 });
