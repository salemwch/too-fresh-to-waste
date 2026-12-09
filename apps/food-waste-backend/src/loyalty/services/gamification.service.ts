import {
  CycleStatus,
  PointReasonCode,
  type GamificationStats,
  type SocialPostKind,
} from '@foodwaste/shared';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { LOYALTY_REVIEWED_ORDER_IDS_MAX } from '../../common/constants/document-limits.constant';
import { ClientSession, Model, Types } from 'mongoose';

import { REFERRAL_POINTS, referralWindowEnd } from '../constants/referral-points';
import { REVIEW_POINTS } from '../constants/review-points';
import {
  SOCIAL_POST_POINTS,
  SOCIAL_POST_REASON_CODES,
  SOCIAL_POST_REASON_TEXT,
} from '../constants/social-post-points';
import { LoyaltyService } from '../loyalty.service';
import {
  LoyaltyAccount,
  LoyaltyAccountDocument,
  FriendReferralStatus,
  BusinessReferralStatus,
  ReferralQualifier,
  type PurchaseStreak,
} from '../schemas/loyalty-account.schema';
import { ReferredIdentity, ReferredIdentityDocument } from '../schemas/referred-identity.schema';
import { User, UserDocument } from '../../users/schemas/user.schema';
import { VotingCycle, type VotingCycleDocument } from '../../voting/schemas/voting-cycle.schema';
import {
  NO_SEASON_START,
  isNewSeason,
  isSameSeason,
  loginPointsThisSeason,
  purchaseStreakThisSeason,
  type StreakLedgerRow,
} from '../utils/streak-season.util';

import { appError } from '../../common/errors';
/**
 * Gamification Constants
 */
export const GAMIFICATION_CONSTANTS = {
  // Login Streak: 2 points/day on streak days 1-10, max 120 per season
  // (owner decision 2026-10-24: per season, same totals - was 20 per month).
  LOGIN_STREAK_DAYS_REQUIRED: 10,
  LOGIN_STREAK_POINTS_PER_DAY: 2,
  LOGIN_STREAK_MAX_POINTS_PER_SEASON: 120,

  // Purchase Streak: 15 bags in 15 days → 10 points, up to 6 per season
  // (owner decision 2026-10-24 - was 1 per month).
  PURCHASE_STREAK_BAGS_REQUIRED: 15,
  PURCHASE_STREAK_DAYS: 15,
  PURCHASE_STREAK_POINTS: 10,
  PURCHASE_STREAK_MAX_PER_SEASON: 6,

  // Review Points: 10 per reviewed order, once. No word count: a review is
  // stars plus highlights, no text (owner decision 2026-10-24).
  REVIEW_POINTS,
} as const;

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * A new user's loyalty account, less its `userId`: what registration opens
 * (`createLoyaltyAccountForNewUser`) and what a review opens for a reviewer
 * who has none (`awardReviewPoints`).
 */
function newLoyaltyAccountFields() {
  return {
    totalPoints: 0,
    availablePoints: 0,
    lifetimePointsEarned: 0,
    totalOrdersCount: 0,
    totalAmountSpent: 0,
    currentTier: 'Bronze',
    badges: [],
    pointsHistory: [],
    joinedAt: new Date(),
    isActive: true,
  };
}

/** A pickup time from an event, which may have crossed a queue as a string. */
function readableTime(at: Date): Date {
  return Number.isNaN(at.getTime()) ? new Date() : at;
}

/**
 * GamificationService
 * Handles all gamification features for loyalty program
 */
@Injectable()
export class GamificationService {
  private readonly logger = new Logger(GamificationService.name);

  constructor(
    @InjectModel(LoyaltyAccount.name) private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(ReferredIdentity.name)
    private readonly referredIdentityModel: Model<ReferredIdentityDocument>,
    @InjectModel(User.name) private readonly userModel: Model<UserDocument>,
    private readonly loyaltyService: LoyaltyService,
    // The season, for the streak caps.
    @InjectModel(VotingCycle.name) private readonly seasonModel: Model<VotingCycleDocument>,
  ) {}

  // =============================================================================
  // LOYALTY ACCOUNT CREATION (AUTO-CREATE ON REGISTRATION)
  // =============================================================================

  /**
   * Create loyalty account for new user (auto-created on registration)
   *
   * BEST PRACTICES:
   * - ✅ Idempotent: Safe to call multiple times (checks if exists first)
   * - ✅ Fast: Minimal data, no welcome bonus (MVP requirement)
   * - ✅ Error handling: Gracefully handles duplicates
   * - ✅ Logging: Clear audit trail
   *
   * PERFORMANCE: ~50ms (single DB write)
   *
   * @param userId - User ID from registration event
   * @returns Created or existing loyalty account
   */
  async createLoyaltyAccountForNewUser(userId: string): Promise<LoyaltyAccountDocument> {
    try {
      const userIdObj = new Types.ObjectId(userId);

      // IDEMPOTENCY CHECK: Return existing account if already created
      const existingAccount = await this.loyaltyModel.findOne({ userId: userIdObj });
      if (existingAccount) {
        this.logger.log(`Loyalty account already exists for user: ${userId}`);
        return existingAccount;
      }

      // Create minimal loyalty account (MVP: just points tracking)
      const newAccount = await this.loyaltyModel.create({
        userId: userIdObj,
        ...newLoyaltyAccountFields(),
      });

      this.logger.log(`✅ Loyalty account created for user: ${userId}`);
      return newAccount;
    } catch (error) {
      // Handle duplicate key error gracefully (race condition)
      const errorCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: number }).code
          : undefined;

