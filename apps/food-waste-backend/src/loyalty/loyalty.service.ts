import {
  Injectable,
  NotFoundException,
  BadRequestException,
  Logger,
  Inject,
  forwardRef,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, FilterQuery, Model, Types, UpdateQuery } from 'mongoose';

import { DonationsService } from '../donations/donations.service';
import { DEFAULT_CURRENCY, FULFILLED_ORDER_STATUSES, PointReasonCode } from '@foodwaste/shared';

import { DONATION_CONSTANTS } from '../donations/interfaces/donation.interface';
import { LeaderboardCacheService } from '../leaderboard/leaderboard-cache.service';
import { Order, OrderDocument } from '../orders/schemas/order.schema';

import {
  LEADERBOARD_PARTICIPANT_FILTER,
  LEADERBOARD_SORT,
  outranking,
} from './constants/leaderboard-ranking';
import { type LoyaltyTier, loyaltyTierFor } from './constants/loyalty-tiers';

import {
  CreateLoyaltyAccountDto,
  AddPointsDto,
  LoyaltyStatsDto,
  DonatePointsDto,
  DonatePointsResponseDto,
} from './dto/loyalty-account.dto';
import {
  LoyaltyAccountDocument,
  BadgeType,
  PointReason,
  PointTransaction,
  LoyaltyAccount,
} from './schemas/loyalty-account.schema';
import { LeaderboardNotificationService } from './services/leaderboard-notification.service';

import { appError } from '../common/errors';
import {
  ORDER_COMPLETION_RETRY_DELAYS_MS,
  ORDER_EFFECTS,
  isOrderCompletionCode,
  sameKindAs,
  type LeasedOrderWork,
  type OrderCompletionWork,
  type OrderEffect,
} from './utils/order-points-row.util';
import { PRODUCT_NAME } from '../common/constants/product.constant';
import { customerImpact } from './utils/customer-impact.util';

/** A customer's rescued food on `GET /loyalty/account`: kg of food, kg of CO2e, litres. */
export interface LoyaltyAccountImpact {
  foodKg: number;
  co2Kg: number;
  waterLitres: number;
}

/** The wait before an order's first retry, written with its points. */
const firstRetryDelayMs = (): number => ORDER_COMPLETION_RETRY_DELAYS_MS[0] ?? 0;

interface TotalBagsResult {
  totalBags: number;
}

interface LeaderboardUserInfo {
  firstName?: string;
  lastName?: string;
  profileImage?: string | null;
  avatar?: string | null;
}

interface LeaderboardAggregateDoc {
  userId: Types.ObjectId;
  totalPoints?: number;
  currentTier?: string;
  badges?: Array<{ type: string; name: string }>;
  userInfo?: LeaderboardUserInfo;
  leaderboardConsent?: { given: boolean; showRealName: boolean };
}

// ---------------------------------------------------------------------------
// Leaderboard response shape (returned by getLeaderboard)
// ---------------------------------------------------------------------------
export interface LeaderboardEntry {
  rank: number;
  userId: string;
  firstName: string;
  lastName: string;
  profileImage: string | null;
  currentBadge: string | null;
  currentBadgeType: string | null;
  currentTier: string;
  totalPoints: number;
  isCurrentUser: boolean;
  /**
   * No name to show: hidden by the user's leaderboard consent, or the account
   * has none. The app renders its own word for it in the user's language;
   * `firstName` still carries the English "Anonymous" / "Unknown" for app
   * versions that predate this field.
   */
  isAnonymous: boolean;
  /**
   * Would win the live season's grand prize if it closed now: among the first
   * `recipientCount` players with the season's minimum bags. False here; the
   * controller marks it (`SeasonProgressService.markPrizeNow`). A fact the close makes public
   * anyway; no other player's bag count is ever sent. False with no season
   * in play, or while it is not known yet.
   */
  prizeNow: boolean;
  percentile?: number;
}

/**
 * LoyaltyService
 * Manages user loyalty accounts, points, badges, and tiers
 * Points can be earned through orders and referrals, and donated to community food relief
 */
@Injectable()
export class LoyaltyService {
  private readonly logger = new Logger(LoyaltyService.name);

  /**
   * Points to TND conversion rate
   * 100 points = 1 TND for donation purposes
   */
  private readonly POINTS_TO_TND_RATE = 0.01;

  constructor(
    @InjectModel(LoyaltyAccount.name) private readonly loyaltyModel: Model<LoyaltyAccountDocument>,
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @Inject(forwardRef(() => DonationsService)) private readonly donationsService: DonationsService,
    private readonly leaderboardCache: LeaderboardCacheService,
    private readonly leaderboardNotification: LeaderboardNotificationService,
  ) {}

