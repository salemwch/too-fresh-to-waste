import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Query, Types } from 'mongoose';

import { DonationGoalCategory } from '@foodwaste/shared';

import { applySoftDeleteFilter } from '../../common/utils/soft-delete-aggregate.util';

export type UserDonationDocument = UserDonation & Document;

/**
 * Badge types for gamification
 */
export enum DonationBadge {
  FIRST_STEP = 'first_step',
  COMMUNITY_HELPER = 'community_helper',
  IMPACT_MAKER = 'impact_maker',
  FOOD_HERO = 'food_hero',
  CHAMPION = 'champion',
}

/**
 * How a gift found its goal (owner, 2026-12-11): the customer chooses within
 * 24 h of the order's completion, otherwise the sequence rule does.
 */
export enum DonationAllocation {
  PENDING = 'PENDING',
  CHOSEN = 'CHOSEN',
  AUTO = 'AUTO',
}

/** One pool a gift credited, and how much went to it. */
export interface DonationAllocationEntry {
  poolId: Types.ObjectId;
  category: DonationGoalCategory;
  amount: number;
}

/** How a refund settled a gift (`UserDonation.reversalOutcome`). */
export type DonationReversalOutcome = 'POOL_REDUCED' | 'ABSORBED_BY_PLATFORM' | 'NOT_ALLOCATED';

/**
 * Metadata for user donation tracking
 */
export interface UserDonationMetadata {
  deviceInfo?: string;
  platform?: 'mobile' | 'web';
  sessionId?: string;
  campaignId?: string;
}

/**
 * UserDonation Schema
 * Tracks individual user contributions from each order
 * Enterprise-grade with gamification support and full audit trail
 */
@Schema({ timestamps: true })
export class UserDonation {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  userId!: Types.ObjectId;

  @Prop({ required: true, type: Types.ObjectId, ref: 'Order' })
  orderId!: Types.ObjectId;

  /**
   * The first pool the gift credited, set when it is allocated. Absent while
   * the gift waits for its goal (`allocation: PENDING`). Every gift stored
   * before the choice of goal carries it (it was required then).
   */
  @Prop({ type: Types.ObjectId, ref: 'DonationPool' })
  donationPoolId?: Types.ObjectId;

  /**
   * The merchant whose sale produced this contribution. Denormalized rather
   * than joined through the order: the merchant ledger is read on every
   * dashboard load, and a $lookup between user_donations and orders on that
   * path is the N+1-shaped cost .claude/rules/performance.md rule 7 forbids.
   */
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  merchantId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment' })
  establishmentId?: Types.ObjectId;

  /**
   * The goal of the first pool the gift credited, set at allocation with
   * `donationPoolId`. A gift that overflowed into a next round names every
   * pool it reached in `allocations`; this field keeps the first for the
   * readers that group by it. On a gift allocated before the choice of goal,
   * the goal the single pool was funding at write time.
   */
  @Prop({ type: String, enum: DonationGoalCategory })
  goalCategoryAtContribution?: DonationGoalCategory;

  /**
   * How the gift found its goal. PENDING: waiting for the customer's choice
   * until `choiceDeadline`; CHOSEN: the customer's goal; AUTO: the deadline
   * passed (or the account was closed) and the sequence rule chose. Absent on
   * a gift allocated before the choice existed.
   */
  @Prop({ type: String, enum: DonationAllocation })
  allocation?: DonationAllocation;

  /** When a PENDING gift is allocated AUTO: its order's completion + 24 h. */
  @Prop({ type: Date })
  choiceDeadline?: Date;

  /** When the gift was credited to its goal (CHOSEN or AUTO). */
  @Prop({ type: Date })
  allocatedAt?: Date;

  /**
   * Every pool the gift credited and how much, in order: one entry, or more
   * when it filled a round and the rest went on. A refund reverses each one.
   */
  @Prop({
    type: [
      {
        _id: false,
        poolId: { type: Types.ObjectId, ref: 'DonationPool', required: true },
        category: { type: String, enum: DonationGoalCategory, required: true },
        amount: { type: Number, required: true, min: 0 },
      },
    ],
    default: undefined,
  })
  allocations?: DonationAllocationEntry[];

