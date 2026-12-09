import { PointReasonCode } from '@foodwaste/shared';
import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { Document, Types } from 'mongoose';

export enum BadgeType {
  NEWCOMER = 'newcomer',
  ECO_WARRIOR = 'eco_warrior',
  FREQUENT_SAVER = 'frequent_saver',
  EARLY_BIRD = 'early_bird',
  NIGHT_OWL = 'night_owl',
  LOYAL_CUSTOMER = 'loyal_customer',
  SUPER_SAVER = 'super_saver',
  COMMUNITY_CHAMPION = 'community_champion',
  STREAK_MASTER = 'streak_master',
  REFERRAL_CHAMPION = 'referral_champion',
  BUSINESS_RECRUITER = 'business_recruiter',
  REVIEWER = 'reviewer',
}

@Schema({ _id: false })
export class Badge {
  @Prop({ required: true, enum: BadgeType })
  type!: BadgeType;

  @Prop({ required: true })
  earnedAt!: Date;

  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  description!: string;

  @Prop({ required: true })
  iconUrl!: string;
}

/**
 * The numbers in a transaction's reason (`{ bags: 2 }`, `{ day: 5 }`), which
 * the app interpolates into its translated label. Fixed optional fields rather
 * than a free-form map, so each one is validated and documented.
 */
@Schema({ _id: false })
export class PointReasonParams {
  @ApiPropertyOptional({ type: Number, description: 'Bags picked up, bought or sold' })
  @Prop({ type: Number })
  bags?: number;

  @ApiPropertyOptional({ type: Number, description: 'Separate completed orders' })
  @Prop({ type: Number })
  orders?: number;

  @ApiPropertyOptional({ type: Number, description: 'Login streak day reached' })
  @Prop({ type: Number })
  day?: number;

  @ApiPropertyOptional({ type: Number, description: 'Length of the purchase streak window' })
  @Prop({ type: Number })
  days?: number;
}

/** What a points award was for: every caller of `LoyaltyService.addPoints` names one. */
export interface PointReason {
  code: PointReasonCode;
  params?: PointReasonParams;
}

/**
 * On an order's points row while its `order.completed` work is not all done:
 * what the retry needs, and when it runs. Written with the points, in the same
 * update, and removed by the run that finishes every step, so an order whose
 * points were paid cannot lose the rest of its work. The catch-up sweep
 * (`OrderEventsListener.retryDueOrderCompletions`) runs it at
 * `nextAttemptAt`; after the last retry `nextAttemptAt` is removed and
 * `parkedAt` set, for a person to look at.
 */
@Schema({ _id: false })
export class OrderCompletionPending {
  /** The merchant's user id, as the event carried it (not cast: the retry passes it on). */
  @Prop({ type: String, required: true })
  merchantId!: string;

  @Prop({ type: Date, required: true })
  completedAt!: Date;

  @Prop({ type: Number, required: true })
  bags!: number;

  /** Retries the sweep has taken so far. */
  @Prop({ type: Number, default: 0 })
  attempts!: number;

  @Prop({ type: Date })
  nextAttemptAt?: Date | undefined;

  @Prop({ type: Date })
  parkedAt?: Date | undefined;
}

// Private to this file: an embedded schema exported here would be registered
// as a collection (`database/__tests__/schema-registry.spec.ts`).
const OrderCompletionPendingSchema = SchemaFactory.createForClass(OrderCompletionPending);

@Schema({ _id: false })
export class PointTransaction {
  @Prop({ required: true })
  amount!: number;

  @Prop({ required: true, enum: ['earned', 'redeemed', 'expired', 'donated'] })
  type!: string;

  /**
   * English text. Still written next to `reasonCode` because older app
   * versions show it, and the only text on rows stored before codes existed.
   * Free text as typed for `ADMIN_ADJUSTMENT` and `DONATION_MESSAGE`.
   */
  @Prop({ required: true })
  reason!: string;

  /**
   * What the transaction was for, so an app can translate it. Optional: rows
   * stored before it existed have none, and are not backfilled.
   */
  @ApiPropertyOptional({ type: String, enum: PointReasonCode, enumName: 'PointReasonCode' })
  @Prop({ type: String, enum: Object.values(PointReasonCode) })
  reasonCode?: PointReasonCode | undefined;

