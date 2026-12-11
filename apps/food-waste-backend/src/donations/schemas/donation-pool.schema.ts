import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Types } from 'mongoose';

import { DonationGoalCategory } from '@foodwaste/shared';

export type DonationPoolDocument = DonationPool & Document;

/**
 * Status of the donation pool
 */
export enum DonationPoolStatus {
  ACTIVE = 'active',
  FUNDED = 'funded',
  DISTRIBUTED = 'distributed',
  ARCHIVED = 'archived',
  /**
   * LEGACY: a round whose last goal was funded, waiting for an admin to start
   * the next. No longer written: the pool loops (owner, 2026-11-18). A stored
   * one is shown until the next donation continues it.
   */
  SEASON_COMPLETE = 'season_complete',
}

/**
 * Distribution history entry for tracking where donations went
 */
export interface DistributionHistoryEntry {
  amount: number;
  mealCount: number;
  beneficiaryOrganization: string;
  distributedAt: Date;
  receipts: string[];
  notes?: string;
  distributedBy: Types.ObjectId;
}

/**
 * Metadata for donation pool tracking and analytics
 */
export interface DonationPoolMetadata {
  createdBy?: Types.ObjectId;
  lastUpdatedBy?: Types.ObjectId;
  campaignId?: string;
  targetDate?: Date;
  description?: string;
  impactArea?: string;
  partnerOrganizations?: string[];
}

/**
 * DonationPool Schema
 * Tracks the global donation pool that accumulates from all orders
 * Enterprise-grade with full audit trail and distribution tracking
 */
@Schema({ timestamps: true })
export class DonationPool {
  @Prop({ required: true, default: 0, min: 0 })
  currentAmount!: number;

  @Prop({ required: true, default: 1000, min: 0 })
  targetAmount!: number;

  @Prop({ required: true, default: 0, min: 0 })
  mealCount!: number;

  @Prop({ required: true, default: 0, min: 0 })
  contributorCount!: number;

  @Prop({ required: true, default: 0, min: 0 })
  totalDistributed!: number;

  @Prop({ type: String, enum: DonationPoolStatus, default: DonationPoolStatus.ACTIVE })
  status!: DonationPoolStatus;

  @Prop({ required: true, default: 'Community Food Relief' })
  cause!: string;

  @Prop({
    type: String,
    enum: DonationGoalCategory,
    required: true,
    default: DonationGoalCategory.TSHIRTS,
  })
  activeGoalCategory!: DonationGoalCategory;

  @Prop({ type: Date, required: true })
  startDate!: Date;

  @Prop({ type: Date })
  targetDate?: Date;

  @Prop({
    type: [
      {
        amount: { type: Number, required: true, min: 0 },
        mealCount: { type: Number, required: true, min: 0 },
        beneficiaryOrganization: { type: String, required: true },
        distributedAt: { type: Date, required: true },
        receipts: { type: [String], default: [] },
        notes: String,
        distributedBy: { type: Types.ObjectId, ref: 'User', required: true },
      },
    ],
    default: [],
  })
  distributionHistory!: DistributionHistoryEntry[];

  @Prop({ type: Object })
  metadata?: DonationPoolMetadata;

  /** This goal's round: each goal counts its own (a funded pool opens its goal's next). */
  @Prop({ required: true, default: 1, min: 1 })
  season!: number;

  @Prop({ required: true, default: 0, min: 0 })
  goalIndex!: number;

  @Prop({ type: [String], enum: DonationGoalCategory, default: [] })
  completedGoals!: DonationGoalCategory[];

  @Prop({ default: false })
  isArchived!: boolean;

  @Prop({ type: Date })
  archivedAt?: Date;
}

export const DonationPoolSchema = SchemaFactory.createForClass(DonationPool);

// Indexes for performance optimization
DonationPoolSchema.index({ status: 1, isArchived: 1 });

/** The name of the index that keeps one ACTIVE pool per goal. */
export const ACTIVE_POOL_PER_GOAL_INDEX = 'uniq_active_pool_per_goal';

/**
 * At most one ACTIVE, non-archived pool per goal: five goals, five pools open
 * at once, each its own goal's current round (`season`). A gift credits "the
 * ACTIVE pool of its goal" by a `findOneAndUpdate`, so a second ACTIVE pool of
 * one goal would make every credit to it arbitrary and split its progress.
 *
 * It has to be enforced by the database, not by application code: the backend
 * runs PM2 in cluster mode, and two writes that both find a goal with no
 * ACTIVE pool both open one (`DonationsService.openGoalPool`). Only a unique
 * index serialises inserts across processes; the losing writer's E11000 (or
 * its transaction's write conflict) is its normal path.
 *
 * It replaced `uniq_single_active_pool` (one ACTIVE pool in all), dropped by
 * migration 20261211-01 before this one is built.
 *
 * partialFilterExpression, never `sparse` - MongoDB rejects an index declaring
 * both, and it then silently never builds.
 */
DonationPoolSchema.index(
  { activeGoalCategory: 1 },
  {
    name: ACTIVE_POOL_PER_GOAL_INDEX,
    unique: true,
    partialFilterExpression: { status: DonationPoolStatus.ACTIVE, isArchived: false },
  },
);
DonationPoolSchema.index({ startDate: -1 });
DonationPoolSchema.index({ createdAt: -1 });
DonationPoolSchema.index({ season: 1, status: 1 });

// Virtual for calculating progress percentage
DonationPoolSchema.virtual('progressPercentage').get(function (this: DonationPoolDocument) {
  if (this.targetAmount === 0) {
    return 0;
  }
  return Math.min((this.currentAmount / this.targetAmount) * 100, 100);
});

// Virtual for checking if target is reached
DonationPoolSchema.virtual('isTargetReached').get(function (this: DonationPoolDocument) {
  return this.currentAmount >= this.targetAmount;
});

// Ensure virtuals are included in JSON
DonationPoolSchema.set('toJSON', { virtuals: true });
DonationPoolSchema.set('toObject', { virtuals: true });