  @Prop({ required: true, min: 0 })
  amount!: number;

  @Prop({ required: true, default: 'TND' })
  currency!: string;

  @Prop({ type: Date, required: true, default: Date.now })
  contributedAt!: Date;

  @Prop({ default: false })
  isAnonymous!: boolean;

  @Prop({ type: [String], enum: DonationBadge, default: [] })
  badgesEarned!: DonationBadge[];

  /** originalPrice - userPrice, computed once at order time. Frontend only renders. */
  @Prop({ required: true, default: 0, min: 0 })
  moneySaved!: number;

  @Prop({ type: Object })
  metadata?: UserDonationMetadata;

  /**
   * Set when the order this contribution came from was refunded - the sale no
   * longer happened, so it is no longer the customer's contribution. Reversed
   * contributions are hidden from every read, like soft-deleted ones.
   */
  @Prop({ type: Date, default: null })
  reversedAt?: Date | null;

  @Prop({ type: String })
  reversalReason?: string;

  /**
   * How the reversal was settled. POOL_REDUCED: the goal was still being
   * funded, so the amount came back out of the pool. ABSORBED_BY_PLATFORM: the
   * goal had already been funded and cannot be un-funded, so the charity keeps
   * the money and TFTW pays for it (when a gift reached several pools, any
   * part absorbed makes the whole ABSORBED_BY_PLATFORM; the ledger keeps the
   * exact part). NOT_ALLOCATED: the gift was still waiting for its goal, so
   * no pool had it.
   */
  @Prop({ type: String, enum: ['POOL_REDUCED', 'ABSORBED_BY_PLATFORM', 'NOT_ALLOCATED'] })
  reversalOutcome?: DonationReversalOutcome;

  @Prop({ default: false })
  isDeleted!: boolean;

  @Prop({ type: Date })
  deletedAt?: Date;

  @Prop({ type: String })
  deletedBy?: string;
}

export const UserDonationSchema = SchemaFactory.createForClass(UserDonation);

// Compound indexes for efficient queries
UserDonationSchema.index({ userId: 1, contributedAt: -1 });
UserDonationSchema.index({ merchantId: 1, contributedAt: -1 });
UserDonationSchema.index({ donationPoolId: 1, userId: 1 });
UserDonationSchema.index({ orderId: 1 }, { unique: true });
UserDonationSchema.index({ isDeleted: 1, userId: 1 });
UserDonationSchema.index({ isDeleted: 1, deletedAt: 1 }, { sparse: true });
UserDonationSchema.index({ createdAt: -1 });
/** The sweep: PENDING gifts whose choice deadline has passed, oldest first. */
UserDonationSchema.index(
  { choiceDeadline: 1 },
  {
    name: 'pending_gifts_by_deadline',
    partialFilterExpression: { allocation: DonationAllocation.PENDING },
  },
);
/** A customer's waiting gifts (`GET /donations/me/pending`, the choice). */
UserDonationSchema.index(
  { userId: 1, choiceDeadline: 1 },
  {
    name: 'pending_gifts_by_user',
    partialFilterExpression: { allocation: DonationAllocation.PENDING },
  },
);

// =============================================================================
// SOFT-DELETE MIDDLEWARE — Auto-exclude deleted donations from queries
// Bypass with: .setOptions({ includeDeleted: true })
// =============================================================================

// A reversed contribution (its order was refunded) is hidden the same way.
// `reversedAt: null` also matches documents written before the field existed.
UserDonationSchema.pre<Query<UserDonationDocument[], UserDonationDocument>>(
  /^find/,
  function (next) {
    const queryOptions = this.getOptions() as Record<string, unknown> | undefined;
    if (queryOptions?.['includeDeleted'] !== true) {
      this.where({ isDeleted: { $ne: true }, reversedAt: null });
    }
    next();
  },
);

UserDonationSchema.pre('aggregate', function () {
  const options = (this as { options?: Record<string, unknown> }).options;
  if (options?.['includeDeleted'] !== true) {
    applySoftDeleteFilter(this);
    this.pipeline().splice(1, 0, { $match: { reversedAt: null } });
  }
});
