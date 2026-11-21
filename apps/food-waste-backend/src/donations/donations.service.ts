import {
  Injectable,
  Logger,
  BadRequestException,
  ConflictException,
  InternalServerErrorException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectModel } from '@nestjs/mongoose';
import { Cron, CronExpression } from '@nestjs/schedule';
import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import { Queue } from 'bull';
import { ClientSession, Model, Types } from 'mongoose';

import { DEFAULT_CURRENCY, DonationGoalCategory } from '@foodwaste/shared';

import { DonationStatsResponseDto, UserDonationStatsResponseDto } from './dto/donation-stats.dto';
import type { PostDonationJobData } from './processors/donation.processor';

import {
  GOAL_SEQUENCE,
  getGoalIndex,
  positionAfter,
  roundStart,
  type GoalPosition,
} from './constants/goal-sequence.constant';
import {
  CreateDonationInput,
  DONATION_CONSTANTS,
  DEFAULT_CATEGORY_PRICES,
} from './interfaces/donation.interface';
import {
  DonationPool,
  DonationPoolDocument,
  DonationPoolStatus,
} from './schemas/donation-pool.schema';
import {
  DonationPoolSnapshot,
  DonationPoolSnapshotDocument,
} from './schemas/donation-pool-snapshot.schema';
import { UserDonation, UserDonationDocument } from './schemas/user-donation.schema';
import {
  PlatformTransaction,
  PlatformTransactionDocument,
} from '../payments/schemas/platform-transaction.schema';

import { appError } from '../common/errors';
interface AggregateCountResult {
  count: number;
}

/** The one ACTIVE pool (`uniq_single_active_pool`). */
const ACTIVE_POOL = { status: DonationPoolStatus.ACTIVE, isArchived: false } as const;

/** Newest first: the round, then the goal's place in it. */
const NEWEST_POOL = { season: -1, goalIndex: -1, _id: -1 } as const;

/**
 * The most goals one rotation funds. Admin prices can be as low as 0.1 x 1, so
 * one large credit could otherwise fund goals without end inside a single
 * transaction. Past the cap the last opened pool stays ACTIVE over its target
 * and the next credit's rotation carries on.
 */
export const MAX_GOALS_FUNDED_PER_ROTATION = 20;

/**
 * DonationsService
 * Enterprise-grade service for managing donation pools and user contributions
 * Implements SOLID principles with full transaction support and error handling
 */
@Injectable()
export class DonationsService {
  private readonly logger = new Logger(DonationsService.name);

  constructor(
    @InjectModel(DonationPool.name)
    private readonly donationPoolModel: Model<DonationPoolDocument>,
    @InjectModel(DonationPoolSnapshot.name)
    private readonly snapshotModel: Model<DonationPoolSnapshotDocument>,
    @InjectModel(UserDonation.name)
    private readonly userDonationModel: Model<UserDonationDocument>,
    @InjectModel(PlatformTransaction.name)
    private readonly platformTxModel: Model<PlatformTransactionDocument>,
    @InjectQueue('donations')
    private readonly donationsQueue: Queue<PostDonationJobData>,
    private readonly cronLock: CronLockService,
  ) {}

  /*
   * The pool never ends (owner, 2026-11-18). Its goals run in GOAL_SEQUENCE
   * order; a funded goal opens the next with the overflow, and after the last
   * goal the next round starts again at the first. Nothing creates a pool at
   * boot or on a read: the write that needs one opens it (`openNextPool`).
   *
   * Boot once did, in every PM2 worker at the same time, and while the old
   * season stop waited for an admin it created a round-1 pool that donations
   * then went into. `uniq_single_active_pool` (one ACTIVE pool) still decides
   * a race between two writes: each opens its pool inside a transaction, and
   * the loser's write conflict retries it into the winner's pool.
   */

  /**
   * Seed one DonationPoolSnapshot per DonationGoalCategory if missing, inside
   * the transaction that opens a pool. Idempotent: upserts on the unique
   * `category` index, in one bulk write (a transaction runs one operation at
   * a time).
   */
  private async seedCategorySnapshots(session: ClientSession): Promise<void> {
    await this.snapshotModel.bulkWrite(
      Object.values(DonationGoalCategory).map(category => {
        const defaults = DEFAULT_CATEGORY_PRICES[category];
        return {
          updateOne: {
            filter: { category },
            update: {
              $setOnInsert: {
                category,
                totalAmount: 0,
                totalItems: 0,
                percent: 0,
                itemPrice: defaults.itemPrice,
                targetCount: defaults.targetCount,
                targetAmount: defaults.itemPrice * defaults.targetCount,
              },
            },
            upsert: true,
          },
        };
      }),
      { session },
    );
  }

