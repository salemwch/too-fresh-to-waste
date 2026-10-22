import { OrderIssueReason, OrderIssueStatus, ORDER_ISSUE_DESCRIPTION_MAX } from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type OrderIssueDocument = OrderIssue & Document;

/**
 * A consumer's report of a problem with one of their orders
 * (`.claude/work/order-issue-reports.md`). One per order. Support acts on it
 * from the email it triggers; the photo stays in the private bucket and only
 * its storage path is kept here, never a URL.
 */
@Schema({ timestamps: true, collection: 'order_issues' })
export class OrderIssue {
  @Prop({ type: Types.ObjectId, ref: 'Order', required: true })
  orderId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'User', required: true })
  consumerId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment', required: true })
  establishmentId!: Types.ObjectId;

  @Prop({ type: String, enum: Object.values(OrderIssueReason), required: true })
  reason!: OrderIssueReason;

  /** As typed (trimmed). Escaped wherever it is rendered; only the email renders it. */
  @Prop({ type: String, maxlength: ORDER_ISSUE_DESCRIPTION_MAX, default: null })
  description?: string | null;

  /** `order-issues/<orderId>/<uuid>.webp` in SUPABASE_PRIVATE_BUCKET, or null. */
  @Prop({ type: String, default: null })
  photoPath?: string | null;

  @Prop({
    type: String,
    enum: Object.values(OrderIssueStatus),
    default: OrderIssueStatus.OPEN,
  })
  status!: OrderIssueStatus;

  /** Support outbox: null until the email went out (see SupportCaseMailerService). */
  @Prop({ type: Date, default: null })
  supportEmailSentAt?: Date | null;

  @Prop({ type: Number, default: 0, min: 0 })
  supportEmailAttempts!: number;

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

  /**
   * Set when the consumer's account was deleted or anonymised: the photo was
   * removed from the bucket and the text cleared (OrderIssuesPrivacyService).
   * The row stays for support and audit.
   */
  @Prop({ type: Date, default: null })
  consumerDataErasedAt?: Date | null;

  createdAt?: Date;
  updatedAt?: Date;
}

export const OrderIssueSchema = SchemaFactory.createForClass(OrderIssue);

/*
 * One report per order. This index is the guarantee, not the service's
 * pre-check: two submissions racing both pass the check, and the second insert
 * fails here with E11000, which the service answers with 409 (and deletes the
 * photo it had uploaded). Created by the release step (database/migrate.ts).
 */
OrderIssueSchema.index({ orderId: 1 }, { unique: true });
// The support-email sweep: unsent reports, oldest first.
OrderIssueSchema.index({ supportEmailSentAt: 1, createdAt: 1 });
// A consumer's reports: the data export (newest first) and erasure on account deletion.
OrderIssueSchema.index({ consumerId: 1, createdAt: -1 });

// The privacy sweep: which authors still have report data (and which have a
// photo left after their erasure). OrderIssuesPrivacyService.sweepClosedAccounts.
OrderIssueSchema.index({ consumerDataErasedAt: 1, consumerId: 1 });