      if (errorCode === 11000) {
        this.logger.warn(
          `Duplicate loyalty account creation attempt for user: ${userId} (race condition handled)`,
        );
        const existingAccount = await this.loyaltyModel.findOne({
          userId: new Types.ObjectId(userId),
        });
        if (existingAccount) {
          return existingAccount;
        }
      }

      this.logger.error(
        `Failed to create loyalty account for user ${userId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  // =============================================================================
  // REFERRAL CODE GENERATION
  // =============================================================================

  /**
   * Derive a 6-char base36 suffix from a MongoDB ObjectId.
   * Deterministic and unique at app scale — no retry loop needed.
   */
  private deriveBase36Suffix(objectId: Types.ObjectId): string {
    return BigInt(`0x${objectId.toString()}`).toString(36).slice(-6);
  }

  /**
   * Normalize a firstName into a safe lowercase alphabetic prefix.
   */
  private deriveNamePrefix(firstName: string | undefined): string {
    if (!firstName) {
      return 'user';
    }
    const normalized = firstName
      .trim()
      .toLowerCase()
      .replace(/[^a-z]/g, '')
      .slice(0, 10);
    return normalized.length > 0 ? normalized : 'user';
  }

  /**
   * Generate a unique referral code for a user.
   * Format: {firstName}-{6-char base36 of LoyaltyAccount ObjectId}
   * Example: salem-k3m9p1
   */
  async generateReferralCode(userId: string): Promise<string> {
    const account = await this.loyaltyModel.findOne({ userId: new Types.ObjectId(userId) });
    if (!account) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }

    const user = await this.userModel.findById(userId).select('firstName').lean();
    const prefix = this.deriveNamePrefix(user?.firstName);
    const suffix = this.deriveBase36Suffix(account._id as Types.ObjectId);
    const code = `${prefix}-${suffix}`;

    await this.loyaltyModel.findByIdAndUpdate(account._id, { referralCode: code });
    this.logger.log(`Generated referral code ${code} for user ${userId}`);
    return code;
  }

  /**
   * Get user's referral code, generating it if absent or in the old format.
   * Old format (no hyphen) is auto-migrated to the new personalized format.
   */
  async getReferralCode(userId: string): Promise<string> {
    const account = await this.loyaltyModel.findOne({ userId: new Types.ObjectId(userId) });
    if (!account) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }

    // Auto-migrate old-format codes (e.g. USERPEEF, JOHN1234) that lack a hyphen
    if (account.referralCode?.includes('-')) {
      return account.referralCode;
    }

    return this.generateReferralCode(userId);
  }

  /**
   * Find referrer by referral code (case-insensitive for forward/backward compatibility).
   */
  async findReferrerByCode(code: string): Promise<LoyaltyAccountDocument | null> {
    const safeCode = code.replace(/[^a-zA-Z0-9-]/g, '');
    const result = await this.loyaltyModel.findOne({
      referralCode: { $regex: new RegExp(`^${safeCode}$`, 'i') },
    });
    return result;
  }

  /**
   * Anti-fraud: Check if a referred identity (email/phone) was already used in a referral.
   * Records the identity if new; returns false if duplicate.
   */
  async checkAndRecordReferredIdentity(
    email: string,
    phone: string | undefined,
    referredUserId: string,
    referrerUserId: string,
    referredAs: 'consumer' | 'merchant',
  ): Promise<boolean> {
    const normalizedEmail = email.toLowerCase().trim();

    const existing = await this.referredIdentityModel.findOne({
      $or: [{ email: normalizedEmail }, ...(phone ? [{ phone }] : [])],
    });

    if (existing) {
      if (existing.referrerUserId.toString() === referrerUserId) {
        this.logger.log(
          `Anti-fraud: Allowing retry for email=${normalizedEmail} — same referrer ${referrerUserId}`,
        );
        return true;
      }
      this.logger.warn(
        `Anti-fraud: Blocked duplicate referral for email=${normalizedEmail} phone=${phone ?? 'none'} ` +
          `(previously referred by different user=${existing.referrerUserId})`,
      );
      return false;
    }

    try {
      await this.referredIdentityModel.create({
        email: normalizedEmail,
        ...(phone ? { phone } : {}),
        referredUserId: new Types.ObjectId(referredUserId),
        referrerUserId: new Types.ObjectId(referrerUserId),
        referredAs,
      });
      return true;
    } catch (error) {
      const errorCode =
        typeof error === 'object' && error !== null && 'code' in error
          ? (error as { code?: number }).code
          : undefined;
      if (errorCode === 11000) {
        this.logger.warn(`Anti-fraud: Race condition caught for email=${normalizedEmail}`);
        return false;
      }
      throw error;
    }
  }

  // =============================================================================
  // FRIEND REFERRAL SYSTEM
  // =============================================================================

  /**
   * Register a new friend referral when friend signs up with referral code
   */
  async registerFriendReferral(referrerUserId: string, friendUserId: string): Promise<void> {
    const referrerObjectId = new Types.ObjectId(referrerUserId);
    const friendObjectId = new Types.ObjectId(friendUserId);

    const now = new Date();

    // Atomic idempotency, matching the pattern in LoyaltyService.addPoints: the
    // filter rejects the push when this friend is already present, so two
    // concurrent registrations race on a single findOneAndUpdate and only one
    // can win. Reading the array and then pushing let both callers through,
    // which duplicated the referral and double-incremented referralCount.
    const updated = await this.loyaltyModel.findOneAndUpdate(
      {
        userId: referrerObjectId,
        'friendReferrals.friendUserId': { $ne: friendObjectId },
      },
      {
        $push: {
          friendReferrals: {
            friendUserId: friendObjectId,
            referredAt: now,
            // The friend's month: their first orders must be placed before this.
            expiresAt: referralWindowEnd(now),
            friendBagCount: 0,
            status: FriendReferralStatus.PENDING,
            // Paid on the friend's first completed orders (ReferralSettlementService).
            qualifiesOn: ReferralQualifier.FIRST_ORDERS,
            pointsAwarded: 0,
          },
        },
        $inc: { referralCount: 1 },
      },
      { new: true },
    );

    if (!updated) {
      // No match means either the account does not exist or the friend was
      // already referred. Distinguish them so a missing account still raises.
      const accountExists = await this.loyaltyModel.exists({ userId: referrerObjectId });
      if (!accountExists) {
        throw new NotFoundException(appError('REFERRER_NOT_FOUND'));
      }
      this.logger.warn(`Friend ${friendUserId} already referred by ${referrerUserId}`);
      return;
    }

    this.logger.log(`Registered friend referral: ${friendUserId} referred by ${referrerUserId}`);
  }

  // =============================================================================
  // BUSINESS REFERRAL SYSTEM
  // =============================================================================

  /**
   * Register a new business referral when business signs up with referral code
   */
  async registerBusinessReferral(
    referrerUserId: string,
    businessUserId: string,
    establishmentId?: string,
  ): Promise<void> {
    const referrerAccount = await this.loyaltyModel.findOne({
      userId: new Types.ObjectId(referrerUserId),
    });

    if (!referrerAccount) {
      throw new NotFoundException(appError('REFERRER_NOT_FOUND'));
    }

    // Check if this business is already referred
    const existingReferral = referrerAccount.businessReferrals?.find(
      r => r.businessUserId.toString() === businessUserId,
    );

    if (existingReferral) {
      this.logger.warn(`Business ${businessUserId} already referred by ${referrerUserId}`);
      return;
    }

    const now = new Date();

    await this.loyaltyModel.findByIdAndUpdate(referrerAccount._id, {
      $push: {
        businessReferrals: {
          businessUserId: new Types.ObjectId(businessUserId),
          establishmentId: establishmentId ? new Types.ObjectId(establishmentId) : undefined,
          referredAt: now,
          businessOrderCount: 0,
          status: BusinessReferralStatus.PENDING,
          // The month starts when a shop of theirs is approved, and pays on its
          // first completed sales (ReferralSettlementService).
          qualifiesOn: ReferralQualifier.FIRST_SALES,
          pointsAwarded: 0,
        },
      },
      $inc: { referralCount: 1 },
    });

    this.logger.log(
      `Registered business referral: ${businessUserId} referred by ${referrerUserId}`,
    );
  }

  // =============================================================================
  // DAILY LOGIN STREAK
  // =============================================================================

  /**
   * Record daily login and award streak points.
   *
   * COOLDOWN-BASED IDEMPOTENCY: Uses a strict 24-hour cooldown from the
   * last login timestamp instead of UTC midnight boundaries. This prevents
   * users from earning two streak rewards within a single 24-hour window
   * (e.g. logging in at 23:59 UTC and 00:01 UTC the next day).
   *
   * Streak logic:
   *  - < 24h since last login  → duplicate, no points
   *  - 24h..48h since last     → consecutive day, streak continues
   *  - > 48h since last        → missed a day, streak resets to 1
   *
   * Flow:
   *  1. Read current account state
   *  2. Compute 24h cooldown and streak values in memory
   *  3. In one transaction: update loginStreak with a filter that rejects
   *     writes when lastLoginDate is within the past 24 hours, and credit the
   *     points, so the day and its points commit together or not at all
   *  4. After the commit, badges and the leaderboard (`afterPointsCredited`)
   *
   * The day count restarts at each season start (owner decision 6, 2026-10-26).
   *
   * The cap is per season (`LOGIN_STREAK_MAX_POINTS_PER_SEASON`), counted
   * from the season's `cycleStartDate`; see `loginPointsThisSeason`.
   */
  async recordDailyLogin(userId: string): Promise<{ streakDays: number; pointsAwarded: number }> {
    const userIdObj = new Types.ObjectId(userId);
    const account = await this.loyaltyModel.findOne({ userId: userIdObj });
    if (!account) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }

    // A null parent makes the dotted login update below fail ("Cannot create
    // field ... in element {loginStreak: null}"). Repair it first, under a
    // filter on the null so a concurrent repair is a no-op, as the purchase
    // streak does. The season stays unset, so the points are recounted from
    // the ledger; the streak itself starts again.
    if (account.loginStreak === null) {
      await this.loyaltyModel.updateOne(
        { _id: account._id, loginStreak: { $type: 'null' } },
        {
          $set: {
            loginStreak: {
              currentStreak: 0,
              longestStreak: 0,
              lastLoginDate: null,
              pointsEarnedThisSeason: 0,
              seasonStartDate: null,
              seasonCountedAt: null,
            },
          },
        },
      );
    }

    const now = new Date();
    const TWENTY_FOUR_HOURS_MS = 24 * 60 * 60 * 1000;
    const FORTY_EIGHT_HOURS_MS = 48 * 60 * 60 * 1000;
    const twentyFourHoursAgo = new Date(now.getTime() - TWENTY_FOUR_HOURS_MS);

    // Extract current streak as a plain object (avoid Mongoose subdocument serialization issues)
    const loginStreak = account.loginStreak;
    const streak =
      loginStreak !== null && loginStreak !== undefined
        ? {
            currentStreak: loginStreak.currentStreak || 0,
            lastLoginDate: loginStreak.lastLoginDate ? new Date(loginStreak.lastLoginDate) : null,
            longestStreak: loginStreak.longestStreak || 0,
          }
        : {
            currentStreak: 0,
            lastLoginDate: null as Date | null,
            longestStreak: 0,
          };

    // --- Quick guard: if last login was within 24 hours, reject immediately ---
    if (streak.lastLoginDate && streak.lastLoginDate >= twentyFourHoursAgo) {
      return { streakDays: streak.currentStreak, pointsAwarded: 0 };
    }

    // --- Season: the counter restarts when a new season has started ---
    // After the 24h guard, so a repeat login costs no season lookup.
    const seasonStart = await this.currentSeasonStart(now);
    const pointsThisSeason = loginPointsThisSeason(
      loginStreak,
      account.pointsHistory ?? [],
      seasonStart,
    );

    // --- Compute new streak ---
    // The day count restarts at each season start, like every other season
    // counter (owner decision 6, 2026-10-26): a login in a season other than
    // the one stored is day 1. An account whose season was never stored
    // (before the season counters) keeps its streak, as the purchase window does.
    const newSeason = isNewSeason(loginStreak?.seasonStartDate, seasonStart);
    let newStreak: number;
    if (streak.lastLoginDate && !newSeason) {
      const timeSinceLastLogin = now.getTime() - streak.lastLoginDate.getTime();
      if (timeSinceLastLogin < FORTY_EIGHT_HOURS_MS) {
        // 24h ≤ gap < 48h → consecutive day, streak continues
        newStreak = streak.currentStreak + 1;
      } else {
        // gap ≥ 48h → missed a day, streak resets
        newStreak = 1;
      }
    } else {
      // First login ever, or the first of a new season
      newStreak = 1;
    }

    const newLongest = Math.max(newStreak, streak.longestStreak);

    // --- Compute points to award ---
    let pointsAwarded = 0;
    // `+ per day <= max`, not `< max`: a recount from older ledger rows can be
    // odd (tier-multiplied awards before bypassMultiplier), and the cap holds.
    if (
      newStreak <= GAMIFICATION_CONSTANTS.LOGIN_STREAK_DAYS_REQUIRED &&
      pointsThisSeason + GAMIFICATION_CONSTANTS.LOGIN_STREAK_POINTS_PER_DAY <=
        GAMIFICATION_CONSTANTS.LOGIN_STREAK_MAX_POINTS_PER_SEASON
    ) {
      pointsAwarded = GAMIFICATION_CONSTANTS.LOGIN_STREAK_POINTS_PER_DAY;
    }

    // --- The day and its points, in one transaction ---
    // The streak write and the credit commit together or not at all: a credit
    // that fails leaves the day unclaimed (the next login, even at once, pays
    // it) and the season counter without points that were never paid. There
    // is nothing to compensate, so nothing that can fail a second time.
    // The filter only matches if lastLoginDate is absent/null OR older than
    // 24 hours, so two concurrent logins cannot both take the day: the loser
    // conflicts, is retried by `withTransaction`, and then matches nothing.
    // Written inside the transaction callback, which `withTransaction` may run
    // more than once; each run starts from nothing.
    const login: {
      updated: LoyaltyAccountDocument | null;
      credited: LoyaltyAccountDocument | null;
    } = { updated: null, credited: null };
    const session = await this.loyaltyModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        login.credited = null;
        login.updated = await this.loyaltyModel.findOneAndUpdate(
          {
            userId: userIdObj,
            $or: [
              { 'loginStreak.lastLoginDate': { $exists: false } },
              { 'loginStreak.lastLoginDate': null },
              { 'loginStreak.lastLoginDate': { $lt: twentyFourHoursAgo } },
            ],
          },
          {
            $set: {
              'loginStreak.currentStreak': newStreak,
              'loginStreak.lastLoginDate': now,
              'loginStreak.pointsEarnedThisSeason': pointsThisSeason + pointsAwarded,
              'loginStreak.seasonStartDate': seasonStart,
              'loginStreak.seasonCountedAt': now,
              'loginStreak.longestStreak': newLongest,
              lastActivity: now,
            },
          },
          { new: true, session },
        );
        if (!login.updated || pointsAwarded === 0) {
          return;
        }
        login.credited = await this.loyaltyService.creditPointsInTransaction(
          userId,
          {
            amount: pointsAwarded,
            reason: `Daily login streak - Day ${newStreak}`,
            bypassMultiplier: true,
          },
          { code: PointReasonCode.DAILY_LOGIN_STREAK, params: { day: newStreak } },
          session,
        );
        if (!login.credited) {
          // The account was just written in this transaction; unreachable
          // unless it was removed meanwhile. Abort rather than keep the day.
          throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
        }
      });
    } catch (error) {
      this.logger.error(
        `Login streak ${pointsAwarded} points for user ${userId} (day ${newStreak}) were not paid; ` +
          `the day was not taken, so the next login pays it`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    } finally {
      await session.endSession();
    }

    if (!login.updated) {
      // Atomic filter rejected → already logged in within 24h (concurrent request won)
      this.logger.debug(
        `Login streak already recorded within 24h for user ${userId} (concurrent guard)`,
      );
      return { streakDays: streak.currentStreak, pointsAwarded: 0 };
    }

    if (login.credited) {
      // Badges and the leaderboard, after the commit; never throws.
      await this.loyaltyService.afterPointsCredited(userId, login.credited);
      this.logger.log(
        `Awarded ${pointsAwarded} login streak points to ${userId} (Day ${newStreak})`,
      );
    }

    return { streakDays: newStreak, pointsAwarded };
  }

  // =============================================================================
  // PURCHASE STREAK
  // =============================================================================

  /**
   * Count a pickup's bags toward the purchase streak, and pay the bonus when
   * the 15-day window reaches 15 bags, up to `PURCHASE_STREAK_MAX_PER_SEASON`
   * bonuses a season. Called from the order-completed listener.
   *
   * `completedAt` is when the order completed. A pickup is judged in the
   * season it completed in, however late its step runs (a retried order can
   * run after the next season started): its bags count in that season, never
   * in a later one. Once the account counts a later season, whose first
   * pickup restarted the window, the order's season has no window left and
   * its bags count nowhere.
   *
   * Written in atomic steps, never as a read-modify-write of the whole
   * sub-document, because two pickups can complete at the same moment and a
   * bonus is money:
   *  0. a new season (or the first count since seasons existed) is applied
   *     under a filter on the stored `seasonStartDate`, so only one request
   *     applies it;
   *  1. an expired window restarts, under a filter on `periodStartDate`;
   *  2. the bags are `$inc`-ed;
   *  3. the bonus is claimed by a conditional update that matches only a full
   *     window, a season under the cap, and this season. It takes 15 bags out
   *     of the window (`$inc -15`), so bags past 15, this pickup's or a
   *     concurrent one's, carry into the new window that starts at the bonus.
   *     Only one concurrent claimer can match a given 15 bags.
   * The claim and its points commit in one transaction, so a failed payment
   * claims nothing: it is logged and rethrown, the order's claim stays open
   * (`streakClaimOpen`), and the order's retry, or a later pickup, pays it.
   * `periodStartDate` is only ever moved later (`$max`): a request's `now` is
   * taken on entry, and another request may have opened a later window since.
   *
   * `orderId` makes the count exactly-once per order: step 2 matches only
   * while the order's points row still says `streakBagsCounted: false` and
   * flips it in the same update. A redelivered `order.completed` therefore
   * counts nothing, and one whose first delivery stopped after the points but
   * before this count still counts, once.
   */
  async updatePurchaseStreak(
    userId: string,
    bagsCount: number,
    completedAt: Date = new Date(),
    orderId?: string,
  ): Promise<{ completed: boolean; pointsAwarded: number }> {
    const notCompleted = { completed: false, pointsAwarded: 0 };
    const now = new Date();
    const account = await this.loyaltyModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .select({ purchaseStreak: 1 })
      .lean<{ _id: Types.ObjectId; purchaseStreak?: PurchaseStreak | null }>();
    if (!account) {
      return notCompleted;
    }

    // A null parent makes every dotted-path update below fail ("Cannot create
    // field ... in element {purchaseStreak: null}"). Repair it first, under a
    // filter on the null so a concurrent repair is a no-op. The season fields
    // stay unset, so the bonuses are recounted from the ledger below; the
    // lifetime total starts again at 0, as the previous version's
    // whole-sub-document write did.
    if (account.purchaseStreak === null) {
      await this.loyaltyModel.updateOne(
        { _id: account._id, purchaseStreak: { $type: 'null' } },
        {
          $set: {
            purchaseStreak: {
              bagsThisPeriod: 0,
              completionsThisSeason: 0,
              totalStreaksCompleted: 0,
              seasonStartDate: null,
            },
          },
        },
      );
    }

    // An unreadable completion time (an event that crossed a queue) counts as now.
    const pickedUpAt = readableTime(completedAt);
    // The order's season, not the one running when this step runs: a retried
    // order (`retryDueOrderCompletions`) can run after the next season started.
    const seasonStart = await this.currentSeasonStart(pickedUpAt);
    const stored = account.purchaseStreak ?? null;
    const storedSeason = stored?.seasonStartDate;
    if (storedSeason instanceof Date && storedSeason.getTime() > seasonStart.getTime()) {
      // The account already counts a later season, whose first pickup
      // restarted the window: the order's season has no window left to count into.
      this.logger.warn(
        `Purchase streak: ${bagsCount} bag(s) for user ${userId} completed at ` +
          `${pickedUpAt.toISOString()}, in the season that started at ` +
          `${seasonStart.toISOString()}; the account already counts the season that ` +
          `started at ${storedSeason.toISOString()}, so they are not counted`,
      );
      return notCompleted;
    }

    // The ledger is read only when the stored count is not this season's:
    // once per account and season, not on every pickup.
    const ledger = isSameSeason(stored?.seasonStartDate, seasonStart)
      ? []
      : await this.ledgerOf(account._id);
    const state = purchaseStreakThisSeason(stored, ledger, seasonStart, now);

    // 0. Season change. Matches only the season this request read, so a
    //    concurrent request that already applied it makes this a no-op.
    if (state.changed) {
      await this.loyaltyModel.updateOne(
        { _id: account._id, 'purchaseStreak.seasonStartDate': stored?.seasonStartDate ?? null },
        {
          $set: {
            'purchaseStreak.seasonStartDate': state.seasonStartDate,
            'purchaseStreak.completionsThisSeason': state.completionsThisSeason,
            'purchaseStreak.bagsThisPeriod': state.bagsThisPeriod,
            'purchaseStreak.periodStartDate': state.periodStartDate,
          },
        },
      );
    }

    // 1. Expired window. The filter only matches a start older than the
    //    cutoff, so writing `now` already moves it later; `$max` keeps that
    //    true by construction. Concurrent writes only move it later, so a
    //    window this request saw open cannot have expired since.
    const windowCutoff = new Date(
      now.getTime() - GAMIFICATION_CONSTANTS.PURCHASE_STREAK_DAYS * DAY_MS,
    );
    if (state.periodStartDate === null || state.periodStartDate < windowCutoff) {
      await this.loyaltyModel.updateOne(
        {
          _id: account._id,
          $or: [
            { 'purchaseStreak.periodStartDate': null },
            { 'purchaseStreak.periodStartDate': { $lt: windowCutoff } },
          ],
        },
        {
          $set: { 'purchaseStreak.bagsThisPeriod': 0 },
          $max: { 'purchaseStreak.periodStartDate': now },
        },
      );
    }

    // 2. Count the bags, at most once per order (see `orderId` above), and
    //    only into the order's season: another pickup may have moved the
    //    account to a later season since it was read.
    const counted = await this.loyaltyModel
      .findOneAndUpdate(
        orderId === undefined
          ? { _id: account._id, 'purchaseStreak.seasonStartDate': seasonStart }
          : {
              _id: account._id,
              'purchaseStreak.seasonStartDate': seasonStart,
              pointsHistory: {
                $elemMatch: { orderId: new Types.ObjectId(orderId), streakBagsCounted: false },
              },
            },
        orderId === undefined
          ? { $inc: { 'purchaseStreak.bagsThisPeriod': bagsCount } }
          : {
              $inc: { 'purchaseStreak.bagsThisPeriod': bagsCount },
              $set: {
                'pointsHistory.$.streakBagsCounted': true,
                'pointsHistory.$.streakClaimOpen': true,
              },
            },
        { new: true, projection: { purchaseStreak: 1 } },
      )
      .lean<{ purchaseStreak?: PurchaseStreak | null }>();
    // Already counted: an order whose claim is still open (its bonus failed to
    // pay) goes on to the claim; any other has nothing left to do.
    const current =
      counted ??
      (orderId === undefined
        ? null
        : await this.loyaltyModel
            .findOne({
              _id: account._id,
              pointsHistory: {
                $elemMatch: { orderId: new Types.ObjectId(orderId), streakClaimOpen: true },
              },
            })
            .select({ purchaseStreak: 1 })
            .lean<{ purchaseStreak?: PurchaseStreak | null }>());
    if (!current) {
      this.logger.log(
        `Purchase streak: the bags of order ${orderId ?? 'none'} for user ${userId} were already counted`,
      );
      return notCompleted;
    }
    const bags = current.purchaseStreak?.bagsThisPeriod ?? 0;
    const completions = current.purchaseStreak?.completionsThisSeason ?? 0;
    if (
      bags < GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED ||
      completions >= GAMIFICATION_CONSTANTS.PURCHASE_STREAK_MAX_PER_SEASON
    ) {
      return notCompleted;
    }

    // 3. Claim the bonus and pay it, in one transaction: a claim never commits
    //    without its points, so a failed payment leaves nothing to undo. The
    //    filter is the whole guarantee: it re-checks the full window, the cap
    //    and the season against the account as it is now. With `orderId` it
    //    also requires, and removes, the order's open claim, so one order
    //    claims at most once, however often its work is run.
    const pointsAwarded = GAMIFICATION_CONSTANTS.PURCHASE_STREAK_POINTS;
    const claim: { credited: LoyaltyAccountDocument | null } = { credited: null };
    const session = await this.loyaltyModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        claim.credited = null;
        const claimed = await this.loyaltyModel
          .findOneAndUpdate(
            {
              _id: account._id,
              'purchaseStreak.seasonStartDate': seasonStart,
              'purchaseStreak.bagsThisPeriod': {
                $gte: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED,
              },
              'purchaseStreak.completionsThisSeason': {
                $lt: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_MAX_PER_SEASON,
              },
              ...(orderId === undefined
                ? {}
                : {
                    pointsHistory: {
                      $elemMatch: { orderId: new Types.ObjectId(orderId), streakClaimOpen: true },
                    },
                  }),
            },
            {
              $inc: {
                'purchaseStreak.bagsThisPeriod':
                  -GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED,
                'purchaseStreak.completionsThisSeason': 1,
                'purchaseStreak.totalStreaksCompleted': 1,
              },
              $max: { 'purchaseStreak.periodStartDate': now },
              ...(orderId === undefined
                ? {}
                : { $unset: { 'pointsHistory.$.streakClaimOpen': '' } }),
            },
            { new: false, projection: { _id: 1 }, session },
          )
          .lean<{ _id: Types.ObjectId }>();
        if (!claimed) {
          return;
        }
        claim.credited = await this.loyaltyService.creditPointsInTransaction(
          userId,
          {
            amount: pointsAwarded,
            reason: `Purchase streak completed: ${bags} bags in 15 days`,
            bypassMultiplier: true,
          },
          {
            code: PointReasonCode.PURCHASE_STREAK,
            params: { bags, days: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_DAYS },
          },
          session,
        );
        if (!claim.credited) {
          // The account was just written in this transaction; unreachable
          // unless it was removed meanwhile. Abort rather than keep the claim.
          throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
        }
      });
    } catch (error) {
      this.logger.error(
        `Purchase streak bonus of ${pointsAwarded} points for user ${userId} was not paid; ` +
          `nothing was claimed, so the retry of order ${orderId ?? 'none'} or a later pickup pays it`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    } finally {
      await session.endSession();
    }

    if (!claim.credited) {
      return notCompleted;
    }

    // Badges and the leaderboard, after the commit; never throws.
    await this.loyaltyService.afterPointsCredited(userId, claim.credited);
    this.logger.log(`Purchase streak completed! Awarded ${pointsAwarded} points to ${userId}`);
    return { completed: true, pointsAwarded };
  }

  // =============================================================================
  // SEASON (streak caps)
  // =============================================================================

  /**
   * Start of the season in force at `now`: the latest `cycleStartDate` that is
   * not in the future, of a cycle that was ever activated. Between two seasons
   * the last one keeps counting, so the caps reset when the next season starts.
   * `NO_SEASON_START` when no season has started: no reset at all.
   *
   * DRAFT is the only status excluded, because it is the only one that means
   * the season never started (`VotingService`): `createCycle` stores DRAFT,
   * the start is editable only while DRAFT (`seasonFieldsLockedIn`, shared
   * season-field locks) and only a DRAFT can be deleted. `activateCycle` is
   * the one way out of DRAFT (to ACTIVE); every other status is reached from
   * ACTIVE (BALLOT_OPEN, TALLYING, COMPLETED, EXPIRED) or from those
   * (ARCHIVED), and the start is locked from ACTIVE on.
   *
   * No index covers `cycleStartDate`; the collection holds about two cycles a
   * year, so the scan and in-memory sort cost nothing measurable.
   */
  private async currentSeasonStart(now: Date): Promise<Date> {
    const season = await this.seasonModel
      .findOne({ cycleStartDate: { $lte: now }, status: { $ne: CycleStatus.DRAFT } })
      .sort({ cycleStartDate: -1 })
      .select({ cycleStartDate: 1 })
      .lean<{ cycleStartDate: Date }>();
    return season?.cycleStartDate ?? NO_SEASON_START;
  }

  /** The account's points ledger, for recounting a season's streak awards. */
  private async ledgerOf(accountId: Types.ObjectId): Promise<StreakLedgerRow[]> {
    const doc = await this.loyaltyModel
      .findById(accountId)
      .select({ pointsHistory: 1 })
      .lean<{ pointsHistory?: StreakLedgerRow[] }>();
    return doc?.pointsHistory ?? [];
  }

  // =============================================================================
  // REVIEW POINTS
  // =============================================================================

  /**
   * Review points for `orderId`, written inside the review's own transaction
   * (`session`), so the review and its points commit together or not at all
   * (owner, 2026-10-25: paid the moment the review is written). They used to
   * be paid after the review committed, with no retry: a failed award left
   * the review standing and unpaid for good.
   *
   * Three writes, all in `session`:
   *
   * 1. The account, opened if the reviewer has none yet (an upsert that writes
   *    nothing when it exists). A reviewer always has a fulfilled order, so
   *    one nearly always exists; when it does not, the review still pays.
   * 2. The points and their `REVIEW_SUBMITTED` row
   *    (`LoyaltyService.creditPointsInTransaction`). Its filter refuses a
   *    second review row for the same order, and `pointsHistory` is never
   *    capped, so this is what makes the award once per order: a review
   *    written again after a deletion is not paid again.
   * 3. The `reviewTracking` ledger and counters, with the `$ne` guard and
   *    `$slice` cap in the filter (the ledger is capped, so it is not the
   *    once-per-order guard; step 2 is).
   *
   * Nothing outside MongoDB happens here. Once the transaction has committed,
   * the caller hands the returned `account` to `afterReviewPointsCommitted`.
   */
  async awardReviewPoints(
    userId: string,
    orderId: string,
    session: ClientSession,
  ): Promise<{
    awarded: boolean;
    pointsAwarded: number;
    account?: LoyaltyAccountDocument;
  }> {
    // No word count: a review is stars plus highlights, no text (owner,
    // 2026-10-24). Every reviewed order is paid, once.
    const userObjectId = new Types.ObjectId(userId);
    const orderObjectId = new Types.ObjectId(orderId);
    const pointsAwarded = GAMIFICATION_CONSTANTS.REVIEW_POINTS;

    await this.loyaltyModel.updateOne(
      { userId: userObjectId },
      { $setOnInsert: newLoyaltyAccountFields() },
      { upsert: true, session },
    );

    const account = await this.loyaltyService.creditPointsInTransaction(
      userId,
      {
        amount: pointsAwarded,
        reason: 'Review submitted for order',
        orderId,
        bypassMultiplier: true,
      },
      { code: PointReasonCode.REVIEW_SUBMITTED },
      session,
    );
    if (account === null) {
      return { awarded: false, pointsAwarded: 0 };
    }

    await this.loyaltyModel.updateOne(
      {
        userId: userObjectId,
        'reviewTracking.reviewedOrderIds': { $ne: orderObjectId },
      },
      {
        $push: {
          'reviewTracking.reviewedOrderIds': {
            $each: [orderObjectId],
            $slice: -LOYALTY_REVIEWED_ORDER_IDS_MAX,
          },
        },
        $inc: {
          'reviewTracking.totalReviewsCount': 1,
          'reviewTracking.totalReviewPoints': pointsAwarded,
        },
      },
      { session },
    );

    return { awarded: true, pointsAwarded, account };
  }

  /**
   * After the review's transaction has committed: badges, the leaderboard
   * cache and rank notifications for the points `awardReviewPoints` wrote.
   */
  async afterReviewPointsCommitted(
    userId: string,
    orderId: string,
    account: LoyaltyAccountDocument,
  ): Promise<void> {
    await this.loyaltyService.afterPointsCredited(userId, account);
    this.logger.log(
      `Awarded ${GAMIFICATION_CONSTANTS.REVIEW_POINTS} review points to ${userId} for order ${orderId}`,
    );
  }

  /**
   * Points for an approved social post about `orderId`, written inside the
   * approval's transaction (`session`), so the decision and its points commit
   * together or not at all. The account is opened if the customer has none,
   * as for a review.
   *
   * One social award per order, whatever its kind: the credit's filter refuses
   * a second `SOCIAL_VIDEO` / `SOCIAL_PHOTO` row for the order (`sameKindAs`),
   * and null says the order was paid already. Nothing outside MongoDB happens
   * here; after the commit the caller hands the account to
   * `LoyaltyService.afterPointsCredited`.
   */
  async awardSocialPostPoints(
    userId: string,
    orderId: string,
    kind: SocialPostKind,
    session: ClientSession,
  ): Promise<{ points: number; account: LoyaltyAccountDocument } | null> {
    const points = SOCIAL_POST_POINTS[kind];
    await this.loyaltyModel.updateOne(
      { userId: new Types.ObjectId(userId) },
      { $setOnInsert: newLoyaltyAccountFields() },
      { upsert: true, session },
    );
    const account = await this.loyaltyService.creditPointsInTransaction(
      userId,
      { amount: points, reason: SOCIAL_POST_REASON_TEXT[kind], orderId, bypassMultiplier: true },
      { code: SOCIAL_POST_REASON_CODES[kind] },
      session,
    );
    return account === null ? null : { points, account };
  }

  // =============================================================================
  // GAMIFICATION STATS
  // =============================================================================

  /**
   * Get user's gamification progress
   */
  /**
   * Typed as the shared `GamificationStats` the apps read, so a field renamed
   * here fails the type-check instead of a screen. Dates go out as ISO strings,
   * as JSON would send them anyway.
   */
  async getGamificationStats(userId: string): Promise<GamificationStats> {
    const account = await this.loyaltyModel.findOne({ userId: new Types.ObjectId(userId) });
    if (!account) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }

    // Pending means it can still pay: one made under the old rule (no
    // qualifiesOn) is moved to the new rule or expired by the daily settlement.
    const now = new Date();
    const openFriends = (account.friendReferrals ?? []).filter(
      r => r.status === FriendReferralStatus.PENDING && r.qualifiesOn !== undefined,
    );
    const openBusinesses = (account.businessReferrals ?? []).filter(
      r => r.status === BusinessReferralStatus.PENDING && r.qualifiesOn !== undefined,
    );

    // The streaks as they stand in the current season, read-only: an account
    // not yet touched in this season shows the season's real count (from the
    // ledger), not last season's.
    const seasonStart = await this.currentSeasonStart(now);
    const ledger: readonly StreakLedgerRow[] = account.pointsHistory ?? [];
    const loginPoints = loginPointsThisSeason(account.loginStreak, ledger, seasonStart);
    const purchase = purchaseStreakThisSeason(account.purchaseStreak, ledger, seasonStart, now);
    const purchaseCapReached =
      purchase.completionsThisSeason >= GAMIFICATION_CONSTANTS.PURCHASE_STREAK_MAX_PER_SEASON;

    return {
      ...(account.referralCode ? { referralCode: account.referralCode } : {}),
      friendReferrals: {
        pending: openFriends.length,
        completed: account.friendReferralsCompleted || 0,
        pointsReward: REFERRAL_POINTS.friendReferrer,
        pendingDetails: openFriends.map(r => ({ referredAt: r.referredAt.toISOString() })),
      },
      businessReferrals: {
        pending: openBusinesses.length,
        completed: account.businessReferralsCompleted || 0,
        pointsReward: REFERRAL_POINTS.shopReferrer,
        pendingDetails: openBusinesses.map(r => ({ referredAt: r.referredAt.toISOString() })),
      },
      loginStreak: {
        // Day 0 in a season the account has not logged in yet: the count
        // restarts at each season start (owner decision 6, 2026-10-26).
        currentStreak: isNewSeason(account.loginStreak?.seasonStartDate, seasonStart)
          ? 0
          : account.loginStreak?.currentStreak || 0,
        pointsEarnedThisSeason: loginPoints,
        maxPointsPerSeason: GAMIFICATION_CONSTANTS.LOGIN_STREAK_MAX_POINTS_PER_SEASON,
        // Deprecated (expand/contract): app versions already installed read
        // these names. They carry the season values.
        pointsEarnedThisMonth: loginPoints,
        maxPointsPerMonth: GAMIFICATION_CONSTANTS.LOGIN_STREAK_MAX_POINTS_PER_SEASON,
        daysRequired: GAMIFICATION_CONSTANTS.LOGIN_STREAK_DAYS_REQUIRED,
        longestStreak: account.loginStreak?.longestStreak || 0,
      },
      purchaseStreak: {
        // Cap at bagsRequired so the UI shows at most 15/15. The stored count
        // can pass 15: once the season's bonuses are used up (nothing claims
        // them), after a bonus that failed to pay, and after one pickup that
        // brought the window to 30 or more (a pickup claims at most once; the
        // next pickup inside the window claims the rest).
        bagsThisPeriod: Math.min(
          purchase.bagsThisPeriod,
          GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED,
        ),
        bagsRequired: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_BAGS_REQUIRED,
        daysRemaining: purchase.periodStartDate
          ? Math.max(
              0,
              GAMIFICATION_CONSTANTS.PURCHASE_STREAK_DAYS -
                Math.floor((now.getTime() - purchase.periodStartDate.getTime()) / DAY_MS),
            )
          : GAMIFICATION_CONSTANTS.PURCHASE_STREAK_DAYS,
        completionsThisSeason: purchase.completionsThisSeason,
        maxCompletionsPerSeason: GAMIFICATION_CONSTANTS.PURCHASE_STREAK_MAX_PER_SEASON,
        // Deprecated (expand/contract): true once the season's bonuses are used up.
        completedThisMonth: purchaseCapReached,
        totalStreaksCompleted: account.purchaseStreak?.totalStreaksCompleted || 0,
      },
      reviews: {
        totalReviews: account.reviewTracking?.totalReviewsCount || 0,
        totalPointsFromReviews: account.reviewTracking?.totalReviewPoints || 0,
        pointsPerReview: GAMIFICATION_CONSTANTS.REVIEW_POINTS,
        // Deprecated (expand/contract): installed apps read it. A review has no
        // text any more, so no word is required.
        minWordsRequired: 0,
      },
    };
  }
}