  /**
   * Calculate donation amount from order total
   * Formula: (orderTotal * platformFeePercentage) * donationPercentage
   * Example: (5 DT * 0.19) * 0.05 = 0.0475 DT
   */
  calculateDonationAmount(orderTotal: number): number {
    if (orderTotal <= 0) {
      throw new BadRequestException(appError('ORDER_TOTAL_INVALID'));
    }

    const platformFee = orderTotal * DONATION_CONSTANTS.PLATFORM_FEE_PERCENTAGE;
    const donationAmount = platformFee * DONATION_CONSTANTS.DONATION_PERCENTAGE;

    return parseFloat(donationAmount.toFixed(3)); // Precision to 3 decimal places
  }

  /**
   * Calculate estimated meals from donation amount
   */
  calculateMealCount(donationAmount: number): number {
    return Math.floor(donationAmount / DONATION_CONSTANTS.MEAL_COST_ESTIMATE_TND);
  }

  /** Runs `work` in one transaction (retried whole on a transient error) and returns its result. */
  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.donationPoolModel.db.startSession();
    try {
      let result!: T;
      await session.withTransaction(async () => {
        result = await work(session);
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  /**
   * The ACTIVE pool, opening the next one when none is. For the admin's
   * writes and their answers; a donation credits through
   * {@link creditActivePool}, and a GET reads {@link findShownPool}.
   */
  private async getActivePool(): Promise<DonationPoolDocument> {
    const active = await this.donationPoolModel.findOne(ACTIVE_POOL);
    if (active) {
      return active;
    }
    try {
      const opened = await this.inTransaction(async session => {
        const pool = await this.openNextPool(session);
        return pool;
      });
      return opened;
    } catch (error) {
      // A donation opened it first: `uniq_single_active_pool` refused this one.
      const winner = isDuplicateKeyError(error)
        ? await this.donationPoolModel.findOne(ACTIVE_POOL)
        : null;
      if (!winner) {
        throw error;
      }
      return winner;
    }
  }

  /**
   * Opens the pool after the newest stored one, inside `session`: the next
   * goal of its round, or the next round's first goal after the last one;
   * TSHIRTS of round 1 on an empty collection. The newest pool is done either
   * way: a funded goal, or a round the old season stop left waiting for an
   * admin (SEASON_COMPLETE, continued as a funded last goal). Its overflow is
   * not known here (a funded pool holds exactly its target), so it opens empty.
   */
  private async openNextPool(session: ClientSession): Promise<DonationPoolDocument> {
    const newest = await this.donationPoolModel
      .findOne()
      .sort(NEWEST_POOL)
      .select('activeGoalCategory season cause')
      .session(session)
      .lean();
    const position = newest
      ? positionAfter(newest.activeGoalCategory, newest.season ?? 1)
      : roundStart(1);
    const opened = await this.openPool(position, 0, newest?.cause, session);
    this.logger.log(
      `Donation pool opened: ${position.activeGoalCategory}, round ${position.season}`,
    );
    return opened;
  }

  /**
   * Saves the ACTIVE pool at `position` holding `opening` (a funded goal's
   * overflow), inside `session`. Every opening first creates any missing
   * category snapshot, since every later credit `$inc`s it without an upsert.
   * A round's first goal starts the round's category totals at zero and keeps
   * the admin's prices (the old season start reset the prices to their
   * defaults; only the admin's restart, `resetPool`, does that now). The
   * opening counts for the pool's own goal.
   */
  private async openPool(
    position: GoalPosition,
    opening: number,
    cause: string | undefined,
    session: ClientSession,
  ): Promise<DonationPoolDocument> {
    await this.seedCategorySnapshots(session);
    if (position.goalIndex === 0) {
      await this.snapshotModel.updateMany(
        {},
        { $set: { totalAmount: 0, totalItems: 0, percent: 0 } },
        { session },
      );
    }
    if (opening > 0) {
      await this.snapshotModel.updateOne(
        { category: position.activeGoalCategory },
        { $inc: { totalAmount: opening, totalItems: this.calculateMealCount(opening) } },
        { session },
      );
    }
    const pool = new this.donationPoolModel({
      ...position,
      currentAmount: opening,
      targetAmount: await this.targetOf(position.activeGoalCategory, session),
      mealCount: 0,
      contributorCount: 0,
      totalDistributed: 0,
      status: DonationPoolStatus.ACTIVE,
      ...(cause ? { cause } : {}),
      startDate: new Date(),
      distributionHistory: [],
      isArchived: false,
    });
    await pool.save({ session });
    return pool;
  }

  /**
   * A goal's target: the price the admin set for it (its snapshot), each
   * field falling back to its default when the snapshot lacks it (`.lean()`
   * applies no schema defaults). A target that is not a positive number is
   * refused: a goal opened at 0 would be funded the moment it opens.
   */
  private async targetOf(category: DonationGoalCategory, session: ClientSession): Promise<number> {
    const stored = await this.snapshotModel
      .findOne({ category })
      .select('itemPrice targetCount')
      .session(session)
      .lean();
    const defaults = DEFAULT_CATEGORY_PRICES[category];
    const itemPrice = stored?.itemPrice ?? defaults.itemPrice;
    const targetCount = stored?.targetCount ?? defaults.targetCount;
    const target = parseFloat((itemPrice * targetCount).toFixed(3));
    if (!Number.isFinite(target) || target <= 0) {
      this.logger.error(
        `Donation goal ${category} has no usable price (itemPrice ${String(itemPrice)}, targetCount ${String(targetCount)}); its pool is not opened`,
      );
      throw new InternalServerErrorException(appError('DONATION_FAILED'));
    }
    return target;
  }

  /**
   * Credits `amount` to the ACTIVE pool inside `session`, opening the next
   * pool first when none is, and the active goal's category total with it.
   * The `$inc` matches only an ACTIVE pool, so money never lands on a goal
   * funded since the caller last looked.
   */
  private async creditActivePool(
    amount: number,
    session: ClientSession,
  ): Promise<DonationPoolDocument> {
    const meals = this.calculateMealCount(amount);
    const update = { $inc: { currentAmount: amount, mealCount: meals } };
    const options = { new: true, session };
    let pool = await this.donationPoolModel.findOneAndUpdate(ACTIVE_POOL, update, options);
    if (!pool) {
      await this.openNextPool(session);
      pool = await this.donationPoolModel.findOneAndUpdate(ACTIVE_POOL, update, options);
    }
    if (!pool) {
      // Unreachable: the pool opened above is ACTIVE inside this transaction.
      throw new InternalServerErrorException(appError('DONATION_FAILED'));
    }
    await this.snapshotModel.updateOne(
      { category: pool.activeGoalCategory },
      { $inc: { totalAmount: amount, totalItems: meals } },
      { session },
    );
    return pool;
  }

  /**
   * Create a donation record for a user's order.
   *
   * Synchronous critical path — kept minimal on purpose:
   *   1. Idempotency check (orderId unique index is the hard guard)
   *   2. One transaction: credit the ACTIVE pool (opening the next one when
   *      none is), save the UserDonation against it, book TFTW's pledge
   *   3. A goal the credit funded rotates (`rotateIfFunded`)
   *   4. Enqueue background job for contributor count + badges
   *
   * contributor count and badge assignment intentionally run in the background
   * queue so they cannot add latency to the order completion path.
   */
  async createDonation(input: CreateDonationInput): Promise<UserDonationDocument> {
    try {
      // Hard idempotency guard — orderId unique index prevents a second document,
      // this early-return prevents the queue from being enqueued twice.
      // `includeDeleted` so a reversed contribution also counts as "already
      // done": a redelivered order.completed must not re-donate a refunded sale.
      const existingDonation = await this.userDonationModel
        .findOne({ orderId: input.orderId })
        .setOptions({ includeDeleted: true });
      if (existingDonation) {
        this.logger.warn(`Donation already exists for order ${input.orderId}`);
        return existingDonation;
      }

      const normalizedCurrency = input.currency?.trim();
      const donationId = new Types.ObjectId();

      /*
       * The contribution, the pool total, the category snapshot and TFTW's
       * pledge move together or not at all. They were separate writes, so a
       * crash between the save and the $inc left a contribution the pool never
       * counted - money promised and never tracked.
       */
      const { donation, pool } = await this.inTransaction(async session => {
        const credited = await this.creditActivePool(input.amount, session);
        // Built inside the attempt: a retried transaction saves a new
        // document, never one Mongoose thinks is already stored.
        const contribution = new this.userDonationModel({
          _id: donationId,
          userId: input.userId,
          orderId: input.orderId,
          donationPoolId: credited._id,
          merchantId: input.merchantId,
          ...(input.establishmentId ? { establishmentId: input.establishmentId } : {}),
          goalCategoryAtContribution: credited.activeGoalCategory,
          amount: input.amount,
          moneySaved: input.moneySaved ?? 0,
          currency:
            normalizedCurrency !== null &&
            normalizedCurrency !== undefined &&
            normalizedCurrency.length > 0
              ? normalizedCurrency
              : DEFAULT_CURRENCY,
          contributedAt: new Date(),
          isAnonymous: input.isAnonymous ?? false,
          badgesEarned: [],
          metadata: input.metadata,
        });
        await contribution.save({ session });
        await this.bookPledge(input.orderId, input.amount, session);
        return { donation: contribution, pool: credited };
      });

      await this.rotateIfFunded(pool);

      // Off the critical path: contributor count + badge assignment.
      await this.donationsQueue.add('post-donation', {
        userId: input.userId.toString(),
        donationId: donation._id.toString(),
        poolId: pool._id.toString(),
      });

      this.logger.log(
        `Donation created: ${input.amount} TND by user ${input.userId} for order ${input.orderId}`,
      );

      return donation;
    } catch (error) {
      // A redelivery racing the findOne guard above: the orderId unique index
      // let the other worker win, and this transaction rolled back whole. The
      // donation exists - that is success, not DONATION_FAILED.
      if (isDuplicateKeyError(error)) {
        const winner = await this.userDonationModel
          .findOne({ orderId: input.orderId })
          .setOptions({ includeDeleted: true });
        if (winner) {
          this.logger.log(`Donation for order ${input.orderId} was recorded by another worker`);
          return winner;
        }
      }
      this.logger.error('Failed to create donation', error);
      throw new InternalServerErrorException(appError('DONATION_FAILED'));
    }
  }

  /**
   * TFTW's ledger entry for a charity pledge: the same amount the pool just
   * received. An order paid online before revenue moved to completion already
   * has its DONATION row from payment time; booking another would pledge twice.
   */
  private async bookPledge(
    orderId: Types.ObjectId,
    amount: number,
    session: ClientSession,
  ): Promise<void> {
    const net = await this.netPledged(orderId, session);
    if (net > 0 || amount <= 0) {
      return;
    }
    await this.platformTxModel.create(
      [
        {
          orderId,
          type: 'DONATION',
          amount,
          currency: DEFAULT_CURRENCY,
          reference: `DONATION-ORDER-${orderId.toString()}`,
          notes: 'Charity pledge of a completed order (5% of the 19% commission basis)',
        },
      ],
      { session },
    );
  }

  /** Sum of every DONATION row for the order, reversals included. */
  private async netPledged(orderId: Types.ObjectId, session: ClientSession): Promise<number> {
    const rows = await this.platformTxModel
      .find({ orderId, type: 'DONATION' })
      .select('amount')
      .session(session)
      .lean();
    const net = rows.reduce((sum, row) => sum + row.amount, 0);
    return parseFloat(net.toFixed(3));
  }

  /**
   * Reverses the charity contribution of a refunded order. Idempotent: the
   * `reversedAt: null` claim lets exactly one call through.
   *
   * A goal that is still being funded gets the money back out of its pool. A
   * goal that has already been funded cannot be un-funded - the charity keeps
   * the money and TFTW pays for it (ABSORBED_BY_PLATFORM). Either way the
   * contribution stops counting as the customer's, and the ledger ends at what
   * the charity actually keeps: 0 when reduced, the amount when absorbed.
   *
   * @returns what happened, or NONE when the order has no live contribution.
   */
  async reverseForOrder(
    orderId: Types.ObjectId,
    reason: string,
  ): Promise<'POOL_REDUCED' | 'ABSORBED_BY_PLATFORM' | 'NONE'> {
    let outcome: 'POOL_REDUCED' | 'ABSORBED_BY_PLATFORM' | 'NONE' = 'NONE';
    const session = await this.userDonationModel.db.startSession();
    try {
      await session.withTransaction(async () => {
        outcome = 'NONE';
        const donation = await this.userDonationModel
          .findOneAndUpdate(
            { orderId, reversedAt: null },
            { $set: { reversedAt: new Date(), reversalReason: reason } },
            { new: true, session },
          )
          .setOptions({ includeDeleted: true });
        if (!donation) {
          return;
        }

        const meals = this.calculateMealCount(donation.amount);
        const pool = await this.donationPoolModel.findOneAndUpdate(
          {
            _id: donation.donationPoolId,
            status: DonationPoolStatus.ACTIVE,
            currentAmount: { $gte: donation.amount },
          },
          { $inc: { currentAmount: -donation.amount, mealCount: -meals } },
          { session },
        );

        if (pool) {
          await this.snapshotModel.updateOne(
            { category: donation.goalCategoryAtContribution ?? pool.activeGoalCategory },
            { $inc: { totalAmount: -donation.amount, totalItems: -meals } },
            { session },
          );
          outcome = 'POOL_REDUCED';
        } else {
          outcome = 'ABSORBED_BY_PLATFORM';
        }

        await this.userDonationModel
          .updateOne({ _id: donation._id }, { $set: { reversalOutcome: outcome } }, { session })
          .setOptions({ includeDeleted: true });

        const kept = outcome === 'POOL_REDUCED' ? 0 : donation.amount;
        const adjustment = parseFloat(
          (kept - (await this.netPledged(orderId, session))).toFixed(3),
        );
        if (adjustment !== 0) {
          await this.platformTxModel.create(
            [
              {
                orderId,
                type: 'DONATION',
                amount: adjustment,
                currency: DEFAULT_CURRENCY,
                reference: `REVERSAL-DONATION-ORDER-${orderId.toString()}`,
                notes:
                  outcome === 'POOL_REDUCED'
                    ? `Order refunded: ${reason}`
                    : `Order refunded after its goal was funded; TFTW absorbs it: ${reason}`,
              },
            ],
            { session },
          );
        }
      });
    } finally {
      await session.endSession();
    }

    if (outcome !== 'NONE') {
      this.logger.log(`Donation for order ${orderId.toString()} reversed: ${outcome}`);
    }
    return outcome;
  }

  /**
   * A loyalty points donation, in one transaction: `debit` takes the points
   * (LoyaltyService's write, joining `session`), the ACTIVE pool is credited
   * (opening the next pool when none is), and TFTW books the pledge, which it
   * funds: points are TFTW's to pay. Nothing moves when `debit` answers null
   * (too few points at write time) or when any write fails. A goal this
   * funds rotates afterwards, as after an order's donation.
   *
   * @returns what `debit` answered.
   */
  async donateFromPoints<T>(
    amount: number,
    debit: (session: ClientSession) => Promise<T | null>,
  ): Promise<T | null> {
    const done = await this.inTransaction(async session => {
      const debited = await debit(session);
      if (debited === null) {
        return null;
      }
      const pool = await this.creditActivePool(amount, session);
      await this.platformTxModel.create(
        [
          {
            type: 'DONATION',
            amount,
            currency: DEFAULT_CURRENCY,
            reference: `DONATION-POINTS-${new Types.ObjectId().toHexString()}`,
            notes: 'Loyalty points a customer donated; TFTW funds the pledge',
          },
        ],
        { session },
      );
      return { debited, pool };
    });
    if (!done) {
      return null;
    }
    await this.rotateIfFunded(done.pool);
    return done.debited;
  }

  /**
   * After a credit: a pool at or over its target is funded and its successor
   * opened. A failure there is logged, not thrown: the credit is committed,
   * the goal stays ACTIVE over its target, and the next credit funds it.
   */
  private async rotateIfFunded(
    pool: Pick<DonationPoolDocument, '_id' | 'currentAmount' | 'targetAmount'>,
  ): Promise<void> {
    if (pool.currentAmount < pool.targetAmount) {
      return;
    }
    try {
      await this.fundGoal(pool._id as Types.ObjectId);
    } catch (error) {
      this.logger.error(
        `Donation pool ${String(pool._id)} reached its target but did not rotate; the next donation retries`,
        error,
      );
    }
  }

  /**
   * Funds a goal at or over its target and opens the next one with the
   * overflow, then funds every successor that overflow fills outright, all in
   * one transaction (owner, 2026-11-18: after the last goal the next round
   * starts at the first; nothing waits for an admin).
   *
   * One transaction is what makes the rotation safe. Two donations that both
   * cross the target both get here; the second one's write conflicts with the
   * first, its transaction retries, and the re-read finds the goal already
   * FUNDED. A successor that fails to save, at any step of the cascade, rolls
   * back every step, so a funded goal always has its successor. The overflow
   * is read inside the transaction, so it is the true total, never one
   * caller's view of it.
   *
   * At most {@link MAX_GOALS_FUNDED_PER_ROTATION} goals are funded: past the
   * cap the last opened pool stays ACTIVE over its target, and the next
   * credit's `rotateIfFunded` continues from it.
   */
  private async fundGoal(poolId: Types.ObjectId): Promise<void> {
    await this.inTransaction(async session => {
      let pool: DonationPoolDocument | null = await this.donationPoolModel
        .findOne({ _id: poolId, ...ACTIVE_POOL })
        .session(session);
      for (
        let funded = 0;
        pool && pool.currentAmount >= pool.targetAmount && funded < MAX_GOALS_FUNDED_PER_ROTATION;
        funded++
      ) {
        const overflow = parseFloat((pool.currentAmount - pool.targetAmount).toFixed(3));
        await this.donationPoolModel.updateOne(
          { _id: pool._id, status: DonationPoolStatus.ACTIVE },
          {
            $set: { status: DonationPoolStatus.FUNDED, currentAmount: pool.targetAmount },
            $push: { completedGoals: pool.activeGoalCategory },
          },
          { session },
        );
        const position = positionAfter(pool.activeGoalCategory, pool.season ?? 1);
        this.logger.log(
          `Goal funded: ${pool.activeGoalCategory} -> ${position.activeGoalCategory} (overflow: ${overflow} TND, round ${position.season})`,
        );
        pool = await this.openPool(position, overflow, pool.cause, session);
      }
    });
  }

  /**
   * The active pool's statistics, opening the next pool when none is active.
   * Only for answers to a write (the admin PATCH and reset): a GET reads with
   * {@link findCurrentStats}, which never writes (owner, 2026-11-14).
   */
  async getCurrentStats(): Promise<DonationStatsResponseDto> {
    try {
      const [pool, snapshots] = await Promise.all([
        this.getActivePool(),
        this.snapshotModel.find().lean(),
      ]);
      return this.toStats(pool, snapshots);
    } catch (error) {
      this.logger.error('Failed to get current donation stats', error);
      throw new InternalServerErrorException(appError('DONATION_STATS_FAILED'));
    }
  }

  /**
   * The statistics of the pool the fund shows, read only - what every GET
   * answers (owner, 2026-11-14: a GET never creates a record).
   *
   * The shown pool is the ACTIVE one. A round the old season stop left
   * waiting for an admin (SEASON_COMPLETE, stored before the pool stopped
   * ending) is shown until the next donation continues it. Null when neither
   * exists: no donation yet, or only funded or archived pools. Reading with
   * {@link getCurrentStats} here once created a season-1 pool on every read
   * made while a season waited for approval.
   */
  async findCurrentStats(): Promise<DonationStatsResponseDto | null> {
    const [pool, snapshots] = await Promise.all([
      this.findShownPool(),
      this.snapshotModel.find().lean(),
    ]);
    return pool ? this.toStats(pool, snapshots) : null;
  }

  private async findShownPool(session?: ClientSession): Promise<DonationPoolDocument | null> {
    const active = await this.donationPoolModel
      .findOne({ status: DonationPoolStatus.ACTIVE, isArchived: false })
      .session(session ?? null);
    if (active) {
      return active;
    }
    const waiting = await this.donationPoolModel
      .findOne({ status: DonationPoolStatus.SEASON_COMPLETE, isArchived: false })
      .sort({ season: -1, goalIndex: -1 })
      .session(session ?? null);
    return waiting;
  }

  private toStats(
    pool: DonationPoolDocument,
    snapshots: Array<{
      category: DonationGoalCategory;
      itemPrice: number;
      targetCount: number;
      totalAmount: number;
    }>,
  ): DonationStatsResponseDto {
    const stats: DonationStatsResponseDto = {
      totalDonations: parseFloat(pool.currentAmount.toFixed(2)),
      targetAmount: pool.targetAmount,
      mealCount: this.calculateMealCount(pool.currentAmount),
      contributorCount: pool.contributorCount,
      progressPercentage: parseFloat(((pool.currentAmount / pool.targetAmount) * 100).toFixed(2)),
      status: pool.status,
      cause: pool.cause,
      activeGoalCategory: pool.activeGoalCategory,
      currency: DEFAULT_CURRENCY,
      targetDate: pool.targetDate ? pool.targetDate.toISOString() : undefined,
      season: pool.season ?? 1,
      goalIndex: pool.goalIndex ?? 0,
      completedGoals: pool.completedGoals ?? [],
      categoryProgress: snapshots.map(s => {
        const targetAmount = s.itemPrice * s.targetCount;
        return {
          category: s.category,
          percent:
            targetAmount > 0
              ? parseFloat(Math.min((s.totalAmount / targetAmount) * 100, 100).toFixed(2))
              : 0,
          totalItems: s.itemPrice > 0 ? Math.floor(s.totalAmount / s.itemPrice) : 0,
          totalAmount: parseFloat(s.totalAmount.toFixed(2)),
          targetAmount,
          itemPrice: s.itemPrice,
          targetCount: s.targetCount,
        };
      }),
    };

    return stats;
  }

  /**
   * Get user-specific donation statistics
   */
  async getUserStats(userId: Types.ObjectId): Promise<UserDonationStatsResponseDto> {
    try {
      // Aggregate user donations — select only fields needed for stats computation
      // Note: isDeleted filter is handled by schema pre-find middleware
      const [statsResult, latestDonation] = await Promise.all([
        this.userDonationModel.aggregate<{ totalDonated: number; count: number }>([
          { $match: { userId, isDeleted: { $ne: true } } },
          { $group: { _id: null, totalDonated: { $sum: '$amount' }, count: { $sum: 1 } } },
        ]),
        this.userDonationModel
          .findOne({ userId })
          .select('badgesEarned')
          .sort({ contributedAt: -1 })
          .lean(),
      ]);

      const totalDonated = statsResult[0]?.totalDonated ?? 0;
      const contributionCount = statsResult[0]?.count ?? 0;

      const badgesEarned = latestDonation?.badgesEarned ?? [];
      const mealsContributed = this.calculateMealCount(totalDonated);

      // Calculate rank (simplified - count users with more donations)
      // Note: isDeleted filter is handled by schema pre-aggregate middleware
      const usersWithMore = await this.userDonationModel.aggregate<AggregateCountResult>([
        { $group: { _id: '$userId', total: { $sum: '$amount' } } },
        { $match: { total: { $gt: totalDonated } } },
        { $count: 'count' },
      ]);

      const rank = (usersWithMore[0]?.count ?? 0) + 1;

      return {
        totalDonated: parseFloat(totalDonated.toFixed(2)),
        contributionCount,
        badgesEarned,
        mealsContributed,
        rank,
        currency: DEFAULT_CURRENCY,
      };
    } catch (error) {
      this.logger.error(`Failed to get user stats for ${userId}`, error);
      throw new InternalServerErrorException(appError('DONATION_STATS_FAILED'));
    }
  }

  /**
   * Admin: update the ACTIVE pool (partial: only the fields provided), then
   * the category prices. The write matches `status: ACTIVE`: a goal funded
   * since the read answers 409 CONFLICT, before any price moves, so the
   * admin's fields never land on a FUNDED pool. A target set at or below what
   * the goal holds funds it at once (`rotateIfFunded`, after the prices, so
   * the successor's target is the new price).
   */
  async updateActivePool(updates: {
    targetAmount?: number | undefined;
    cause?: string | undefined;
    activeGoalCategory?: DonationGoalCategory | undefined;
    targetDate?: string | null | undefined;
    categoryPricing?:
      | Array<{
          category: DonationGoalCategory;
          itemPrice: number;
          targetCount: number;
        }>
      | undefined;
  }): Promise<DonationStatsResponseDto> {
    const pool = await this.getActivePool();

    const setFields: Record<string, unknown> = {};
    if (updates.targetAmount !== undefined && updates.targetAmount !== null) {
      setFields['targetAmount'] = updates.targetAmount;
    }
    if (updates.cause !== undefined && updates.cause !== null) {
      setFields['cause'] = updates.cause;
    }
    if (updates.activeGoalCategory !== undefined && updates.activeGoalCategory !== null) {
      // The goal's place in the round moves with it (`GoalPosition`).
      const goalIndex = getGoalIndex(updates.activeGoalCategory);
      setFields['activeGoalCategory'] = updates.activeGoalCategory;
      setFields['goalIndex'] = goalIndex;
      setFields['completedGoals'] = GOAL_SEQUENCE.slice(0, goalIndex);
    }
    if (updates.targetDate !== undefined) {
      setFields['targetDate'] = updates.targetDate ? new Date(updates.targetDate) : null;
    }

    let updated: DonationPoolDocument | null = null;
    if (Object.keys(setFields).length > 0) {
      updated = await this.donationPoolModel.findOneAndUpdate(
        { _id: pool._id, ...ACTIVE_POOL },
        { $set: setFields },
        { new: true },
      );
      if (!updated) {
        // Funded (or restarted) between the read and this write.
        throw new ConflictException(appError('CONFLICT'));
      }
      this.logger.log(`Active donation pool updated: ${JSON.stringify(setFields)}`);
    }

    if (updates.categoryPricing && updates.categoryPricing.length > 0) {
      const ops = updates.categoryPricing.map(cp =>
        this.snapshotModel.updateOne(
          { category: cp.category },
          {
            $set: {
              itemPrice: cp.itemPrice,
              targetCount: cp.targetCount,
              targetAmount: cp.itemPrice * cp.targetCount,
            },
          },
        ),
      );
      await Promise.all(ops);
      this.logger.log(`Category pricing updated for ${updates.categoryPricing.length} categories`);
    }

    if (updated) {
      await this.rotateIfFunded(updated);
    }

    return this.getCurrentStats();
  }

  /**
   * Admin: restart the pool at the first goal, as a new round. Every pool
   * not yet archived is archived (the active goal's money stays pledged in
   * the ledger) and the category prices go back to their defaults. One
   * transaction, so the pool is never left with no active goal, and a failed
   * step archives nothing.
   *
   * `seenRound` is the round of the pool the admin saw (absent: none was
   * shown). Read again inside the transaction: when two restarts race, the
   * later one meets a write conflict on the pools the first archived, the
   * driver retries it, and the retry finds the new round shown: 409. With
   * nothing shown the conflict is on the prices or on the new pool
   * (`uniq_single_active_pool`), with the same retry; a duplicate key that
   * still reaches here is the same refusal.
   */
  async resetPool(seenRound?: number): Promise<DonationStatsResponseDto> {
    const round = await this.restartRound(seenRound).catch((error: unknown) => {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(appError('CONFLICT'));
      }
      throw error;
    });

    this.logger.log(`Donation pool restarted at round ${round}: earlier pools archived`);

    return this.getCurrentStats();
  }

  /** {@link resetPool}'s transaction: the round it opened. */
  private async restartRound(seenRound: number | undefined): Promise<number> {
    const round = await this.inTransaction(async session => {
      const shown = await this.findShownPool(session);
      // A round with no stored number is shown as round 1 (`toStats`).
      const shownRound = shown ? (shown.season ?? 1) : undefined;
      if (shownRound !== seenRound) {
        throw new ConflictException(appError('CONFLICT'));
      }

      const newest = await this.donationPoolModel
        .findOne()
        .sort(NEWEST_POOL)
        .select('season')
        .session(session)
        .lean();
      // A pool with no stored number is round 1, as it is shown.
      const nextRound = newest ? (newest.season ?? 1) + 1 : 1;

      // ACTIVE and FUNDED become ARCHIVED as well as archived: the history
      // lists pools by status, and a goal stopped mid-way left ACTIVE would
      // vanish from it with its money (FUNDED -> ARCHIVED is what the monthly
      // archival does). Any other status (DISTRIBUTED, a legacy
      // SEASON_COMPLETE) says something ARCHIVED would erase, so it stays.
      const archivedAt = new Date();
      await this.donationPoolModel.updateMany(
        {
          isArchived: false,
          status: { $in: [DonationPoolStatus.ACTIVE, DonationPoolStatus.FUNDED] },
        },
        { $set: { isArchived: true, archivedAt, status: DonationPoolStatus.ARCHIVED } },
        { session },
      );
      await this.donationPoolModel.updateMany(
        { isArchived: false },
        { $set: { isArchived: true, archivedAt } },
        { session },
      );

      // Prices before the opening, which reads them. A missing snapshot is
      // created by the opening, at the default price.
      await this.snapshotModel.bulkWrite(
        Object.values(DonationGoalCategory).map(category => {
          const defaults = DEFAULT_CATEGORY_PRICES[category];
          return {
            updateOne: {
              filter: { category },
              update: {
                $set: {
                  itemPrice: defaults.itemPrice,
                  targetCount: defaults.targetCount,
                  targetAmount: defaults.itemPrice * defaults.targetCount,
                },
              },
            },
          };
        }),
        { session },
      );

      await this.openPool(roundStart(nextRound), 0, undefined, session);
      return nextRound;
    });
    return round;
  }

  /**
   * Get donation history: all archived/funded/season_complete pools grouped by season.
   * Admin sees the full history of every goal in every season.
   */
  async getDonationHistory(): Promise<
    Array<{
      season: number;
      pools: Array<{
        _id: string;
        activeGoalCategory: string;
        targetAmount: number;
        currentAmount: number;
        status: string;
        cause: string;
        startDate: string;
        archivedAt?: string;
        contributorCount: number;
        mealCount: number;
        goalIndex: number;
        completedGoals: string[];
      }>;
    }>
  > {
    const pools = await this.donationPoolModel
      .find({
        status: {
          $in: [
            DonationPoolStatus.FUNDED,
            DonationPoolStatus.ARCHIVED,
            DonationPoolStatus.SEASON_COMPLETE,
          ],
        },
      })
      .sort({ season: 1, goalIndex: 1 })
      .select(
        'season activeGoalCategory targetAmount currentAmount status cause startDate archivedAt contributorCount mealCount goalIndex completedGoals',
      )
      .lean();

    const seasonMap = new Map<number, typeof pools>();
    for (const pool of pools) {
      const season = pool.season ?? 1;
      if (!seasonMap.has(season)) {
        seasonMap.set(season, []);
      }
      // eslint-disable-next-line @typescript-eslint/no-non-null-assertion
      seasonMap.get(season)!.push(pool);
    }

    return Array.from(seasonMap.entries())
      .sort(([a], [b]) => b - a)
      .map(([season, seasonPools]) => ({
        season,
        pools: seasonPools.map(p => ({
          _id: String(p._id),
          activeGoalCategory: p.activeGoalCategory,
          targetAmount: p.targetAmount,
          currentAmount: p.currentAmount,
          status: p.status,
          cause: p.cause,
          startDate: p.startDate.toISOString(),
          ...(p.archivedAt ? { archivedAt: p.archivedAt.toISOString() } : {}),
          contributorCount: p.contributorCount,
          mealCount: p.mealCount,
          goalIndex: p.goalIndex ?? 0,
          completedGoals: (p.completedGoals ?? []) as string[],
        })),
      }));
  }

  /**
   * Nightly: recalculate percent for every category snapshot.
   * Runs at 00:00 — no real-time updates needed.
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async refreshCategorySnapshots(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.DONATIONS_DAILY,
      CronLockTtl.STANDARD,
      async () => {
        await this.runCategorySnapshotRefresh();
      },
    );
  }

  private async runCategorySnapshotRefresh(): Promise<void> {
    try {
      const snapshots = await this.snapshotModel.find().lean();
      const ops = snapshots.map(snap => {
        const targetAmount = snap.itemPrice * snap.targetCount;
        const percent =
          targetAmount > 0
            ? Math.min(parseFloat(((snap.totalAmount / targetAmount) * 100).toFixed(2)), 100)
            : 0;
        return this.snapshotModel.updateOne({ _id: snap._id }, { $set: { percent, targetAmount } });
      });
      await Promise.all(ops);
      this.logger.log(`Refreshed ${snapshots.length} category snapshots`);
    } catch (error) {
      this.logger.error('Failed to refresh category snapshots', error);
    }
  }

  /**
   * Archive old pools and create new one (admin/cron job)
   * Runs monthly to rotate donation pools
   */
  @Cron(CronExpression.EVERY_1ST_DAY_OF_MONTH_AT_MIDNIGHT)
  async archiveCompletedPools(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.DONATIONS_MONTHLY,
      CronLockTtl.HEAVY,
      async () => {
        await this.runCompletedPoolArchival();
      },
    );
  }

  private async runCompletedPoolArchival(): Promise<void> {
    try {
      const result = await this.donationPoolModel.updateMany(
        { status: DonationPoolStatus.FUNDED, isArchived: false },
        { $set: { isArchived: true, archivedAt: new Date(), status: DonationPoolStatus.ARCHIVED } },
      );
      if (result.modifiedCount > 0) {
        this.logger.log(`Archived ${result.modifiedCount} funded donation pool(s)`);
      }
    } catch (error) {
      this.logger.error('Failed to archive completed pools', error);
    }
  }
}
