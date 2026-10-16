import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

export type MerchantPayoutLedgerDocument = MerchantPayoutLedger & Document;

/**
 * Ledger status tracking for merchant payouts
 * - PENDING_SETTLEMENT: Pickup confirmed, awaiting the weekly payout
 * - PROCESSING: Claimed by one payout run, which is transferring it now. No
 *   other run can select it, so it is never transferred twice. A run that
 *   cannot say whether the money left (the transfer threw, or the ledger
 *   write after a sent transfer failed) leaves it here for an admin rather
 *   than guess; the nightly retry job reports every entry stuck here.
 * - PAID_OUT: Bank transfer completed
 * - FAILED: Bank transfer refused (will retry)
 *
 * PENDING_SETTLEMENT -> PROCESSING -> PAID_OUT | FAILED
 * FAILED -> PROCESSING (retry). PAID_OUT is final.
 */
export enum LedgerStatus {
  PENDING_SETTLEMENT = 'pending_settlement',
  PROCESSING = 'processing',
  PAID_OUT = 'paid_out',
  FAILED = 'failed',
}

/**
 * MerchantPayoutLedger Schema
 *
 * Tracks individual order earnings for merchants using the TGTG payment model.
 * Created when pickup is confirmed, aggregated for monthly payouts.
 *
 * Revenue Split: 75% Merchant / 25% Platform
 */
@Schema({ timestamps: true })
export class MerchantPayoutLedger {
  // =============================================================================
  // REFERENCES
  // =============================================================================

  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  merchantId!: Types.ObjectId;

  @Prop({ required: true })
  merchantName!: string;

  @Prop({ required: true })
  merchantEmail!: string;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Order' }) // ✅ Removed unique: true (schema-level at line 136)
  orderId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Payment' })
  paymentId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Establishment' })
  establishmentId!: Types.ObjectId;

  // =============================================================================
  // FINANCIAL AMOUNTS
  // =============================================================================

  @Prop({ required: true, min: 0 })
  orderTotal!: number;

  @Prop({ required: true, min: 0 })
  merchantAmount!: number;

  @Prop({ required: true, min: 0 })
  platformFee!: number;

  @Prop({ type: String, default: 'TND' })
  currency!: string;

  // =============================================================================
  // STATUS TRACKING
  // =============================================================================

  @Prop({
    type: String,
    enum: LedgerStatus,
    default: LedgerStatus.PENDING_SETTLEMENT,
  })
  status!: LedgerStatus;

  @Prop({ required: true })
  earnedAt!: Date;

  @Prop()
  paidOutAt?: Date;

  @Prop()
  transferRef?: string;

  @Prop()
  batchId?: string;

  /**
   * The payout run that claimed this entry. Set when it moves to PROCESSING and
   * kept after PAID_OUT, so a transfer can be matched to its entries. It is
   * also passed to the bank transfer as its reference.
   */
  @Prop({ type: String })
  payoutAttemptId?: string;

  /** When the current claim was taken; cleared when the claim ends. */
  @Prop({ type: Date })
  processingStartedAt?: Date;

  /** The status the claim came from, which a released claim returns to. */
  @Prop({ type: String, enum: [LedgerStatus.PENDING_SETTLEMENT, LedgerStatus.FAILED] })
  claimedFromStatus?: LedgerStatus;

  // =============================================================================
  // ERROR HANDLING & RETRY
  // =============================================================================

  @Prop({ default: 0 })
  retryCount!: number;

  @Prop()
  lastError?: string;

  @Prop()
  nextRetryAt?: Date;
}

export const MerchantPayoutLedgerSchema = SchemaFactory.createForClass(MerchantPayoutLedger);

// =============================================================================
// INDEXES
// =============================================================================

/**
 * Merchant Payout Query Index
 * - Optimizes monthly payout aggregation by merchant
 * - Query pattern: find({ merchantId, status: 'pending_settlement' })
 */
MerchantPayoutLedgerSchema.index({ merchantId: 1, status: 1 });

/**
 * Monthly Cron Index
 * - Optimizes finding all pending payouts for monthly processing
 * - Query pattern: find({ status: 'pending_settlement' }).sort({ earnedAt: 1 })
 */
MerchantPayoutLedgerSchema.index({ status: 1, earnedAt: 1 });

/**
 * Batch Reconciliation Index
 * - Groups ledger entries by payout batch for auditing
 * - Query pattern: find({ batchId: 'BATCH-xxx' })
 */
MerchantPayoutLedgerSchema.index({ batchId: 1 }, { sparse: true });

/**
 * Order Idempotency Index (Unique)
 * - Prevents duplicate ledger entries for the same order
 * - Critical for data integrity
 */
MerchantPayoutLedgerSchema.index({ orderId: 1 }, { unique: true });

/**
 * Establishment Analytics Index
 * - Enables per-establishment payout reporting
 * - Query pattern: find({ establishmentId, createdAt: { $gte: startDate } })
 */
MerchantPayoutLedgerSchema.index({ establishmentId: 1, earnedAt: -1 });

/**
 * Failed Payout Retry Index
 * - Optimizes retry cron job queries
 * - Query pattern: find({ status: 'failed', nextRetryAt: { $lte: now } })
 */
MerchantPayoutLedgerSchema.index({ status: 1, nextRetryAt: 1 }, { sparse: true });