  @ApiPropertyOptional({ type: () => PointReasonParams })
  @Prop({ type: PointReasonParams })
  reasonParams?: PointReasonParams | undefined;

  @Prop({ type: Types.ObjectId, ref: 'Order' })
  orderId?: Types.ObjectId | undefined;

  @Prop({ type: Types.ObjectId, ref: 'Offer' })
  offerId?: Types.ObjectId | undefined;

  @Prop({ required: true, default: Date.now })
  createdAt!: Date;

  @Prop({ type: Date })
  expiresAt?: Date | undefined;

  @Prop({ type: Number })
  bagCount?: number | undefined;

  /**
   * On an order's points row only: whether its bags were counted toward the
   * purchase streak. Written `false` with the row and flipped to `true` by
   * the update that counts the bags, so a redelivered `order.completed`
   * counts them once, ever, also when the first delivery stopped between the
   * points and the streak. Absent on rows stored before 2026-10-24, whose bags
   * were counted then: absent never matches, so they are never counted again.
   */
  @Prop({ type: Boolean })
  streakBagsCounted?: boolean | undefined;

  /**
   * On an order's points row only: the once-per-order work its
   * `order.completed` still owes (`ORDER_EFFECTS`). Each is taken off by the
   * transaction that does it, so a redelivery finds it gone. Absent on rows
   * stored before 2026-10-24, whose work was done then: nothing to take off.
   */
  @Prop({ type: [String], default: undefined })
  orderEffectsPending?: string[] | undefined;

  /**
   * On an order's points row only: set with `streakBagsCounted: true` by the
   * update that counts its bags, and taken off by the purchase-streak claim
   * that this order makes. The claim and its points commit in one
   * transaction, so a failed payment leaves the flag, and the retry of the
   * same order claims the bonus (once: the claim requires and removes it).
   */
  @Prop({ type: Boolean })
  streakClaimOpen?: boolean | undefined;

  @Prop({ type: OrderCompletionPendingSchema, default: undefined })
  completionPending?: OrderCompletionPending | undefined;
}

@Schema({ _id: false })
export class Tier {
  @Prop({ required: true })
  name!: string;

  @Prop({ required: true })
  minPoints!: number;

  @Prop({ required: true })
  multiplier!: number;

  @Prop([String])
  benefits!: string[];
}

// =============================================================================
// GAMIFICATION: Friend Referral Tracking
// =============================================================================

/**
 * What a referral waits for before it pays (owner, 2026-12-09;
 * `REFERRAL_TARGET`): the friend's first completed orders within 30 days of
 * signing up, or the shop's first completed sales within 30 days of its
 * approval. A referral stored without one was made under the old rule (bags
 * counted per event): the daily settlement moves one still inside its deadline
 * to this rule and expires the others.
 */
export enum ReferralQualifier {
  FIRST_ORDERS = 'first_orders',
  FIRST_SALES = 'first_sales',
}

export enum FriendReferralStatus {
  PENDING = 'pending', // Friend signed up, first orders not completed yet
  COMPLETED = 'completed', // Friend completed them in time, both paid
  EXPIRED = 'expired', // Not completed in time (or an old-rule one past its deadline): never paid
}

@Schema({ _id: false })
export class FriendReferral {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  friendUserId!: Types.ObjectId;

  @Prop({ required: true })
  referredAt!: Date;

  /**
   * The end of the friend's month: orders placed from `referredAt` until this
   * count (exclusive). Set at sign-up; an old-rule referral kept its deadline.
   */
  @Prop({ type: Date })
  expiresAt?: Date | undefined;

  @Prop({ type: String, enum: ReferralQualifier })
  qualifiesOn?: ReferralQualifier | undefined;

  /** Old rule only: the bags the friend bought. Not written any more. */
  @Prop({ required: true, default: 0 })
  friendBagCount!: number;

  /**
   * The orders already counted in `friendBagCount`, so a redelivered
   * `order.completed` counts nothing. Bounded: counting stops when the
   * referral leaves PENDING, a few orders in.
   */
  @Prop({ type: [Types.ObjectId], default: undefined })
  countedOrderIds?: Types.ObjectId[] | undefined;

  @Prop({ required: true, enum: FriendReferralStatus, default: FriendReferralStatus.PENDING })
  status!: FriendReferralStatus;

  @Prop()
  completedAt?: Date;

  @Prop({ default: 0 })
  pointsAwarded!: number;
}