  /**
   * Create a new loyalty account for a user
   * Awards welcome bonus and handles referral bonuses
   */
  async createLoyaltyAccount(createDto: CreateLoyaltyAccountDto): Promise<LoyaltyAccountDocument> {
    try {
      const existingAccount = await this.loyaltyModel.findOne({ userId: createDto.userId });
      if (existingAccount) {
        throw new BadRequestException(appError('LOYALTY_ACCOUNT_EXISTS'));
      }

      const loyaltyAccount = new this.loyaltyModel({
        ...createDto,
        userId: new Types.ObjectId(createDto.userId),
        referredBy: createDto.referredBy ? new Types.ObjectId(createDto.referredBy) : undefined,
        badges: [this.createWelcomeBadge()],
      });

      const saved = await loyaltyAccount.save();

      // Handle referral bonus if applicable
      if (createDto.referredBy) {
        await this.handleReferralBonus(createDto.referredBy, createDto.userId);
      }

      // Award welcome bonus
      await this.addPoints(
        createDto.userId,
        { amount: 100, reason: 'Welcome bonus' },
        { code: PointReasonCode.WELCOME_BONUS },
      );

      this.logger.log(`Loyalty account created for user: ${createDto.userId}`);
      return saved;
    } catch (error) {
      this.logger.error(
        `Error creating loyalty account: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Retrieve a user's loyalty account
   */
  async getLoyaltyAccount(userId: string): Promise<LoyaltyAccountDocument> {
    const account = await this.loyaltyModel.findOne({ userId: new Types.ObjectId(userId) });
    if (!account) {
      throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
    }
    return account;
  }

  /**
   * Retrieve loyalty account with accurate totalBagsSaved.
   * One-time backfill: if totalBagsSaved is 0 but orders exist,
   * computes from orders, persists to DB, then returns.
   * Subsequent calls read the stored value instantly.
   */
  async getLoyaltyAccountWithBagCount(userId: string): Promise<LoyaltyAccountDocument> {
    const account = await this.getLoyaltyAccount(userId);

    if (!account.totalBagsSaved && account.totalOrdersCount > 0) {
      account.totalBagsSaved = await this.backfillTotalBagsSaved(userId);
    }

    return account;
  }

  /**
   * `GET /loyalty/account`: the account (`getLoyaltyAccountWithBagCount`)
   * with what the customer's own rescued food meant, from the stored impact of
   * their fulfilled orders' lines (`customerImpact`), never bags x an average
   * bag. Serialised as the account document would be, plus `impact`.
   */
  async getLoyaltyAccountWithImpact(
    userId: string,
  ): Promise<Record<string, unknown> & { impact: LoyaltyAccountImpact }> {
    const [account, impact] = await Promise.all([
      this.getLoyaltyAccountWithBagCount(userId),
      customerImpact(this.orderModel, new Types.ObjectId(userId)),
    ]);
    const json = account.toJSON() as unknown as Record<string, unknown>;
    return {
      ...json,
      impact: { foodKg: impact.foodKg, co2Kg: impact.co2Kg, waterLitres: impact.waterLitres },
    };
  }

  /**
   * Build loyalty statistics DTO with accurate bag count.
   * Uses persisted totalBagsSaved (backfilled on first access if needed).
   */
  async getLoyaltyStats(userId: string): Promise<LoyaltyStatsDto> {
    const account = await this.getLoyaltyAccount(userId);

    let totalBagsSaved = account.totalBagsSaved;
    if (!totalBagsSaved && account.totalOrdersCount > 0) {
      totalBagsSaved = await this.backfillTotalBagsSaved(userId);
    }

    return {
      totalPoints: account.totalPoints,
      availablePoints: account.availablePoints,
      lifetimePointsEarned: account.lifetimePointsEarned,
      totalOrdersCount: account.totalOrdersCount,
      totalBagsSaved: totalBagsSaved || account.totalOrdersCount,
      totalAmountSpent: account.totalAmountSpent,
      currentTier: account.currentTier,
      badgeCount: account.badges.length,
      referralCount: account.referralCount,
      joinedAt: account.joinedAt.toISOString(),
      lastActivity: account.lastActivity?.toISOString(),
    };
  }

  /**
   * One-time backfill: Aggregate total bags from orders, persist to loyalty account.
   * After this runs once, totalBagsSaved is stored in DB and never recomputed.
   * New orders increment it via addPoints() (line ~139).
   */
  private async backfillTotalBagsSaved(userId: string): Promise<number> {
    const result = await this.orderModel.aggregate<TotalBagsResult>([
      {
        $match: {
          customerId: new Types.ObjectId(userId),
          status: { $in: FULFILLED_ORDER_STATUSES },
        },
      },
      { $unwind: '$items' },
      { $group: { _id: null, totalBags: { $sum: '$items.quantity' } } },
    ]);

    const totalBags = result[0]?.totalBags ?? 0;

    if (totalBags > 0) {
      await this.loyaltyModel.updateOne(
        { userId: new Types.ObjectId(userId) },
        { $set: { totalBagsSaved: totalBags } },
      );
      this.logger.log(`Backfilled totalBagsSaved=${totalBags} for user ${userId}`);
    }

    return totalBags;
  }

  /**
   * Add points to a user's account
   * Points are multiplied based on current tier
   * Implements idempotency: If orderId provided, checks for duplicate before adding points
   *
   * `reason` is what the points were for. It is required, so a new caller
   * cannot store a transaction the apps can only show in English: the code
   * and params go on the row next to the English `addPointsDto.reason`, which
   * older app versions still read.
   *
   * `completion`, on an order's own points (pickup or delivery): the rest of
   * the order's work, kept on its row in the same update as the points until
   * that work is done (`completionPending`), so a failed step is retried.
   */
  async addPoints(
    userId: string,
    addPointsDto: AddPointsDto,
    reason: PointReason,
    completion?: OrderCompletionWork,
  ): Promise<LoyaltyAccountDocument> {
    try {
      const account = await this.getLoyaltyAccount(userId);
      const credit = this.pointsCredit(userId, account, addPointsDto, reason, completion);

      const orderIdForLog =
        addPointsDto.orderId !== null &&
        addPointsDto.orderId !== undefined &&
        addPointsDto.orderId.length > 0
          ? addPointsDto.orderId
          : 'N/A';

      const updatedAccount = await this.loyaltyModel.findOneAndUpdate(
        credit.filter,
        credit.update,
        { new: true },
      );

      if (!updatedAccount) {
        if (addPointsDto.orderId) {
          this.logger.warn(
            `Points already awarded for order ${addPointsDto.orderId} to user ${userId}. Skipping duplicate.`,
          );
          return account;
        }
        throw new NotFoundException(appError('LOYALTY_ACCOUNT_NOT_FOUND'));
      }

      await this.afterPointsCredited(userId, updatedAccount);

      this.logger.log(
        `Added ${credit.points} points to user: ${userId} for order: ${orderIdForLog}`,
      );
      return updatedAccount;
    } catch (error) {
      this.logger.error(
        `Error adding points: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * The points write of `addPoints`, inside the caller's transaction, so the
   * points and their row commit or roll back with the caller's own writes (a
   * review and its points, for one). Same amount, row and once-per-order guard
   * as `addPoints`.
   *
   * Null, with nothing written, when the user has no account or when this
   * award was already paid for the order. Nothing outside MongoDB happens
   * here: once the transaction has committed, the caller runs
   * `afterPointsCredited` with the account this returns.
   */
  async creditPointsInTransaction(
    userId: string,
    addPointsDto: AddPointsDto,
    reason: PointReason,
    session: ClientSession,
  ): Promise<LoyaltyAccountDocument | null> {
    const account = await this.loyaltyModel
      .findOne({ userId: new Types.ObjectId(userId) })
      .session(session);
    if (!account) {
      return null;
    }
    const credit = this.pointsCredit(userId, account, addPointsDto, reason);
    const updatedAccount = await this.loyaltyModel.findOneAndUpdate(credit.filter, credit.update, {
      new: true,
      session,
    });
    return updatedAccount;
  }

  /**
   * What follows a committed credit: badges, the leaderboard cache and rank
   * notifications. Redis and notifications are outside MongoDB, so this never
   * runs inside a transaction: a rolled-back credit must not move a rank.
   *
   * Never throws. The points are already credited, so a failure here must not
   * reach a caller that would read it as "not paid" (the purchase-streak undo
   * gives the bonus back and the next pickup pays it again). Badges and the
   * leaderboard score are recomputed from the account on the next credit.
   */
  async afterPointsCredited(userId: string, updatedAccount: LoyaltyAccountDocument): Promise<void> {
    try {
      await this.checkAndAwardBadges(updatedAccount);

      if (updatedAccount.leaderboardConsent?.given) {
        const previousRankData = await this.leaderboardCache.getLoyaltyRankData(userId);
        await this.leaderboardCache.setLoyaltyScore(userId, updatedAccount.totalPoints);

        void this.leaderboardNotification
          .checkRankChangeNotifications(
            userId,
            updatedAccount.totalPoints,
            previousRankData?.rank ?? null,
          )
          .catch((error: unknown) => {
            // A rank notice is a courtesy; the points are already credited.
            this.logger.warn(
              `Rank-change notification failed for user ${userId}: ${error instanceof Error ? error.message : String(error)}`,
            );
          });
      }
    } catch (error) {
      this.logger.error(
        `Points credited to user ${userId}, but badges or the leaderboard were not updated: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * The filter and update that credit `addPointsDto` to `account`, shared by
   * `addPoints` and `creditPointsInTransaction` so both write the same row.
   */
  private pointsCredit(
    userId: string,
    account: LoyaltyAccountDocument,
    addPointsDto: AddPointsDto,
    reason: PointReason,
    completion?: OrderCompletionWork,
  ): {
    filter: FilterQuery<LoyaltyAccount>;
    update: UpdateQuery<LoyaltyAccount>;
    points: number;
  } {
    const currentTier = this.getCurrentTier(account.totalPoints);
    // Gamification points (login streak, purchase streak, referrals, reviews) bypass the
    // tier multiplier so the advertised flat amounts are always awarded accurately.
    const multipliedPoints =
      addPointsDto.bypassMultiplier === true
        ? addPointsDto.amount
        : Math.floor(addPointsDto.amount * currentTier.multiplier);

    // The order's own row (pickup or delivery), not any row that carries an
    // order id: a review row carries one too. Only this row counts an order
    // and its bags, and it lists the work the order still owes: the
    // purchase-streak marker (`streakBagsCounted`) and `orderEffectsPending`.
    const isOrderCompletion =
      addPointsDto.orderId !== undefined && isOrderCompletionCode(reason.code);
    const createdAt = new Date();
    const pointTransaction: PointTransaction = {
      amount: multipliedPoints,
      type: 'earned',
      reason: addPointsDto.reason,
      reasonCode: reason.code,
      ...(reason.params ? { reasonParams: reason.params } : {}),
      orderId: addPointsDto.orderId ? new Types.ObjectId(addPointsDto.orderId) : undefined,
      offerId: addPointsDto.offerId ? new Types.ObjectId(addPointsDto.offerId) : undefined,
      createdAt,
      expiresAt: addPointsDto.expiresAt
        ? new Date(addPointsDto.expiresAt)
        : new Date(Date.now() + 365 * 24 * 60 * 60 * 1000), // 1 year default
      ...(addPointsDto.bagCount ? { bagCount: addPointsDto.bagCount } : {}),
      ...(isOrderCompletion
        ? { streakBagsCounted: false, orderEffectsPending: Object.values(ORDER_EFFECTS) }
        : {}),
      ...(isOrderCompletion && completion !== undefined
        ? {
            completionPending: {
              merchantId: completion.merchantId,
              completedAt: completion.completedAt,
              bags: completion.bags,
              attempts: 0,
              nextAttemptAt: new Date(createdAt.getTime() + firstRetryDelayMs()),
            },
          }
        : {}),
    };

    const bagCount = addPointsDto.bagCount ?? 1;

    // Atomic idempotency: when an orderId is provided, the filter rejects the
    // update if pointsHistory already holds a row of the same kind for that
    // order (`sameKindAs`). Keyed on the kind as well as the order: the
    // order's points and its review's points are two awards, and keying on
    // the order alone refused every review of a picked-up order. Two
    // concurrent calls race on this single findOneAndUpdate - only one can
    // match, so an award is never paid twice.
    const filter: FilterQuery<LoyaltyAccount> = { userId: new Types.ObjectId(userId) };
    if (addPointsDto.orderId) {
      filter['pointsHistory'] = {
        $not: {
          $elemMatch: {
            orderId: new Types.ObjectId(addPointsDto.orderId),
            $or: sameKindAs(reason.code),
          },
        },
      };
    }

    const update: UpdateQuery<LoyaltyAccount> = {
      $inc: {
        totalPoints: multipliedPoints,
        availablePoints: multipliedPoints,
        lifetimePointsEarned: multipliedPoints,
        ...(isOrderCompletion ? { totalOrdersCount: 1 } : {}),
        ...(isOrderCompletion ? { totalBagsSaved: bagCount } : {}),
        ...(addPointsDto.orderAmount ? { totalAmountSpent: addPointsDto.orderAmount } : {}),
      },
      $push: { pointsHistory: pointTransaction },
      $set: {
        lastActivity: new Date(),
        currentTier: this.getCurrentTier(account.totalPoints + multipliedPoints).name,
      },
    };

    return { filter, update, points: multipliedPoints };
  }

  /**
   * The order's work is all done: its retry state comes off its points row.
   * A failure here only means the sweep runs the (idempotent) steps once more.
   */
  async finishOrderCompletion(userId: string, orderId: string): Promise<void> {
    await this.loyaltyModel.updateOne(
      {
        userId: new Types.ObjectId(userId),
        pointsHistory: {
          $elemMatch: {
            orderId: new Types.ObjectId(orderId),
            completionPending: { $exists: true },
          },
        },
      },
      { $unset: { 'pointsHistory.$.completionPending': '' } },
    );
  }

  /**
   * Takes up to `limit` orders whose retry is due at `now`, oldest due first.
   * Each is leased by a conditional update on the `nextAttemptAt` it was read
   * with, so two sweeps never run the same order; the lease moves it to its
   * next retry (or parks it, on the last), so an order that fails every time
   * goes to the back and never holds up the ones behind it.
   */
  async leaseDueOrderCompletions(now: Date, limit: number): Promise<LeasedOrderWork[]> {
    const due = await this.loyaltyModel.aggregate<{
      _id: Types.ObjectId;
      userId: Types.ObjectId;
      orderId: Types.ObjectId;
      pending: {
        merchantId: string;
        completedAt: Date;
        bags: number;
        attempts?: number;
        nextAttemptAt: Date;
      };
    }>([
      { $match: { 'pointsHistory.completionPending.nextAttemptAt': { $lte: now } } },
      { $limit: limit },
      {
        $project: {
          userId: 1,
          row: {
            $filter: {
              input: '$pointsHistory',
              as: 'row',
              cond: {
                $and: [
                  { $eq: [{ $type: '$$row.completionPending.nextAttemptAt' }, 'date'] },
                  { $lte: ['$$row.completionPending.nextAttemptAt', now] },
                ],
              },
            },
          },
        },
      },
      { $unwind: '$row' },
      { $sort: { 'row.completionPending.nextAttemptAt': 1 } },
      { $limit: limit },
      { $project: { userId: 1, orderId: '$row.orderId', pending: '$row.completionPending' } },
    ]);

    const leased: LeasedOrderWork[] = [];
    for (const order of due) {
      const attempt = (order.pending.attempts ?? 0) + 1;
      const nextDelay = ORDER_COMPLETION_RETRY_DELAYS_MS[attempt];
      const lastAttempt = nextDelay === undefined;
      const result = await this.loyaltyModel.updateOne(
        {
          _id: order._id,
          pointsHistory: {
            $elemMatch: {
              orderId: order.orderId,
              'completionPending.nextAttemptAt': order.pending.nextAttemptAt,
            },
          },
        },
        lastAttempt
          ? {
              $set: { 'pointsHistory.$.completionPending.parkedAt': now },
              $unset: { 'pointsHistory.$.completionPending.nextAttemptAt': '' },
              $inc: { 'pointsHistory.$.completionPending.attempts': 1 },
            }
          : {
              $set: {
                'pointsHistory.$.completionPending.nextAttemptAt': new Date(
                  now.getTime() + nextDelay,
                ),
              },
              $inc: { 'pointsHistory.$.completionPending.attempts': 1 },
            },
      );
      if (result.modifiedCount !== 1) {
        continue;
      }
      leased.push({
        userId: order.userId.toHexString(),
        orderId: order.orderId.toHexString(),
        merchantId: order.pending.merchantId,
        completedAt: new Date(order.pending.completedAt),
        bags: order.pending.bags,
        attempt,
        lastAttempt,
      });
    }
    return leased;
  }

  /**
   * Takes one order's `effect` off the order's points row, inside `session`.
   * True only for the one caller that took it; the caller's own write joins
   * the same transaction. False once it was taken, and for an order whose row
   * predates the list (its work was done when it was stored).
   */
  async claimOrderEffect(
    userId: string,
    orderId: string,
    effect: OrderEffect,
    session: ClientSession,
  ): Promise<boolean> {
    const result = await this.loyaltyModel.updateOne(
      {
        userId: new Types.ObjectId(userId),
        pointsHistory: {
          $elemMatch: { orderId: new Types.ObjectId(orderId), orderEffectsPending: effect },
        },
      },
      { $pull: { 'pointsHistory.$.orderEffectsPending': effect } },
      { session },
    );
    return result.modifiedCount === 1;
  }

  /**
   * Donate points to the community food relief fund: converts them to TND
   * and adds that to the goal the donor chose (none: the sequence rule), with
   * TFTW booking the pledge it funds and the donor counted a contributor.
   */
  async donatePoints(userId: string, donateDto: DonatePointsDto): Promise<DonatePointsResponseDto> {
    try {
      const account = await this.getLoyaltyAccount(userId);

      if (account.availablePoints < donateDto.amount) {
        throw new BadRequestException(
          appError('LOYALTY_INSUFFICIENT_POINTS', { available: account.availablePoints }),
        );
      }

      // Convert points to TND, to the millime the pool and the ledger keep
      const donationAmount = parseFloat((donateDto.amount * this.POINTS_TO_TND_RATE).toFixed(3));
      const estimatedMeals = Math.floor(donationAmount / DONATION_CONSTANTS.MEAL_COST_ESTIMATE_TND);

      // Create donation transaction in points history. A message is the
      // donor's own text, shown as typed; without one the app translates.
      const message =
        typeof donateDto.message === 'string' && donateDto.message.trim().length > 0
          ? donateDto.message
          : null;
      const pointTransaction: PointTransaction = {
        amount: -donateDto.amount,
        type: 'donated',
        reason: message ?? 'Donated to community food relief',
        reasonCode: message === null ? PointReasonCode.DONATION : PointReasonCode.DONATION_MESSAGE,
        createdAt: new Date(),
      };

      // The points, the pool and TFTW's pledge move in one transaction
      // (DonationsService). The deduction's filter checks availablePoints >=
      // amount at write time, preventing double-spend via concurrent requests.
      const updatedAccount = await this.donationsService.donateFromPoints(
        donationAmount,
        async session => {
          const debited = await this.loyaltyModel.findOneAndUpdate(
            {
              userId: new Types.ObjectId(userId),
              availablePoints: { $gte: donateDto.amount },
            },
            {
              $inc: { availablePoints: -donateDto.amount },
              $push: { pointsHistory: pointTransaction },
              $set: { lastActivity: new Date() },
            },
            { new: true, session },
          );
          return debited;
        },
        {
          userId: new Types.ObjectId(userId),
          // No goal named (an app from before the choice): the sequence rule.
          ...(donateDto.category ? { category: donateDto.category } : {}),
        },
      );

      if (!updatedAccount) {
        throw new BadRequestException(appError('LOYALTY_NOT_ENOUGH_POINTS'));
      }

      this.logger.log(
        `User ${userId} donated ${donateDto.amount} points (${donationAmount} TND) to donation pool`,
      );

      return {
        success: true,
        pointsDonated: donateDto.amount,
        donationAmount: parseFloat(donationAmount.toFixed(2)),
        currency: DEFAULT_CURRENCY,
        estimatedMeals,
        remainingPoints: updatedAccount.availablePoints,
        message: `Thank you! Your ${donateDto.amount} points have been converted to ${donationAmount.toFixed(2)} TND and donated to help feed those in need.`,
      };
    } catch (error) {
      this.logger.error(
        `Error donating points: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Get the user's points donation history
   */
  async getDonationHistory(userId: string): Promise<PointTransaction[]> {
    const account = await this.getLoyaltyAccount(userId);
    return account.pointsHistory.filter(tx => tx.type === 'donated');
  }

  /** The tier `totalPoints` reaches (one table for this service and the migrations). */
  private getCurrentTier(totalPoints: number): LoyaltyTier {
    return loyaltyTierFor(totalPoints);
  }

  /**
   * Create welcome badge for new users
   */
  private createWelcomeBadge() {
    return {
      type: BadgeType.NEWCOMER,
      earnedAt: new Date(),
      name: `Welcome to ${PRODUCT_NAME}`,
      description: 'Joined the fight against food waste',
      iconUrl: '/badges/newcomer.png',
    };
  }

  /**
   * Handle referral bonus when a new user signs up with a referral
   */
  private async handleReferralBonus(referrerId: string, _newUserId: string): Promise<void> {
    await Promise.all([
      this.addPoints(
        referrerId,
        { amount: 200, reason: 'Referral bonus' },
        { code: PointReasonCode.REFERRAL_BONUS },
      ),
      this.loyaltyModel.findOneAndUpdate(
        { userId: new Types.ObjectId(referrerId) },
        { $inc: { referralCount: 1 } },
      ),
    ]);
  }

  /**
   * Check and award badges based on user activity
   */
  private async checkAndAwardBadges(account: LoyaltyAccountDocument): Promise<void> {
    const badges = [];

    if (
      account.totalOrdersCount >= 10 &&
      !account.badges.some(b => b.type === BadgeType.FREQUENT_SAVER)
    ) {
      badges.push({
        type: BadgeType.FREQUENT_SAVER,
        earnedAt: new Date(),
        name: 'Frequent Saver',
        description: 'Completed 10 orders',
        iconUrl: '/badges/frequent-saver.png',
      });
    }

    if (
      account.totalAmountSpent >= 1000 &&
      !account.badges.some(b => b.type === BadgeType.ECO_WARRIOR)
    ) {
      badges.push({
        type: BadgeType.ECO_WARRIOR,
        earnedAt: new Date(),
        name: 'Eco Warrior',
        description: 'Saved 1000 TND worth of food',
        iconUrl: '/badges/eco-warrior.png',
      });
    }

    if (badges.length > 0) {
      await this.loyaltyModel.findByIdAndUpdate(account._id, {
        $push: { badges: { $each: badges } },
      });
    }
  }

  // ===========================================================================
  // LEADERBOARD
  // ===========================================================================

  /**
   * Get top-N loyalty accounts with user info for the leaderboard.
   * Uses a $lookup aggregation against the 'users' collection — no circular
   * dependency since we never inject the UserModel here.
   * Also returns the calling user's entry when they fall outside the top N.
   */
  async getLeaderboard(
    currentUserId: string,
    limit = 50,
    offset = 0,
  ): Promise<{
    entries: LeaderboardEntry[];
    currentUserEntry: LeaderboardEntry | null;
    total: number;
    hasMore: boolean;
    hasSetConsent: boolean;
  }> {
    const MAX_BROWSABLE = 200;
    const currentUserObjectId = new Types.ObjectId(currentUserId);

    const callerAccount = await this.loyaltyModel
      .findOne({ userId: currentUserObjectId }, { 'leaderboardConsent.given': 1, totalPoints: 1 })
      .lean();
    const hasSetConsent = callerAccount?.leaderboardConsent?.given ?? false;

    // ── Try Redis-backed read path first ─────────────────────────────────────
    const cached = await this.leaderboardCache.getTopLoyalty(limit, offset);
    if (cached && cached.length > 0) {
      const cachedTotal = await this.leaderboardCache.getLoyaltyTotal();
      const entries = await this.hydrateLoyaltyEntries(cached, offset, currentUserObjectId);
      const total = cachedTotal ?? cached.length;
      const hasMore = offset + entries.length < Math.min(total, MAX_BROWSABLE);

      let currentUserEntry: LeaderboardEntry | null = null;
      const isCurrentUserInTop = entries.some(e => e.isCurrentUser);
      if (!isCurrentUserInTop && hasSetConsent) {
        currentUserEntry = await this.resolveCurrentUserEntry(
          currentUserId,
          currentUserObjectId,
          total,
        );
      }

      return { entries, currentUserEntry, total, hasMore, hasSetConsent };
    }

    // ── Fallback: MongoDB aggregation ────────────────────────────────────────
    this.logger.warn('Loyalty leaderboard cache miss — falling back to aggregation');
    return this.getLeaderboardFromDb(
      currentUserId,
      currentUserObjectId,
      hasSetConsent,
      limit,
      offset,
    );
  }

  private async hydrateLoyaltyEntries(
    scores: { userId: string; totalPoints: number }[],
    offset: number,
    currentUserObjectId: Types.ObjectId,
  ): Promise<LeaderboardEntry[]> {
    const ids = scores.map(s => new Types.ObjectId(s.userId));

    const [accounts, users] = await Promise.all([
      this.loyaltyModel
        .find(
          { userId: { $in: ids } },
          { userId: 1, currentTier: 1, badges: 1, leaderboardConsent: 1 },
        )
        .lean()
        .exec(),
      this.loyaltyModel.aggregate<LeaderboardAggregateDoc>([
        { $match: { userId: { $in: ids } } },
        {
          $lookup: {
            from: 'users',
            localField: 'userId',
            foreignField: '_id',
            pipeline: [{ $project: { firstName: 1, lastName: 1, profileImage: 1, avatar: 1 } }],
            as: 'userInfo',
          },
        },
        { $unwind: { path: '$userInfo', preserveNullAndEmptyArrays: true } },
      ]),
    ]);

    const accountMap = new Map(accounts.map(a => [a.userId.toString(), a]));
    const userInfoMap = new Map(users.map(u => [u.userId.toString(), u]));

    return scores.map((s, i) => {
      const account = accountMap.get(s.userId);
      const aggDoc = userInfoMap.get(s.userId);

      const doc: LeaderboardAggregateDoc = {
        userId: new Types.ObjectId(s.userId),
        ...(s.totalPoints !== undefined ? { totalPoints: s.totalPoints } : {}),
        ...(account?.currentTier ? { currentTier: account.currentTier } : {}),
        ...(account?.badges
          ? { badges: account.badges.map(b => ({ type: b.type, name: b.name })) }
          : {}),
        ...(aggDoc?.userInfo ? { userInfo: aggDoc.userInfo } : {}),
        ...(account?.leaderboardConsent
          ? {
              leaderboardConsent: account.leaderboardConsent as {
                given: boolean;
                showRealName: boolean;
              },
            }
          : {}),
      };

      return this.mapToLeaderboardEntry(doc, offset + i + 1, currentUserObjectId);
    });
  }

  private async resolveCurrentUserEntry(
    userId: string,
    currentUserObjectId: Types.ObjectId,
    total?: number,
  ): Promise<LeaderboardEntry | null> {
    const cachedRank = await this.leaderboardCache.getLoyaltyRankData(userId);
    if (cachedRank) {
      const entries = await this.hydrateLoyaltyEntries(
        [{ userId, totalPoints: cachedRank.totalPoints }],
        0,
        currentUserObjectId,
      );
      if (entries[0]) {
        entries[0].rank = cachedRank.rank;
        const resolvedTotal = total ?? (await this.leaderboardCache.getLoyaltyTotal()) ?? 1;
        entries[0].percentile = this.computePercentile(cachedRank.rank, resolvedTotal);
        return entries[0];
      }
    }

    const userProjection = { firstName: 1, lastName: 1, profileImage: 1, avatar: 1 };
    const participantFilter = LEADERBOARD_PARTICIPANT_FILTER;

    /*
     * Unlike `hydrateLoyaltyEntries`, which synthesises a doc from cached
     * scores, this reads the whole account — so `_id` is present, and it is
     * needed as the ranking tiebreak.
     */
    const ownRaw = await this.loyaltyModel.aggregate<
      LeaderboardAggregateDoc & { _id: Types.ObjectId }
    >([
      { $match: { userId: currentUserObjectId } },
      {
        $lookup: {
          from: 'users',
          localField: 'userId',
          foreignField: '_id',
          pipeline: [{ $project: userProjection }],
          as: 'userInfo',
        },
      },
      { $unwind: { path: '$userInfo', preserveNullAndEmptyArrays: true } },
    ]);

    const ownEntry = ownRaw[0];
    if (!ownEntry) {
      return null;
    }

    // Same predicate the paged list sorts by, tiebreak included — without it
    // this rank and the rank the user's row shows can disagree on a tie.
    const aboveCount = await this.loyaltyModel.countDocuments(
      outranking(ownEntry.totalPoints ?? 0, ownEntry._id),
    );
    const rank = aboveCount + 1;
    const resolvedTotal = total ?? (await this.loyaltyModel.countDocuments(participantFilter));
    const entry = this.mapToLeaderboardEntry(ownEntry, rank, currentUserObjectId);
    entry.percentile = this.computePercentile(rank, resolvedTotal);
    return entry;
  }

  private async getLeaderboardFromDb(
    currentUserId: string,
    currentUserObjectId: Types.ObjectId,
    hasSetConsent: boolean,
    limit: number,
    offset: number,
  ): Promise<{
    entries: LeaderboardEntry[];
    currentUserEntry: LeaderboardEntry | null;
    total: number;
    hasMore: boolean;
    hasSetConsent: boolean;
  }> {
    const MAX_BROWSABLE = 200;
    const userProjection = { firstName: 1, lastName: 1, profileImage: 1, avatar: 1 };
    /*
     * Everyone active is listed, so `offset + index + 1` is the real rank.
     * Users who have not consented to show their name appear as "Anonymous"
     * via mapToLeaderboardEntry rather than being dropped — filtering them out
     * renumbered everyone below them, and the rank the app showed was then not
     * the rank their prize was awarded on.
     */
    const participantFilter = LEADERBOARD_PARTICIPANT_FILTER;

    const [raw, total] = await Promise.all([
      this.loyaltyModel.aggregate<LeaderboardAggregateDoc>([
        { $match: participantFilter },
        { $sort: LEADERBOARD_SORT },
        { $skip: offset },
        { $limit: limit },
        {
          $lookup: {
            from: 'users',
            localField: 'userId',
            foreignField: '_id',
            pipeline: [{ $project: userProjection }],
            as: 'userInfo',
          },
        },
        { $unwind: { path: '$userInfo', preserveNullAndEmptyArrays: true } },
      ]),
      this.loyaltyModel.countDocuments(participantFilter),
    ]);

    const entries: LeaderboardEntry[] = raw.map((doc, index) =>
      this.mapToLeaderboardEntry(doc, offset + index + 1, currentUserObjectId),
    );

    const hasMore = offset + entries.length < Math.min(total, MAX_BROWSABLE);

    const isCurrentUserInTop = entries.some(e => e.isCurrentUser);
    let currentUserEntry: LeaderboardEntry | null = null;

    if (!isCurrentUserInTop && hasSetConsent) {
      currentUserEntry = await this.resolveCurrentUserEntry(
        currentUserId,
        currentUserObjectId,
        total,
      );
    }

    return { entries, currentUserEntry, total, hasMore, hasSetConsent };
  }

  /**
   * Save or update the user's leaderboard display preference.
   * Sets leaderboardConsent.given = true so the user appears in the leaderboard.
   */
  async updateLeaderboardConsent(userId: string, showRealName: boolean): Promise<void> {
    const updated = await this.loyaltyModel.findOneAndUpdate(
      { userId: new Types.ObjectId(userId) },
      {
        $set: {
          'leaderboardConsent.given': true,
          'leaderboardConsent.showRealName': showRealName,
          'leaderboardConsent.setAt': new Date(),
        },
      },
      { new: true },
    );

    if (updated) {
      await this.leaderboardCache.setLoyaltyScore(userId, updated.totalPoints);
    }
  }

  /** Maps a raw aggregation document to a typed LeaderboardEntry */
  private mapToLeaderboardEntry(
    doc: LeaderboardAggregateDoc,
    rank: number,
    currentUserObjectId: Types.ObjectId,
  ): LeaderboardEntry {
    const user = doc.userInfo ?? {};
    const badges = doc.badges ?? [];
    const mostRecentBadge = badges.length > 0 ? badges[badges.length - 1] : null;
    const showReal = doc.leaderboardConsent?.showRealName ?? true;
    const hasName = [user.firstName, user.lastName].some(part => (part ?? '').trim() !== '');

    return {
      rank,
      userId: doc.userId.toString(),
      firstName: showReal ? (user.firstName ?? 'Unknown') : 'Anonymous',
      lastName: showReal ? (user.lastName ?? '') : '',
      profileImage: showReal ? (user.profileImage ?? user.avatar ?? null) : null,
      currentBadge: mostRecentBadge?.name ?? null,
      currentBadgeType: mostRecentBadge?.type ?? null,
      currentTier: doc.currentTier ?? 'Bronze',
      totalPoints: doc.totalPoints ?? 0,
      isCurrentUser: doc.userId.equals(currentUserObjectId),
      isAnonymous: !showReal || !hasName,
      prizeNow: false,
    };
  }

  private computePercentile(rank: number, total: number): number {
    if (total <= 1) {
      return 100;
    }
    return Math.round(((total - rank) / total) * 100);
  }

  // ===========================================================================
  // NEIGHBORHOOD
  // ===========================================================================

  async getNeighborhood(
    currentUserId: string,
    radius = 5,
  ): Promise<{
    entries: (LeaderboardEntry & { isAnchor: boolean })[];
    anchorRank: number;
    total: number;
  }> {
    const currentUserObjectId = new Types.ObjectId(currentUserId);

    const cached = await this.leaderboardCache.getLoyaltyNeighborhood(currentUserId, radius);
    if (!cached) {
      throw new NotFoundException(appError('LEADERBOARD_NOT_LISTED'));
    }

    const startRank = Math.max(1, cached.rank - radius);
    const hydrated = await this.hydrateLoyaltyEntries(
      cached.entries,
      startRank - 1,
      currentUserObjectId,
    );

    const entries = hydrated.map(entry => ({
      ...entry,
      isAnchor: entry.userId === currentUserId,
    }));

    return { entries, anchorRank: cached.rank, total: cached.total };
  }

  // ===========================================================================
  // CHAMPION (#1)
  // ===========================================================================

  async getChampion(): Promise<{
    userId: string;
    firstName: string;
    lastName: string;
    profileImage: string | null;
    totalPoints: number;
    currentTier: string;
    currentBadge: string | null;
  } | null> {
    const cachedJson = await this.leaderboardCache.getCachedChampion();
    if (cachedJson) {
      return JSON.parse(cachedJson);
    }

    const top = await this.leaderboardCache.getTopLoyalty(1, 0);
    if (!top || top.length === 0) {
      return null;
    }

    const dummyObjectId = new Types.ObjectId();
    const hydrated = await this.hydrateLoyaltyEntries(top, 0, dummyObjectId);
    const champion = hydrated[0];
    if (!champion) {
      return null;
    }

    const result = {
      userId: champion.userId,
      firstName: champion.firstName,
      lastName: champion.lastName,
      profileImage: champion.profileImage,
      totalPoints: champion.totalPoints,
      currentTier: champion.currentTier,
      currentBadge: champion.currentBadge,
    };

    await this.leaderboardCache.setCachedChampion(JSON.stringify(result));
    return result;
  }
}
