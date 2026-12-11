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
import { CronLockService } from '../common/services/cron-lock.service';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import { Queue } from 'bull';
import { ClientSession, Model, Types } from 'mongoose';

import { DEFAULT_CURRENCY, DonationGoalCategory } from '@foodwaste/shared';

import { DonationStatsResponseDto, UserDonationStatsResponseDto } from './dto/donation-stats.dto';
import type {
  DonationChoiceResponseDto,
  PendingDonationsResponseDto,
} from './dto/donation-choice.dto';
import type { PostDonationJobData } from './processors/donation.processor';

import { GOAL_SEQUENCE, autoGoalOf, getGoalIndex } from './constants/goal-sequence.constant';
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
import { goalTarget, openingRound, toMillimes } from './utils/goal-pools.util';
import {
  PlatformTransaction,
  PlatformTransactionDocument,
} from '../payments/schemas/platform-transaction.schema';

import { appError } from '../common/errors';
interface AggregateCountResult {
  count: number;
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
    const rounds = new Map<DonationGoalCategory, number>(
      active.map(pool => [pool.activeGoalCategory, pool.season ?? 1]),
    );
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
    return debited;
  }

  /**
   * The pool the legacy single-pool fields describe, opening it when its goal
   * has none: the ACTIVE pool of the goal an AUTO gift would go to now. Only
   * for the admin's writes and their answers; a GET reads
   * {@link findShownPool}.
   */
  private async getActivePool(): Promise<DonationPoolDocument> {
    const pool = await this.inPoolTransaction(async session => {
      const active = await this.activePoolOf(await this.autoGoal(session), session);
      return active;
    });
    return pool;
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
   * With five goals open, the legacy fields describe the ACTIVE pool of the
   * goal an AUTO gift would go to now (apps already installed read them). A
   * round the old season stop left waiting for an admin (SEASON_COMPLETE) is
   * shown when no pool is ACTIVE. Null when neither exists.
   */
  async findCurrentStats(): Promise<DonationStatsResponseDto | null> {
    const [pool, snapshots] = await Promise.all([
      this.findShownPool(),
      this.snapshotModel.find().lean(),
    ]);
    return pool ? this.toStats(pool, snapshots) : null;
  }

  private async findShownPool(session?: ClientSession): Promise<DonationPoolDocument | null> {
    const active = await this.donationPoolModel.find(ACTIVE_POOL).session(session ?? null);
    if (active.length > 0) {
      const category = autoGoalOf(
        new Map(active.map(pool => [pool.activeGoalCategory, pool.season ?? 1])),
      );
      return active.find(pool => pool.activeGoalCategory === category) ?? active[0] ?? null;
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
   * Admin: update the pool the legacy fields describe (partial: only the
   * fields provided), then the category prices. The write matches `status:
   * ACTIVE`: a goal funded since the read answers 409 CONFLICT, before any
   * price moves. Moving it to a goal that has its own ACTIVE pool is refused
   * by `uniq_active_pool_per_goal`: 409 too. A target set at or below what
   * the pool holds funds it at once (after the prices, so the next round's
   * target is the new price).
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
      setFields['activeGoalCategory'] = updates.activeGoalCategory;
      setFields['goalIndex'] = getGoalIndex(updates.activeGoalCategory);
    }
    if (updates.targetDate !== undefined) {
      setFields['targetDate'] = updates.targetDate ? new Date(updates.targetDate) : null;
    }

    let updated: DonationPoolDocument | null = null;
    if (Object.keys(setFields).length > 0) {
      updated = await this.donationPoolModel
        .findOneAndUpdate({ _id: pool._id, ...ACTIVE_POOL }, { $set: setFields }, { new: true })
        .catch((error: unknown) => {
          if (isDuplicateKeyError(error)) {
            // That goal already has its ACTIVE pool.
            throw new ConflictException(appError('CONFLICT'));
          }
          throw error;
        });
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

    if (updated && updated.currentAmount >= updated.targetAmount) {
      await this.fundReached(updated._id as Types.ObjectId);
    }

    return this.getCurrentStats();
  }

  /**
   * Funds an ACTIVE pool at or over its target, and every next round its rest
   * fills outright, at most {@link MAX_GOALS_FUNDED_PER_ROTATION}, in one
   * transaction. A failure is logged, not thrown: the pool stays ACTIVE over
   * its target and the next credit to its goal funds it.
   */
  private async fundReached(poolId: Types.ObjectId): Promise<void> {
    try {
      await this.inPoolTransaction(async session => {
        let pool: DonationPoolDocument | null = await this.donationPoolModel
          .findOne({ _id: poolId, ...ACTIVE_POOL })
          .session(session);
        for (
          let funded = 0;
          pool && pool.currentAmount >= pool.targetAmount && funded < MAX_GOALS_FUNDED_PER_ROTATION;
          funded++
        ) {
          pool = await this.fundPool(pool, pool.currentAmount, session);
        }
      });
    } catch (error) {
      this.logger.error(
        `Donation pool ${poolId.toString()} reached its target but was not funded; the next credit to its goal funds it`,
        error,
      );
    }
  }

  /**
   * Admin: restart every goal at a new round. Every pool not yet archived is
   * archived (their money stays pledged in the ledger), the category prices
   * go back to their defaults, and each goal opens the new round. One
   * transaction, so no goal is left without its pool, and a failed step
   * archives nothing.
   *
   * `seenRound` is the round of the pool the admin saw (absent: none was
   * shown). Read again inside the transaction: when two restarts race, the
   * later one meets a write conflict, the driver retries it, and the retry
   * finds the new round shown: 409. A duplicate key that still reaches here
   * (`uniq_active_pool_per_goal`) is the same refusal.
   */
  async resetPool(seenRound?: number): Promise<DonationStatsResponseDto> {
    const round = await this.restartRound(seenRound).catch((error: unknown) => {
      if (isDuplicateKeyError(error)) {
        throw new ConflictException(appError('CONFLICT'));
      }
      throw error;
    });

    this.logger.log(`Donation pools restarted at round ${round}: earlier pools archived`);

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

      // Prices before the openings, which read them. A missing snapshot is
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

      for (const category of GOAL_SEQUENCE) {
        await this.openGoalPool(category, 0, session, { round: nextRound });
      }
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