// =============================================================================
// GAMIFICATION: Business Referral Tracking
// =============================================================================

export enum BusinessReferralStatus {
  PENDING = 'pending', // Waiting for an approved shop, then for its first sales
  COMPLETED = 'completed', // Sold enough in its month, referrer paid
  EXPIRED = 'expired', // Not sold enough in time (or an old-rule one past its deadline): never paid
}

@Schema({ _id: false })
export class BusinessReferral {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User' })
  businessUserId!: Types.ObjectId;

  @Prop({ type: Types.ObjectId, ref: 'Establishment' })
  establishmentId?: Types.ObjectId;

  @Prop({ required: true })
  referredAt!: Date;

  /**
   * The start of the shop's month: when one of the merchant's shops was first
   * seen approved. Unset until then; orders placed from here until `expiresAt`
   * (exclusive) count.
   */
  @Prop({ type: Date })
  windowStartsAt?: Date | undefined;

  /** The end of the shop's month (an old-rule referral: its old deadline until converted). */
  @Prop({ type: Date })
  expiresAt?: Date | undefined;

  @Prop({ type: String, enum: ReferralQualifier })
  qualifiesOn?: ReferralQualifier | undefined;

  /** Old rule only: the bags the business sold. Not written any more. */
  @Prop({ required: true, default: 0 })
  businessOrderCount!: number;

  /**
   * The orders already counted in `businessOrderCount`, so a redelivered
   * `order.completed` counts nothing. Bounded like the friend referral's.
   */
  @Prop({ type: [Types.ObjectId], default: undefined })
  countedOrderIds?: Types.ObjectId[] | undefined;

  @Prop({ type: Date })
  firstSaleAt?: Date;

  @Prop({ required: true, enum: BusinessReferralStatus, default: BusinessReferralStatus.PENDING })
  status!: BusinessReferralStatus;

  @Prop()
  completedAt?: Date;

  @Prop({ default: 0 })
  pointsAwarded!: number;
}

// =============================================================================
// GAMIFICATION: Login Streak Tracking
// =============================================================================

@Schema({ _id: false })
export class LoginStreak {
  @Prop({ required: true, default: 0 })
  currentStreak!: number; // Days in current streak

  @Prop()
  lastLoginDate?: Date; // Last login date (used to check if streak continues)

  /** @deprecated No longer written: the cap is per season. Kept until the contract step. */
  @Prop({ default: 0 })
  pointsEarnedThisMonth!: number;

  /** @deprecated No longer written: the cap is per season. Kept until the contract step. */
  @Prop()
  monthlyResetDate?: Date;

  @Prop({ default: 0 })
  longestStreak!: number; // Historical best

  /**
   * Streak points earned in the season that started at `seasonStartDate`
   * (max `LOGIN_STREAK_MAX_POINTS_PER_SEASON`). Trusted only for that season;
   * otherwise recounted from `pointsHistory` (utils/streak-season.util.ts).
   */
  @Prop({ type: Number, default: 0 })
  pointsEarnedThisSeason!: number;

  /**
   * `cycleStartDate` of the season the counter above belongs to; the epoch
   * when no season had started. null = never counted (stored before seasons).
   */
  @Prop({ type: Date, default: null })
  seasonStartDate!: Date | null;

  /**
   * The `lastLoginDate` the season counter was written with. A version that
   * pays a login without knowing the counter (a rollback) moves
   * `lastLoginDate` alone, and the mismatch makes the next read recount from
   * the ledger instead of trusting a stale counter.
   */
  @Prop({ type: Date, default: null })
  seasonCountedAt!: Date | null;
}

// =============================================================================
// GAMIFICATION: Purchase Streak Tracking
// =============================================================================

@Schema({ _id: false })
export class PurchaseStreak {
  @Prop({ required: true, default: 0 })
  bagsThisPeriod!: number; // Bags bought in current 15-day period

  @Prop()
  periodStartDate?: Date; // When current 15-day period started

  /** @deprecated No longer written: the cap is per season. Kept until the contract step. */
  @Prop({ default: false })
  completedThisMonth!: boolean;

  /** @deprecated No longer written: the cap is per season. Kept until the contract step. */
  @Prop()
  monthlyResetDate?: Date;

  @Prop({ default: 0 })
  totalStreaksCompleted!: number; // Historical count

