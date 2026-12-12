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
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CacheService } from '../common/services/cache.service';
import { CronLockService } from '../common/services/cron-lock.service';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import { Queue } from 'bull';
import { ClientSession, Model, Types } from 'mongoose';

import { DEFAULT_CURRENCY, DonationGoalCategory, GOAL_SEQUENCE } from '@foodwaste/shared';

import type { DonationGoalHistoryDto } from './dto/donation-history.dto';
import type {
  DonationGoalProgressDto,
  DonationGoalsOverviewDto,
  DonationStatsResponseDto,
  UserDonationStatsResponseDto,
} from './dto/donation-stats.dto';
import type {
  DonationChoiceResponseDto,
  PendingDonationsResponseDto,
} from './dto/donation-choice.dto';
import type { PostDonationJobData } from './processors/donation.processor';

import { autoGoalOf, getGoalIndex } from './constants/goal-sequence.constant';
import {
  CreateDonationInput,
  DONATION_CHOICE_WINDOW_MS,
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
import { PoolContributor, PoolContributorDocument } from './schemas/pool-contributor.schema';
import {
  DonationAllocation,
  UserDonation,
  UserDonationDocument,
  type DonationAllocationEntry,
  type DonationReversalOutcome,
} from './schemas/user-donation.schema';
import {
  CONTRIBUTORS_ALL_TIME_PIPELINE,
  PENDING_TOTAL_PIPELINE,
} from './utils/fund-stats.pipelines';
import {
  activeRounds,
  goalItemPrice,
  goalTarget,
  itemsAt,
  openingRound,
  toMillimes,
} from './utils/goal-pools.util';
import {
  PlatformTransaction,
  PlatformTransactionDocument,
} from '../payments/schemas/platform-transaction.schema';

import { appError } from '../common/errors';
interface AggregateCountResult {
  count: number;
}

/** A category snapshot as the fund reads it: the goal's price, and its round's total. */
interface SnapshotRow {
  category: DonationGoalCategory;
  itemPrice: number;
  targetCount: number;
  totalAmount: number;
}

/** Every ACTIVE pool: one per goal (`uniq_active_pool_per_goal`). */
const ACTIVE_POOL = { status: DonationPoolStatus.ACTIVE, isArchived: false } as const;

/** Newest first: the round, then the goal's place, then insertion. */
const NEWEST_POOL = { season: -1, goalIndex: -1, _id: -1 } as const;

/**
 * The most pools one credit funds. Admin prices can be as low as 0.1 x 1, so
 * one large credit could otherwise fund rounds without end inside a single
 * transaction. Past the cap the rest stays on the last pool credited, ACTIVE
 * over its target, and the next credit to that goal funds it.
 */
export const MAX_GOALS_FUNDED_PER_ROTATION = 20;

/**
 * `GET /donations/stats` is public and read on every home screen: its answer
 * is cached here, and every write that moves the fund invalidates the
 * namespace (`fundChanged`). The TTL only bounds a value stored by a read that
 * raced a write; a Redis failure answers from the database.
 */
export const DONATION_STATS_CACHE_NAMESPACE = 'donations:stats:';
export const DONATION_STATS_CACHE_TTL_SECONDS = 60;

/** Gifts the choice sweep allocates per read, and reads per run. */
export const CHOICE_SWEEP_BATCH = 100;
const CHOICE_SWEEP_MAX_BATCHES = 20;

/**
 * An update-pipeline expression: `field` plus `delta`, to the millime. Money is
 * added this way, never with `$inc`: float `$inc`s drift (0.4 + 0.4 + 0.4 is
 * 1.2000000000000002), and the pools must hold exactly what was given.
 */
const addMillimes = (field: string, delta: number) => ({
  $round: [{ $add: [{ $ifNull: [`$${field}`, 0] }, delta] }, 3],
});

/** An update-pipeline expression: `field` plus `delta` (a count). */
const addTo = (field: string, delta: number) => ({
  $add: [{ $ifNull: [`$${field}`, 0] }, delta],
});

/** Where a credit goes: the customer's goal, or the sequence rule (`autoGoalOf`). */
type AllocationRule =
  | { kind: DonationAllocation.CHOSEN; category: DonationGoalCategory }
  | { kind: DonationAllocation.AUTO };

const AUTO_RULE: AllocationRule = { kind: DonationAllocation.AUTO };

/** One pool a refund takes a gift's part back from; a legacy gift may not name its goal. */
interface ReversalEntry {
  poolId: Types.ObjectId;
  category?: DonationGoalCategory;
  amount: number;
}

/** Who a points gift counts as a contributor, and the goal they chose (none: AUTO). */
interface PointsGiftDonor {
  userId: Types.ObjectId;
  category?: DonationGoalCategory | undefined;
}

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
    @InjectModel(PoolContributor.name)
    private readonly poolContributorModel: Model<PoolContributorDocument>,
    private readonly cache: CacheService,
  ) {}

  /*
   * Five goals, all open at once (owner, 2026-12-11): one ACTIVE pool per
   * goal, each the goal's current round (`season`). A pool that reaches its
   * target is FUNDED at its target and the same transaction opens that goal's
   * next round with the rest. A gift waits PENDING for the customer's choice
   * for 24 hours; then, or for a points gift with no goal named, the sequence
   * rule (`autoGoalOf`) chooses. Every credit goes through `creditGoals`.
   *
   * Nothing creates a pool at boot or on a read: the write that needs a goal
   * with no ACTIVE pool opens it (`openGoalPool`), and
   * `uniq_active_pool_per_goal` decides a race between two such writes (the
   * loser's transaction retries into the winner's pool).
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
   * {@link inTransaction} for work that may open a goal's pool: a duplicate
   * key there means another writer opened it first (`uniq_active_pool_per_goal`),
   * the losing writer's normal path, so the work runs once more and finds it.
   */
  private async inPoolTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    try {
      const result = await this.inTransaction(work);
      return result;
    } catch (error) {
      if (!isDuplicateKeyError(error)) {
        throw error;
      }
      const retried = await this.inTransaction(work);
      return retried;
    }
  }

  /**
   * Each goal's current round, read only: its ACTIVE pool's, or for a goal
   * with none the round its opener would give it ({@link openingRound}).
   */
  private async plannedRounds(session?: ClientSession): Promise<Map<DonationGoalCategory, number>> {
    const active = await this.donationPoolModel
      .find(ACTIVE_POOL)
      .select('activeGoalCategory season')
      .session(session ?? null)
      .lean();
    const rounds = await this.roundsOf(active, session);
    return rounds;
  }

  /** {@link plannedRounds} from the ACTIVE pools already read. */
  private async roundsOf(
    active: ReadonlyArray<{ activeGoalCategory: DonationGoalCategory; season?: number | null }>,
    session?: ClientSession,
  ): Promise<Map<DonationGoalCategory, number>> {
    const rounds = activeRounds(active);
    for (const category of GOAL_SEQUENCE) {
      if (!rounds.has(category)) {
        rounds.set(category, openingRound(await this.newestPoolOf(category, session)));
      }
    }
    return rounds;
  }

  /** The goal an AUTO credit goes to now (never null: `plannedRounds` covers the sequence). */
  private async autoGoal(session?: ClientSession): Promise<DonationGoalCategory> {
    const category = autoGoalOf(await this.plannedRounds(session));
    return category ?? (GOAL_SEQUENCE[0] as DonationGoalCategory);
  }

  private async newestPoolOf(
    category: DonationGoalCategory,
    session?: ClientSession,
  ): Promise<{ season?: number; cause?: string } | null> {
    const newest = await this.donationPoolModel
      .findOne({ activeGoalCategory: category })
      .sort(NEWEST_POOL)
      .select('season cause')
      .session(session ?? null)
      .lean();
    return newest;
  }

  /** The goal's ACTIVE pool inside `session`, opening its next round when it has none. */
  private async activePoolOf(
    category: DonationGoalCategory,
    session: ClientSession,
  ): Promise<DonationPoolDocument> {
    const active = await this.donationPoolModel
      .findOne({ ...ACTIVE_POOL, activeGoalCategory: category })
      .session(session);
    if (active) {
      return active;
    }
    const opened = await this.openGoalPool(category, 0, session);
    return opened;
  }

  /**
   * Saves the goal's ACTIVE pool holding `opening` (a funded round's rest),
   * inside `session`, at `round` (default: the one after the goal's newest
   * pool). Every opening first creates any missing category snapshot (the
   * readers expect all five), and sets the goal's snapshot
   * to the new round's progress: a snapshot follows its goal's current round.
   */
  private async openGoalPool(
    category: DonationGoalCategory,
    opening: number,
    session: ClientSession,
    placement: { round?: number; cause?: string | undefined } = {},
  ): Promise<DonationPoolDocument> {
    await this.seedCategorySnapshots(session);
    let { round, cause } = placement;
    if (round === undefined) {
      const newest = await this.newestPoolOf(category, session);
      round = openingRound(newest);
      cause = cause ?? newest?.cause;
    }
    const targetAmount = await this.targetOf(category, session);
    await this.snapshotModel.updateOne(
      { category },
      { $set: { totalAmount: opening, totalItems: this.calculateMealCount(opening) } },
      { session },
    );
    const pool = new this.donationPoolModel({
      activeGoalCategory: category,
      season: round,
      goalIndex: getGoalIndex(category),
      completedGoals: [],
      currentAmount: opening,
      targetAmount,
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
    this.logger.log(`Donation pool opened: ${category}, round ${round}`);
    return pool;
  }

  /** A goal's target from its snapshot price; refused when it is not positive. */
  private async targetOf(category: DonationGoalCategory, session: ClientSession): Promise<number> {
    const stored = await this.snapshotModel
      .findOne({ category })
      .select('itemPrice targetCount')
      .session(session)
      .lean();
    const target = goalTarget(category, stored);
    if (target === null) {
      this.logger.error(
        `Donation goal ${category} has no usable price (itemPrice ${String(stored?.itemPrice)}, targetCount ${String(stored?.targetCount)}); its pool is not opened`,
      );
      throw new InternalServerErrorException(appError('DONATION_FAILED'));
    }
    return target;
  }

  /**
   * Funds an ACTIVE pool holding `holding` (at or over its target): FUNDED at
   * exactly its target, and the goal's next round opened with the rest, in
   * `session`. Returns the opened pool.
   */
  private async fundPool(
    pool: DonationPoolDocument,
    holding: number,
    session: ClientSession,
  ): Promise<DonationPoolDocument> {
    const rest = toMillimes(Math.max(holding - pool.targetAmount, 0));
    await this.donationPoolModel.updateOne(
      { _id: pool._id, status: DonationPoolStatus.ACTIVE },
      { $set: { status: DonationPoolStatus.FUNDED, currentAmount: pool.targetAmount } },
      { session },
    );
    const round = (pool.season ?? 1) + 1;
    this.logger.log(
      `Goal funded: ${pool.activeGoalCategory} round ${pool.season ?? 1}; round ${round} opens with ${rest} TND`,
    );
    const next = await this.openGoalPool(pool.activeGoalCategory, rest, session, {
      round,
      cause: pool.cause,
    });
    return next;
  }

  /**
   * Counts `userId` among the pool's contributors, once: an upsert on
   * PoolContributor {poolId, userId} (an upsert, never an insert that could
   * fail E11000 and abort the transaction); a new row adds one to the pool's
   * `contributorCount`. Two transactions upserting the same pair conflict and
   * one retries, so it is counted once.
   */
  private async countContributor(
    poolId: Types.ObjectId,
    userId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const result = await this.poolContributorModel.updateOne(
      { poolId, userId },
      { $setOnInsert: { poolId, userId } },
      { upsert: true, session },
    );
    if (result.upsertedCount === 1) {
      await this.donationPoolModel.updateOne(
        { _id: poolId },
        { $inc: { contributorCount: 1 } },
        { session },
      );
    }
  }

  /**
   * The reverse of {@link countContributor}, inside `session`: `userId` is no
   * longer among the pool's contributors when no other live gift of theirs
   * reached it (its `allocations`, or the one pool of a gift allocated before
   * the choice existed). Their row goes and the pool's `contributorCount`
   * drops by one, never below zero.
   */
  private async uncountContributor(
    poolId: Types.ObjectId,
    userId: Types.ObjectId,
    refunded: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    // A closed account's gifts are its own too: `includeDeleted`, but never
    // a refunded one.
    const stillGives = await this.userDonationModel
      .exists({
        userId,
        _id: { $ne: refunded },
        reversedAt: null,
        $or: [{ 'allocations.poolId': poolId }, { donationPoolId: poolId }],
      })
      .setOptions({ includeDeleted: true })
      .session(session);
    if (stillGives) {
      return;
    }
    const removed = await this.poolContributorModel.deleteOne({ poolId, userId }, { session });
    if (removed.deletedCount === 1) {
      await this.donationPoolModel.updateOne(
        { _id: poolId, contributorCount: { $gt: 0 } },
        { $inc: { contributorCount: -1 } },
        { session },
      );
    }
  }

  /** The cached `GET /donations/stats` answer is retired: the fund moved. Never throws. */
  private async fundChanged(): Promise<void> {
    await this.cache.invalidateNamespace(DONATION_STATS_CACHE_NAMESPACE);
  }

  /**
   * The one credit loop every credit goes through, inside `session`: `amount`
   * to the goal the rule names (CHOSEN: the customer's; AUTO:
   * {@link autoGoalOf}). A pool that reaches its target is funded and its
   * goal's next round opened with nothing; what is left of the gift then
   * goes on, CHOSEN to that next round, AUTO by the rule again. A pool found
   * already at or over its target (an admin's lower price, or a credit past
   * the cap) is funded first. At most {@link MAX_GOALS_FUNDED_PER_ROTATION}
   * pools are funded; past it the rest stays on the last pool credited.
   *
   * Each pool credited counts the contributor once, and its goal's category
   * snapshot moves with it.
   *
   * @returns every pool credited and how much, in order.
   */
  private async creditGoals(
    amount: number,
    rule: AllocationRule,
    contributor: Types.ObjectId,
    session: ClientSession,
  ): Promise<DonationAllocationEntry[]> {
    const entries: DonationAllocationEntry[] = [];
    let remaining = toMillimes(amount);
    let funded = 0;
    while (remaining > 0) {
      const category =
        rule.kind === DonationAllocation.CHOSEN ? rule.category : await this.autoGoal(session);
      const pool = await this.activePoolOf(category, session);
      const room = toMillimes(pool.targetAmount - pool.currentAmount);
      const capped = funded >= MAX_GOALS_FUNDED_PER_ROTATION;
      const part = capped ? remaining : Math.min(remaining, Math.max(room, 0));
      if (part > 0) {
        await this.creditPool(pool, part, contributor, session);
        const last = entries[entries.length - 1];
        if (last?.poolId.equals(pool._id as Types.ObjectId)) {
          last.amount = toMillimes(last.amount + part);
        } else {
          entries.push({ poolId: pool._id as Types.ObjectId, category, amount: part });
        }
        remaining = toMillimes(remaining - part);
      }
      if (capped) {
        break;
      }
      if (part >= room) {
        // At its target now (or already over it): funded, its next round opened.
        await this.fundPool(pool, toMillimes(pool.currentAmount + part), session);
        funded += 1;
      }
    }
    return entries;
  }

  /** `part` onto an ACTIVE pool, its goal's snapshot and its contributors, in `session`. */
  private async creditPool(
    pool: DonationPoolDocument,
    part: number,
    contributor: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const meals = this.calculateMealCount(part);
    const credited = await this.donationPoolModel.updateOne(
      { _id: pool._id, status: DonationPoolStatus.ACTIVE },
      [
        {
          $set: {
            currentAmount: addMillimes('currentAmount', part),
            mealCount: addTo('mealCount', meals),
          },
        },
      ],
      { session },
    );
    if (credited.modifiedCount !== 1) {
      // Unreachable: the pool was read ACTIVE in this transaction, and a
      // concurrent change to it aborts the transaction before this line.
      throw new InternalServerErrorException(appError('DONATION_FAILED'));
    }
    // An upsert: a goal whose snapshot is missing (its pool stored by hand)
    // gets one at its default price, holding this credit.
    const defaults = DEFAULT_CATEGORY_PRICES[pool.activeGoalCategory];
    await this.snapshotModel.updateOne(
      { category: pool.activeGoalCategory },
      [
        {
          $set: {
            totalAmount: addMillimes('totalAmount', part),
            totalItems: addTo('totalItems', meals),
            percent: { $ifNull: ['$percent', 0] },
            itemPrice: { $ifNull: ['$itemPrice', defaults.itemPrice] },
            targetCount: { $ifNull: ['$targetCount', defaults.targetCount] },
            targetAmount: {
              $ifNull: ['$targetAmount', defaults.itemPrice * defaults.targetCount],
            },
          },
        },
      ],
      { session, upsert: true },
    );
    await this.countContributor(pool._id as Types.ObjectId, contributor, session);
  }

  /**
   * Allocates one PENDING gift by `rule`, inside `session`: the
   * compare-and-set on `allocation: PENDING` (and not reversed) is what makes
   * a choice final and safe against the sweep - two allocations of one gift
   * write the same document, so one transaction retries and finds it
   * allocated. Soft-deleted gifts are allocated too (a closed account's).
   *
   * @returns false when the gift was no longer PENDING.
   */
  private async allocateGift(
    donationId: Types.ObjectId,
    rule: AllocationRule,
    session: ClientSession,
  ): Promise<boolean> {
    const gift = await this.userDonationModel
      .findOneAndUpdate(
        { _id: donationId, allocation: DonationAllocation.PENDING, reversedAt: null },
        { $set: { allocation: rule.kind, allocatedAt: new Date() } },
        { new: true, session },
      )
      .setOptions({ includeDeleted: true });
    if (!gift) {
      return false;
    }
    const entries = await this.creditGoals(gift.amount, rule, gift.userId, session);
    const first = entries[0];
    await this.userDonationModel
      .updateOne(
        { _id: gift._id },
        {
          $set: {
            allocations: entries,
            ...(first
              ? { donationPoolId: first.poolId, goalCategoryAtContribution: first.category }
              : {}),
          },
        },
        { session },
      )
      .setOptions({ includeDeleted: true });
    return true;
  }

  /**
   * Create a donation record for a user's order.
   *
   * Synchronous critical path, kept minimal on purpose:
   *   1. Idempotency check (orderId unique index is the hard guard)
   *   2. One transaction: the UserDonation, PENDING until the customer
   *      chooses its goal (or the sweep allocates it after 24 h), and TFTW's
   *      pledge. No pool is credited here.
   *   3. The badge job is queued. A failed enqueue is logged and never turns
   *      a recorded gift into DONATION_FAILED; a replay queues it again under
   *      the same job id, which Bull keeps once.
   */
  async createDonation(input: CreateDonationInput): Promise<UserDonationDocument> {
    try {
      // `includeDeleted` so a reversed contribution also counts as "already
      // done": a redelivered order.completed must not re-donate a refunded sale.
      const existingDonation = await this.userDonationModel
        .findOne({ orderId: input.orderId })
        .setOptions({ includeDeleted: true });
      if (existingDonation) {
        this.logger.warn(`Donation already exists for order ${input.orderId}`);
        if (!existingDonation.reversedAt && !existingDonation.isDeleted) {
          await this.enqueueBadges(existingDonation);
        }
        return existingDonation;
      }

      const normalizedCurrency = input.currency?.trim();
      const donationId = new Types.ObjectId();
      const choiceDeadline = new Date(
        this.completionTime(input.completedAt).getTime() + DONATION_CHOICE_WINDOW_MS,
      );

      /*
       * The gift and TFTW's pledge move together or not at all. The pool is
       * credited later, when the gift is allocated (the choice or the sweep).
       */
      const donation = await this.inTransaction(async session => {
        // Built inside the attempt: a retried transaction saves a new
        // document, never one Mongoose thinks is already stored.
        const contribution = new this.userDonationModel({
          _id: donationId,
          userId: input.userId,
          orderId: input.orderId,
          merchantId: input.merchantId,
          ...(input.establishmentId ? { establishmentId: input.establishmentId } : {}),
          allocation: DonationAllocation.PENDING,
          choiceDeadline,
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
        return contribution;
      });

      await this.enqueueBadges(donation);
      // The money waiting for its goal grew.
      await this.fundChanged();

      this.logger.log(
        `Donation created: ${input.amount} TND by user ${input.userId} for order ${input.orderId}, goal to choose by ${choiceDeadline.toISOString()}`,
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

  /** The order's completion time; now when it is missing or unreadable. */
  private completionTime(completedAt: Date | string | undefined): Date {
    const parsed = completedAt === undefined ? Number.NaN : new Date(completedAt).getTime();
    return Number.isFinite(parsed) ? new Date(parsed) : new Date();
  }

  /**
   * Queues the badge job of a recorded gift, once per gift (the job id is the
   * gift's). Logged, never thrown: the gift is recorded either way.
   */
  private async enqueueBadges(donation: UserDonationDocument): Promise<void> {
    const donationId = (donation._id as Types.ObjectId).toString();
    try {
      await this.donationsQueue.add(
        'post-donation',
        { userId: donation.userId.toString(), donationId },
        { jobId: `post-donation-${donationId}` },
      );
    } catch (error) {
      this.logger.error(
        `Badge job for donation ${donationId} was not queued; a replay of its order queues it`,
        error,
      );
    }
  }

  /**
   * TFTW's ledger entry for a charity pledge: the gift's amount. An order paid
   * online before revenue moved to completion already has its DONATION row
   * from payment time; booking another would pledge twice.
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
   * The caller's gifts waiting for their goal: how many, how much, the
   * earliest deadline, and where they would go if nobody chooses. Read only.
   */
  async getPendingDonations(userId: Types.ObjectId): Promise<PendingDonationsResponseDto> {
    const [pending, autoGoalCategory] = await Promise.all([
      this.userDonationModel
        .find({ userId, allocation: DonationAllocation.PENDING })
        .select('amount choiceDeadline')
        .lean(),
      this.autoGoal(),
    ]);
    const deadlines = pending.flatMap(gift =>
      gift.choiceDeadline ? [gift.choiceDeadline.getTime()] : [],
    );
    return {
      count: pending.length,
      amount: toMillimes(pending.reduce((sum, gift) => sum + gift.amount, 0)),
      currency: DEFAULT_CURRENCY,
      earliestDeadline:
        deadlines.length > 0 ? new Date(Math.min(...deadlines)).toISOString() : null,
      autoGoalCategory,
    };
  }

  /**
   * The customer's choice: every PENDING gift of theirs goes to `category`,
   * in one transaction (owner, 2026-12-11: one choice covers every gift
   * waiting, and it is final). Each gift is claimed by compare-and-set, so a
   * gift the sweep allocated meanwhile is not allocated twice.
   *
   * @throws ConflictException DONATION_NOTHING_PENDING when no gift waits.
   */
  async chooseGoal(
    userId: Types.ObjectId,
    category: DonationGoalCategory,
  ): Promise<DonationChoiceResponseDto> {
    const rule: AllocationRule = { kind: DonationAllocation.CHOSEN, category };
    const chosen = await this.inPoolTransaction(async session => {
      const pending = await this.userDonationModel
        .find({ userId, allocation: DonationAllocation.PENDING })
        .select('_id amount')
        .session(session)
        .lean();
      let count = 0;
      let amount = 0;
      for (const gift of pending) {
        if (await this.allocateGift(gift._id as Types.ObjectId, rule, session)) {
          count += 1;
          amount += gift.amount;
        }
      }
      return { count, amount: toMillimes(amount) };
    });
    if (chosen.count === 0) {
      throw new ConflictException(appError('DONATION_NOTHING_PENDING'));
    }
    await this.fundChanged();
    this.logger.log(
      `User ${userId.toString()} chose ${category} for ${chosen.count} gift(s), ${chosen.amount} TND`,
    );
    return { ...chosen, currency: DEFAULT_CURRENCY, category };
  }

  /**
   * Allocates AUTO every PENDING gift of a user, now: an account being
   * closed does not wait for its gifts' deadlines. One transaction.
   *
   * @returns how many gifts were allocated.
   */
  async allocatePendingForUser(userId: Types.ObjectId): Promise<number> {
    const allocated = await this.inPoolTransaction(async session => {
      const pending = await this.userDonationModel
        .find({ userId, allocation: DonationAllocation.PENDING })
        .select('_id')
        .session(session)
        .lean();
      let count = 0;
      for (const gift of pending) {
        if (await this.allocateGift(gift._id as Types.ObjectId, AUTO_RULE, session)) {
          count += 1;
        }
      }
      return count;
    });
    if (allocated > 0) {
      await this.fundChanged();
    }
    return allocated;
  }

  /**
   * Every 5 minutes: the gifts whose 24 hours to choose have passed are
   * allocated AUTO. The deadline lives in MongoDB, so a restart loses nothing.
   */
  @Cron(CronSchedule.DONATION_CHOICE_SWEEP)
  async allocateExpiredChoices(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.DONATION_CHOICE_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        await this.runChoiceSweep();
      },
    );
  }

  /**
   * One sweep: PENDING gifts past their deadline (a closed account's too,
   * never a reversed one), oldest first, in batches of
   * {@link CHOICE_SWEEP_BATCH}, each gift in its own transaction. A gift that
   * fails is logged and left for the next run.
   *
   * @returns how many gifts it allocated.
   */
  async runChoiceSweep(now: Date = new Date()): Promise<number> {
    let allocated = 0;
    const failed: Types.ObjectId[] = [];
    for (let batch = 0; batch < CHOICE_SWEEP_MAX_BATCHES; batch++) {
      const due = await this.userDonationModel
        .find({
          allocation: DonationAllocation.PENDING,
          choiceDeadline: { $lte: now },
          reversedAt: null,
          ...(failed.length > 0 ? { _id: { $nin: failed } } : {}),
        })
        .setOptions({ includeDeleted: true })
        .sort({ choiceDeadline: 1 })
        .limit(CHOICE_SWEEP_BATCH)
        .select('_id')
        .lean();
      for (const gift of due) {
        const id = gift._id as Types.ObjectId;
        try {
          const done = await this.inPoolTransaction(async session => {
            const ok = await this.allocateGift(id, AUTO_RULE, session);
            return ok;
          });
          allocated += done ? 1 : 0;
        } catch (error) {
          failed.push(id);
          this.logger.error(
            `Gift ${id.toString()} was not allocated; the next sweep retries`,
            error,
          );
        }
      }
      if (due.length < CHOICE_SWEEP_BATCH) {
        break;
      }
    }
    if (allocated > 0) {
      await this.fundChanged();
      this.logger.log(`Choice sweep: ${allocated} gift(s) allocated by the sequence rule`);
    }
    return allocated;
  }

  /**
   * Reverses the charity contribution of a refunded order. Idempotent: the
   * `reversedAt: null` claim lets exactly one call through.
   *
   * A gift still waiting for its goal was in no pool: NOT_ALLOCATED, and the
   * pledge goes. An allocated gift is reversed pool by pool
   * (`allocations`, or `donationPoolId` for a gift allocated before the
   * choice existed): a pool still being funded gives its part back; a funded
   * one cannot be un-funded, so the charity keeps that part and TFTW pays for
   * it (ABSORBED_BY_PLATFORM when any part is). Either way the contribution
   * stops counting as the customer's, and the ledger ends at what the charity
   * actually keeps.
   *
   * @returns what happened, or NONE when the order has no live contribution.
   */
  async reverseForOrder(
    orderId: Types.ObjectId,
    reason: string,
  ): Promise<DonationReversalOutcome | 'NONE'> {
    let outcome: DonationReversalOutcome | 'NONE' = 'NONE';
    await this.inTransaction(async session => {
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

      const entries = this.allocationsOf(donation);
      let kept = 0;
      if (entries.length === 0) {
        outcome = 'NOT_ALLOCATED';
      } else {
        for (const entry of entries) {
          kept += (await this.takeBack(entry, session)) ? 0 : entry.amount;
        }
        kept = toMillimes(kept);
        // Funded or not, the gift no longer counts as the customer's there.
        const pools = new Map(entries.map(entry => [entry.poolId.toHexString(), entry.poolId]));
        for (const poolId of pools.values()) {
          await this.uncountContributor(
            poolId,
            donation.userId,
            donation._id as Types.ObjectId,
            session,
          );
        }
        outcome = kept > 0 ? 'ABSORBED_BY_PLATFORM' : 'POOL_REDUCED';
      }

      await this.userDonationModel
        .updateOne({ _id: donation._id }, { $set: { reversalOutcome: outcome } }, { session })
        .setOptions({ includeDeleted: true });

      const adjustment = toMillimes(kept - (await this.netPledged(orderId, session)));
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
                outcome === 'ABSORBED_BY_PLATFORM'
                  ? `Order refunded after its goal was funded; TFTW absorbs it: ${reason}`
                  : `Order refunded: ${reason}`,
            },
          ],
          { session },
        );
      }
    });

    if (outcome !== 'NONE') {
      await this.fundChanged();
      this.logger.log(`Donation for order ${orderId.toString()} reversed: ${outcome}`);
    }
    return outcome;
  }

  /**
   * The pools a gift credited: its `allocations`, or, for a gift allocated
   * before the choice existed, its single `donationPoolId` (whose goal is read
   * back from the pool when the gift never named it). None while PENDING.
   */
  private allocationsOf(donation: UserDonationDocument): ReversalEntry[] {
    if (donation.allocation === DonationAllocation.PENDING) {
      return [];
    }
    if (donation.allocations && donation.allocations.length > 0) {
      return donation.allocations;
    }
    if (donation.donationPoolId) {
      return [
        {
          poolId: donation.donationPoolId,
          ...(donation.goalCategoryAtContribution
            ? { category: donation.goalCategoryAtContribution }
            : {}),
          amount: donation.amount,
        },
      ];
    }
    return [];
  }

  /**
   * Takes one allocation back out of its pool while the pool is ACTIVE and
   * holds enough, with its goal's snapshot. False: the pool was funded (or
   * no longer holds it), so the charity keeps that part.
   */
  private async takeBack(entry: ReversalEntry, session: ClientSession): Promise<boolean> {
    const meals = this.calculateMealCount(entry.amount);
    const pool = await this.donationPoolModel.findOneAndUpdate(
      {
        _id: entry.poolId,
        status: DonationPoolStatus.ACTIVE,
        currentAmount: { $gte: entry.amount },
      },
      [
        {
          $set: {
            currentAmount: addMillimes('currentAmount', -entry.amount),
            mealCount: addTo('mealCount', -meals),
          },
        },
      ],
      { session },
    );
    if (!pool) {
      return false;
    }
    await this.snapshotModel.updateOne(
      { category: entry.category ?? pool.activeGoalCategory },
      [
        {
          $set: {
            totalAmount: addMillimes('totalAmount', -entry.amount),
            totalItems: addTo('totalItems', -meals),
          },
        },
      ],
      { session },
    );
    return true;
  }

  /**
   * A loyalty points donation, in one transaction: `debit` takes the points
   * (LoyaltyService's write, joining `session`), the goal the donor chose is
   * credited (none chosen: the sequence rule, as an old app sends), the donor
   * counts among its contributors, and TFTW books the pledge, which it funds:
   * points are TFTW's to pay. Nothing moves when `debit` answers null (too
   * few points at write time) or when any write fails.
   *
   * @returns what `debit` answered.
   */
  async donateFromPoints<T>(
    amount: number,
    debit: (session: ClientSession) => Promise<T | null>,
    donor: PointsGiftDonor,
  ): Promise<T | null> {
    const rule: AllocationRule = donor.category
      ? { kind: DonationAllocation.CHOSEN, category: donor.category }
      : AUTO_RULE;
    const debited = await this.inPoolTransaction(async session => {
      const answer = await debit(session);
      if (answer === null) {
        return null;
      }
      await this.creditGoals(amount, rule, donor.userId, session);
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
      return answer;
    });
    if (debited !== null) {
      await this.fundChanged();
    }
    return debited;
  }

  /**
   * The five goals, read only (owner, 2026-11-14: a GET never creates a
   * record): what `GET /admin/donations/pool` answers.
   */
  async getGoalsOverview(): Promise<DonationGoalsOverviewDto> {
    const read = await this.readGoals();
    return read.overview;
  }

  /**
   * What `GET /donations/stats` answers, read only: the five goals, then the
   * single-pool fields the app versions already installed read, from the
   * ACTIVE pool of the goal an AUTO gift would go to now. Null while no pool
   * is shown (no ACTIVE pool, and no round the old season stop left waiting
   * as SEASON_COMPLETE): the contract those versions know.
   */
  async findCurrentStats(): Promise<DonationStatsResponseDto | null> {
    // Wrapped: the cache reads a stored null as a miss, and "no pool shown"
    // is an answer to cache like any other.
    const entry = await this.cache.getOrSetInNamespace(
      DONATION_STATS_CACHE_NAMESPACE,
      'current',
      async () => {
        const stats = await this.readCurrentStats();
        return { stats };
      },
      DONATION_STATS_CACHE_TTL_SECONDS,
    );
    return entry.stats;
  }

  /** {@link findCurrentStats} from the database. */
  private async readCurrentStats(): Promise<DonationStatsResponseDto | null> {
    const { overview, active, snapshots } = await this.readGoals();
    // The rule over the goals that have an ACTIVE pool: the AUTO goal itself
    // whenever it has one (a goal with none only lowers the AUTO round to its
    // own, so it is then the AUTO goal), else the next open goal by the rule.
    const shownGoal = autoGoalOf(activeRounds(active));
    const shown =
      active.find(pool => pool.activeGoalCategory === shownGoal) ?? (await this.findWaitingRound());
    return shown ? { ...overview, ...this.legacyStats(shown, snapshots) } : null;
  }

  /**
   * Everything the two fund reads show, in one round of reads: the ACTIVE
   * pools (one per goal), the category snapshots (each goal's price), each
   * goal's pool totals, the money still waiting for its goal, and the
   * contributors of all time.
   */
  private async readGoals(): Promise<{
    overview: DonationGoalsOverviewDto;
    active: DonationPoolDocument[];
    snapshots: SnapshotRow[];
  }> {
    const [active, snapshots, totals, pendingAmount, totalContributors] = await Promise.all([
      this.donationPoolModel.find(ACTIVE_POOL),
      this.snapshotModel.find().lean<SnapshotRow[]>(),
      this.poolTotalsByGoal(),
      this.pendingTotal(),
      this.countContributorsAllTime(),
    ]);
    const rounds = await this.roundsOf(active);
    const autoGoalCategory = autoGoalOf(rounds) ?? (GOAL_SEQUENCE[0] as DonationGoalCategory);
    const goals = GOAL_SEQUENCE.map(category =>
      this.goalProgress(
        category,
        active.find(pool => pool.activeGoalCategory === category) ?? null,
        // `roundsOf` covers the sequence: the fallback is never used.
        rounds.get(category) ?? 1,
        snapshots.find(snapshot => snapshot.category === category) ?? null,
        totals.get(category)?.completed ?? 0,
      ),
    );
    let given = 0;
    for (const row of totals.values()) {
      given += row.total;
    }
    return {
      overview: {
        goals,
        pendingAmount,
        autoGoalCategory,
        totalGivenToGoals: toMillimes(given),
        totalContributors,
        currency: DEFAULT_CURRENCY,
      },
      active,
      snapshots,
    };
  }

  /**
   * One goal's current round: its ACTIVE pool, or, for a goal with none (a
   * read never opens one), the round its first gift would open, empty, at the
   * target its price gives.
   */
  private goalProgress(
    category: DonationGoalCategory,
    pool: DonationPoolDocument | null,
    round: number,
    snapshot: SnapshotRow | null,
    roundsCompleted: number,
  ): DonationGoalProgressDto {
    const itemPrice = goalItemPrice(category, snapshot);
    const targetCount = snapshot?.targetCount ?? DEFAULT_CATEGORY_PRICES[category].targetCount;
    const currentAmount = toMillimes(pool?.currentAmount ?? 0);
    const targetAmount = pool ? pool.targetAmount : (goalTarget(category, snapshot) ?? 0);
    return {
      category,
      round,
      currentAmount,
      targetAmount,
      itemPrice,
      targetCount,
      itemsFunded: itemsAt(currentAmount, itemPrice),
      percent:
        targetAmount > 0
          ? parseFloat(Math.min((currentAmount / targetAmount) * 100, 100).toFixed(2))
          : 0,
      contributorCount: pool?.contributorCount ?? 0,
      roundsCompleted,
    };
  }

  /**
   * Per goal, what every pool of it holds (all time: funded, archived and
   * open rounds, refunds already taken out) and how many of its rounds
   * reached their target. A round the old restart archived half-way holds
   * money given but was never completed.
   */
  private async poolTotalsByGoal(): Promise<
    Map<DonationGoalCategory, { total: number; completed: number }>
  > {
    const rows = await this.donationPoolModel.aggregate<{
      _id: DonationGoalCategory;
      total: number;
      completed: number;
    }>([
      {
        $group: {
          _id: '$activeGoalCategory',
          total: { $sum: '$currentAmount' },
          completed: {
            $sum: {
              $cond: [
                {
                  $and: [
                    { $ne: ['$status', DonationPoolStatus.ACTIVE] },
                    { $gt: ['$targetAmount', 0] },
                    { $gte: ['$currentAmount', '$targetAmount'] },
                  ],
                },
                1,
                0,
              ],
            },
          },
        },
      },
    ]);
    return new Map(rows.map(row => [row._id, { total: row.total, completed: row.completed }]));
  }

  /** TND of the order gifts still waiting for their goal ({@link PENDING_TOTAL_PIPELINE}). */
  private async pendingTotal(): Promise<number> {
    const [row] = await this.userDonationModel.aggregate<{ total: number }>(PENDING_TOTAL_PIPELINE);
    return toMillimes(row?.total ?? 0);
  }

  /**
   * Customers who gave to a goal, all time, each once: the contributor rows
   * ({@link CONTRIBUTORS_ALL_TIME_PIPELINE}). Every allocation writes its row
   * in its own transaction, a refund removes the row of the customer's last
   * gift in that pool, and migration 20261212-01 wrote the rows of the gifts
   * allocated before (when a failed badge job could leave none).
   */
  private async countContributorsAllTime(): Promise<number> {
    const [row] = await this.poolContributorModel.aggregate<{ count: number }>(
      CONTRIBUTORS_ALL_TIME_PIPELINE,
    );
    return row?.count ?? 0;
  }

  /** The newest round the old season stop left waiting (SEASON_COMPLETE), if any. */
  private async findWaitingRound(): Promise<DonationPoolDocument | null> {
    const waiting = await this.donationPoolModel
      .findOne({ status: DonationPoolStatus.SEASON_COMPLETE, isArchived: false })
      .sort({ season: -1 });
    return waiting;
  }

  /** The single-pool fields of `GET /donations/stats`, from `pool`. */
  private legacyStats(
    pool: DonationPoolDocument,
    snapshots: SnapshotRow[],
  ): Omit<DonationStatsResponseDto, keyof DonationGoalsOverviewDto> {
    return {
      totalDonations: parseFloat(pool.currentAmount.toFixed(2)),
      targetAmount: pool.targetAmount,
      mealCount: this.calculateMealCount(pool.currentAmount),
      contributorCount: pool.contributorCount,
      progressPercentage: parseFloat(((pool.currentAmount / pool.targetAmount) * 100).toFixed(2)),
      status: pool.status,
      cause: pool.cause,
      activeGoalCategory: pool.activeGoalCategory,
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
   * Admin: each goal's item price and count, in one transaction (owner,
   * 2026-12-11: five goals open at once, so the settings are per goal). The
   * goal's current round takes the new target at once (a goal with no ACTIVE
   * pool opens one at it); a round whose balance already reaches it is funded
   * and the next round opens with the rest, at most
   * {@link MAX_GOALS_FUNDED_PER_ROTATION} rounds (past the cap the rest stays
   * on the last, ACTIVE over its target, and the next credit to the goal
   * funds it). A failure changes nothing: no price, no target, no funding.
   *
   * @returns the five goals as they stand after the write.
   */
  async updateGoalSettings(
    pricing: ReadonlyArray<{
      category: DonationGoalCategory;
      itemPrice: number;
      targetCount: number;
    }>,
  ): Promise<DonationGoalsOverviewDto> {
    await this.inPoolTransaction(async session => {
      // A missing snapshot is created first, at its default price: every
      // reader expects the five.
      await this.seedCategorySnapshots(session);
      for (const setting of pricing) {
        await this.applyGoalSetting(setting, session);
      }
    });
    await this.fundChanged();
    const overview = await this.getGoalsOverview();
    return overview;
  }

  /** {@link updateGoalSettings} for one goal, inside `session`. */
  private async applyGoalSetting(
    setting: { category: DonationGoalCategory; itemPrice: number; targetCount: number },
    session: ClientSession,
  ): Promise<void> {
    const { category, itemPrice, targetCount } = setting;
    const targetAmount = toMillimes(itemPrice * targetCount);
    await this.snapshotModel.updateOne(
      { category },
      { $set: { itemPrice, targetCount, targetAmount } },
      { session },
    );
    // A goal with no ACTIVE pool opens one at the price written above.
    let pool = await this.activePoolOf(category, session);
    await this.donationPoolModel.updateOne(
      { _id: pool._id, ...ACTIVE_POOL },
      { $set: { targetAmount } },
      { session },
    );
    pool.targetAmount = targetAmount;
    for (
      let funded = 0;
      pool.currentAmount >= pool.targetAmount && funded < MAX_GOALS_FUNDED_PER_ROTATION;
      funded++
    ) {
      pool = await this.fundPool(pool, pool.currentAmount, session);
    }
  }

  /**
   * Admin: every goal's past rounds (every pool not ACTIVE), goals in
   * sequence order and only those with one, rounds newest first.
   */
  async getDonationHistory(): Promise<DonationGoalHistoryDto[]> {
    const pools = await this.donationPoolModel
      .find({ status: { $ne: DonationPoolStatus.ACTIVE } })
      .sort({ season: -1 })
      .select(
        'activeGoalCategory season status currentAmount targetAmount contributorCount startDate archivedAt',
      )
      .lean();
    return GOAL_SEQUENCE.flatMap(category => {
      const rounds = pools
        .filter(pool => pool.activeGoalCategory === category)
        .map(pool => ({
          poolId: String(pool._id),
          round: pool.season ?? 1,
          status: pool.status,
          currentAmount: pool.currentAmount,
          targetAmount: pool.targetAmount,
          contributorCount: pool.contributorCount ?? 0,
          startDate: pool.startDate.toISOString(),
          archivedAt: pool.archivedAt ? pool.archivedAt.toISOString() : null,
        }));
      return rounds.length > 0 ? [{ category, rounds }] : [];
    });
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