  /**
   * Bonuses paid in the season that started at `seasonStartDate` (max
   * `PURCHASE_STREAK_MAX_PER_SEASON`). Trusted only for that season;
   * otherwise recounted from `pointsHistory` (utils/streak-season.util.ts).
   */
  @Prop({ type: Number, default: 0 })
  completionsThisSeason!: number;

  /**
   * `cycleStartDate` of the season the count above belongs to; the epoch when
   * no season had started. null = never counted (stored before seasons).
   */
  @Prop({ type: Date, default: null })
  seasonStartDate!: Date | null;
}

// =============================================================================
// GAMIFICATION: Review Tracking
// =============================================================================

@Schema({ _id: false })
export class ReviewTracking {
  @Prop({ type: [Types.ObjectId], ref: 'Order', default: [] })
  reviewedOrderIds!: Types.ObjectId[]; // Orders already reviewed (prevent duplicate points)

  @Prop({ default: 0 })
  totalReviewsCount!: number;

  @Prop({ default: 0 })
  totalReviewPoints!: number;
}

// =============================================================================
// LEADERBOARD CONSENT
// =============================================================================

@Schema({ _id: false })
export class LeaderboardConsent {
  /** true once the user has responded to the consent prompt */
  @Prop({ required: true, default: false })
  given!: boolean;

  /** true = real identity, false = show as "Anonymous" */
  @Prop({ required: true, default: false })
  showRealName!: boolean;

  @Prop({ type: Date, default: null })
  setAt?: Date | null;
}

// =============================================================================
// HEROES WALL CONSENT
// =============================================================================

/**
 * Consent to appear on the public Heroes Wall (`GET /heroes`). Two switches,
 * both off by default, so an account stored before this existed hydrates as
 * "not on the wall" and needs no migration: absent means off.
 *
 * `showPhoto` can only be true while `optedIn` is; the one writer
 * (`HeroWallService.updateConsent`) normalises it away in the same atomic
 * update. `optedInAt` is when the person last chose to be shown, so opting
 * out and in again restarts it.
 */
@Schema({ _id: false })
export class HeroWallConsent {
  @Prop({ type: Boolean, required: true, default: false })
  optedIn!: boolean;

  @Prop({ type: Boolean, required: true, default: false })
  showPhoto!: boolean;

  @Prop({ type: Date, default: null })
  optedInAt!: Date | null;

  @Prop({ type: Date, default: null })
  updatedAt!: Date | null;
}

// =============================================================================
// MAIN LOYALTY ACCOUNT SCHEMA
// =============================================================================

@Schema({ timestamps: true })
export class LoyaltyAccount {
  @Prop({ required: true, type: Types.ObjectId, ref: 'User', unique: true })
  userId!: Types.ObjectId;

  @Prop({ required: true, default: 0, min: 0 })
  totalPoints!: number;

  @Prop({ required: true, default: 0, min: 0 })
  availablePoints!: number;

  @Prop({ required: true, default: 0, min: 0 })
  lifetimePointsEarned!: number;

  @Prop({ required: true, default: 0, min: 0 })
  totalOrdersCount!: number;

  @Prop({ required: true, default: 0, min: 0 })
  totalBagsSaved!: number;

  @Prop({ required: true, default: 0, min: 0 })
  totalAmountSpent!: number;

  @Prop({ required: true, default: 'Bronze' })
  currentTier!: string;

  @Prop([Badge])
  badges!: Badge[];

  @Prop([PointTransaction])
  pointsHistory!: PointTransaction[];

  // Legacy referral (simple signup bonus - now deprecated)
  @Prop({ type: Types.ObjectId, ref: 'User' })
  referredBy?: Types.ObjectId;

  @Prop({ default: 0 })
  referralCount!: number;

  @Prop({ default: Date.now })
  joinedAt!: Date;

  @Prop()
  lastActivity?: Date;

  @Prop({ default: true })
  isActive!: boolean;

  // =============================================================================
  // GAMIFICATION: Referral Code
  // =============================================================================

  @Prop()
  referralCode?: string; // Unique code like "JOHN1234" for sharing

  // =============================================================================
  // GAMIFICATION: Friend Referrals
  // =============================================================================

  @Prop({ type: [FriendReferral], default: [] })
  friendReferrals!: FriendReferral[];

  @Prop({ default: 0 })
  friendReferralsCompleted!: number;

  // =============================================================================
  // GAMIFICATION: Business Referrals
  // =============================================================================

  @Prop({ type: [BusinessReferral], default: [] })
  businessReferrals!: BusinessReferral[];

  @Prop({ default: 0 })
  businessReferralsCompleted!: number;

  // =============================================================================
  // GAMIFICATION: Login Streak
  // =============================================================================

  @Prop({ type: LoginStreak, default: () => ({}) })
  loginStreak!: LoginStreak;

  // =============================================================================
  // GAMIFICATION: Purchase Streak
  // =============================================================================

  @Prop({ type: PurchaseStreak, default: () => ({}) })
  purchaseStreak!: PurchaseStreak;

  // =============================================================================
  // GAMIFICATION: Review Tracking
  // =============================================================================

  @Prop({ type: ReviewTracking, default: () => ({}) })
  reviewTracking!: ReviewTracking;

  // =============================================================================
  // LEADERBOARD CONSENT
  // =============================================================================

  @Prop({ type: LeaderboardConsent, default: () => ({}) })
  leaderboardConsent!: LeaderboardConsent;

  // =============================================================================
  // HEROES WALL CONSENT
  // =============================================================================

  @Prop({ type: HeroWallConsent, default: () => ({}) })
  heroWall!: HeroWallConsent;

  /**
   * The season whose "spot locked in" sheet this player has seen
   * (`SeasonProgressService.markLockedInSeen`): the app shows it once per
   * season, on any device. Null until the first one.
   */
  @Prop({ type: Types.ObjectId, ref: 'VotingCycle', default: null })
  seasonLockedInSeenCycleId?: Types.ObjectId | null;
}

export type LoyaltyAccountDocument = LoyaltyAccount & Document;
export const LoyaltyAccountSchema = SchemaFactory.createForClass(LoyaltyAccount);

// =============================================================================
// INDEXES
// =============================================================================

LoyaltyAccountSchema.index({ totalPoints: -1 });

/**
 * Covers the leaderboard ranking query exactly — see
 * `constants/leaderboard-ranking.ts`. Equality on `isActive`, then the sort
 * keys in order: `totalPoints` descending, `_id` as the tiebreak.
 *
 * The field order is the whole point. An earlier version put
 * `leaderboardConsent.given` between `isActive` and `totalPoints`; once consent
 * stopped being part of the filter, that middle field could not be skipped, so
 * the index served only the `isActive` prefix and the sort still ran in memory.
 * Verified with explain(): the query now uses IXSCAN with no SORT stage.
 */
LoyaltyAccountSchema.index({ isActive: 1, totalPoints: -1, _id: 1 });
LoyaltyAccountSchema.index({ currentTier: 1 });
LoyaltyAccountSchema.index({ referralCode: 1 }, { unique: true, sparse: true });
LoyaltyAccountSchema.index({ 'friendReferrals.friendUserId': 1 });
LoyaltyAccountSchema.index({ 'friendReferrals.status': 1, 'friendReferrals.expiresAt': 1 });
LoyaltyAccountSchema.index({ 'businessReferrals.businessUserId': 1 });
LoyaltyAccountSchema.index({ 'businessReferrals.status': 1, 'businessReferrals.expiresAt': 1 });

/**
 * Serves the order-completion retry sweep (`LoyaltyService.leaseDueOrderCompletions`):
 * `nextAttemptAt <= now`. Sparse, so it holds only the accounts with an order
 * whose work is waiting for a retry (nearly none), not one entry per account.
 */
LoyaltyAccountSchema.index(
  { 'pointsHistory.completionPending.nextAttemptAt': 1 },
  { sparse: true },
);

/**
 * Serves the first stage of the Heroes Wall query (`HeroWallService.computeWall`):
 * equality on `heroWall.optedIn`, then the bags range. The ranking sort comes
 * after a `$lookup`, so it runs in memory over the opted-in set. Partial on
 * `heroWall.optedIn: true`, so it holds only the accounts that chose to be
 * shown - a small fraction of all accounts - instead of one entry per account.
 * Partial, not sparse: absent consent means off and must stay out of it.
 */
LoyaltyAccountSchema.index(
  { 'heroWall.optedIn': 1, totalBagsSaved: -1 },
  { partialFilterExpression: { 'heroWall.optedIn': true } },
);
