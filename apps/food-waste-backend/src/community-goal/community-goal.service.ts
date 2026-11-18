import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import { WebSocketEvents, WEBSOCKET_ROOMS } from '../websocket/interfaces/websocket.interface';
import { WebSocketService } from '../websocket/websocket.service';

import {
  MonthlyBagGoal,
  MonthlyBagGoalDocument,
  MonthlyGoalStatus,
  MonthlyGoalCauseType,
} from './schemas/community-bag-goal.schema';

import type { OrderEffectClaim } from '../loyalty/utils/order-points-row.util';
import type { MonthlyBagGoalStats } from '@foodwaste/shared';

const DEFAULT_TARGET = 8000;

/**
 * The goal before any is stored: what a read answers, and what the first
 * write that needs a goal creates (a GET never creates one, owner 2026-11-14).
 */
const DEFAULT_GOAL = {
  currentCount: 0,
  targetCount: DEFAULT_TARGET,
  cycleNumber: 1,
  status: MonthlyGoalStatus.ACTIVE,
} as const satisfies GoalLean;

/** Aborts the counting transaction when there is no active goal to count in. */
class NoActiveGoalError extends Error {}

/** Lean (POJO) representation returned by .lean() or .toObject() */
interface GoalLean {
  _id?: unknown;
  currentCount: number;
  targetCount: number;
  cycleNumber: number;
  status: string;
  causeType?: MonthlyGoalCauseType;
  causeTitle?: string;
  causeDescription?: string;
  seasonName?: string;
  endDate?: Date;
  participantIds?: { toString(): string }[];
  createdBy?: unknown;
  completedAt?: Date;
  resetAt?: Date;
  updatedAt?: Date;
  createdAt?: Date;
}

@Injectable()
export class MonthlyBagGoalService {
  private readonly logger = new Logger(MonthlyBagGoalService.name);

  constructor(
    @InjectModel(MonthlyBagGoal.name)
    private readonly goalModel: Model<MonthlyBagGoalDocument>,
    private readonly webSocketService: WebSocketService,
  ) {}

  /**
   * The active goal's stats, or the default goal's while none is active. Reads
   * only: the first bag counted creates the goal (`incrementBagCount`).
   */
  async getStats(): Promise<MonthlyBagGoalStats> {
    const goal = await this.goalModel
      .findOne({ status: MonthlyGoalStatus.ACTIVE })
      .lean<GoalLean>()
      .exec();

    return this.toStats(goal ?? DEFAULT_GOAL);
  }

  /**
   * Atomic increment of bag count on the active goal.
   * If the goal is reached, completes current cycle and starts a new one.
   * Broadcasts updated stats via WebSocket after every increment.
   */
  /**
   * `once`, when given, makes this count once per order: it takes the order's
   * claim in the same transaction as the increment, so the two commit
   * together and a redelivered order counts nothing.
   */
  async incrementBagCount(
    count: number,
    userId?: string,
    once?: OrderEffectClaim,
  ): Promise<MonthlyBagGoalStats> {
    if (count <= 0) {
      this.logger.warn(`Invalid bag count increment: ${count}`);
      return this.getStats();
    }

    // Build update ops — track participant if userId provided
    const updateOps: Record<string, unknown> = { $inc: { currentCount: count } };
    if (userId) {
      (updateOps as Record<string, unknown>)['$addToSet'] = { participantIds: userId };
    }

    const counted = await this.countOnce(updateOps, once);
    if (counted === 'already-counted') {
      return this.getStats();
    }
    const updatedGoal = counted;

    if (!updatedGoal) {
      this.logger.warn('No active goal found during increment, creating default');
      await this.createDefaultGoal();
      return this.incrementBagCount(count, userId, once);
    }

    // Check if goal was reached
    if (updatedGoal.currentCount >= updatedGoal.targetCount) {
      return this.completeAndResetGoal(updatedGoal);
    }

    const stats = this.toStats(updatedGoal);
    this.broadcastUpdate(stats);
    return stats;
  }

  /**
   * Admin: Set a new target and optional cause on the active goal.
   */
  async setGoalTarget(
    targetCount: number,
    adminId: string,
    cause?: {
      causeType?: MonthlyGoalCauseType;
      causeTitle?: string;
      causeDescription?: string;
      seasonName?: string;
      endDate?: string;
    },
  ): Promise<MonthlyBagGoalStats> {
    const updateFields = {
      ...(cause?.causeType !== undefined && { causeType: cause.causeType }),
      ...(cause?.causeTitle !== undefined && { causeTitle: cause.causeTitle }),
      ...(cause?.causeDescription !== undefined && { causeDescription: cause.causeDescription }),
      ...(cause?.seasonName !== undefined && { seasonName: cause.seasonName }),
      ...(cause?.endDate !== undefined && { endDate: new Date(cause.endDate) }),
    };

    const goal = (await this.goalModel
      .findOneAndUpdate(
        { status: MonthlyGoalStatus.ACTIVE },
        { $set: { targetCount, ...updateFields } },
        { new: true, lean: true },
      )
      .exec()) as GoalLean | null;

    if (!goal) {
      const newGoal = await this.goalModel.create({
        ...DEFAULT_GOAL,
        targetCount,
        createdBy: adminId,
        ...updateFields,
      });
      return this.toStats(newGoal.toObject() as GoalLean);
    }

    this.logger.log(`Admin ${adminId} updated goal target to ${targetCount}`);

    const stats = this.toStats(goal);
    this.broadcastUpdate(stats);
    return stats;
  }

  /**
   * Admin: Reset the current count to 0 on the active goal.
   */
  async resetGoal(adminId: string): Promise<MonthlyBagGoalStats> {
    const goal = (await this.goalModel
      .findOneAndUpdate(
        { status: MonthlyGoalStatus.ACTIVE },
        { $set: { currentCount: 0, resetAt: new Date() } },
        { new: true, lean: true },
      )
      .exec()) as GoalLean | null;

    if (!goal) {
      this.logger.warn('No active goal to reset');
      return this.getStats();
    }

    this.logger.log(`Admin ${adminId} reset community goal`);

    const stats = this.toStats(goal);
    this.broadcastUpdate(stats);
    return stats;
  }

  /**
   * Admin: Get goal history (all cycles).
   */
  async getHistory(page = 1, limit = 20): Promise<{ goals: MonthlyBagGoalStats[]; total: number }> {
    const skip = (page - 1) * limit;

    const [goals, total] = await Promise.all([
      this.goalModel
        .find()
        .sort({ cycleNumber: -1 })
        .skip(skip)
        .limit(limit)
        .lean<GoalLean[]>()
        .exec(),
      this.goalModel.countDocuments().exec(),
    ]);

    return {
      goals: goals.map(g => this.toStats(g)),
      total,
    };
  }

  // ── Private helpers ──────────────────────────────────────────────────

  /**
   * The increment, atomic either way. With `once`, inside a transaction with
   * the order's claim: no active goal aborts it (the claim is not taken), so
   * the retry after creating the goal can still count.
   */
  private async countOnce(
    updateOps: Record<string, unknown>,
    once: OrderEffectClaim | undefined,
  ): Promise<GoalLean | null | 'already-counted'> {
    if (once === undefined) {
      const updated = (await this.goalModel
        .findOneAndUpdate({ status: MonthlyGoalStatus.ACTIVE }, updateOps, {
          new: true,
          lean: true,
        })
        .exec()) as GoalLean | null;
      return updated;
    }
    const session = await this.goalModel.db.startSession();
    let result: GoalLean | null | 'already-counted' = null;
    try {
      await session.withTransaction(async () => {
        result = null;
        if (!(await once(session))) {
          result = 'already-counted';
          return;
        }
        const updated = (await this.goalModel
          .findOneAndUpdate({ status: MonthlyGoalStatus.ACTIVE }, updateOps, {
            new: true,
            lean: true,
            session,
          })
          .exec()) as GoalLean | null;
        if (!updated) {
          throw new NoActiveGoalError();
        }
        result = updated;
      });
    } catch (error) {
      if (!(error instanceof NoActiveGoalError)) {
        throw error;
      }
    } finally {
      await session.endSession();
    }
    return result;
  }

  /**
   * Complete the current goal cycle and create a new one.
   * Uses conditional findOneAndUpdate to prevent race conditions —
   * only one concurrent writer wins the ACTIVE → COMPLETED transition.
   * Overflow bags carry over to the new cycle.
   */
  private async completeAndResetGoal(completedGoal: GoalLean): Promise<MonthlyBagGoalStats> {
    // Atomically mark as COMPLETED (only if still ACTIVE)
    const transitioned = (await this.goalModel
      .findOneAndUpdate(
        { _id: completedGoal._id, status: MonthlyGoalStatus.ACTIVE },
        {
          $set: {
            status: MonthlyGoalStatus.COMPLETED,
            completedAt: new Date(),
          },
        },
        { new: true, lean: true },
      )
      .exec()) as GoalLean | null;

    // Another writer already transitioned — just return current stats
    if (!transitioned) {
      return this.getStats();
    }

    // Carry over overflow bags
    const overflow = Math.max(0, transitioned.currentCount - transitioned.targetCount);

    const newGoal = await this.goalModel.create({
      currentCount: overflow,
      targetCount: transitioned.targetCount,
      cycleNumber: transitioned.cycleNumber + 1,
      status: MonthlyGoalStatus.ACTIVE,
      seasonName: transitioned.seasonName,
    });

    this.logger.log(
      `Goal cycle ${transitioned.cycleNumber} completed! New cycle ${newGoal.cycleNumber} started (overflow: ${overflow})`,
    );

    // Broadcast goal completion event
    const globalRoom = WEBSOCKET_ROOMS['GLOBAL'];
    if (globalRoom) {
      this.webSocketService.sendToRoom(
        globalRoom.name,
        WebSocketEvents.COMMUNITY_GOAL_COMPLETED,
        this.toStats(transitioned),
      );
    }

    // Broadcast new goal stats
    const newStats = this.toStats(newGoal.toObject() as GoalLean);
    this.broadcastUpdate(newStats);
    return newStats;
  }

  private async createDefaultGoal(): Promise<GoalLean> {
    const goal = await this.goalModel.create(DEFAULT_GOAL);

    this.logger.log('Created default community bag goal');
    return goal.toObject() as GoalLean;
  }

  private toStats(goal: GoalLean): MonthlyBagGoalStats {
    const progressPercentage =
      goal.targetCount > 0
        ? Math.min(100, parseFloat(((goal.currentCount / goal.targetCount) * 100).toFixed(2)))
        : 0;

    return {
      currentCount: goal.currentCount,
      targetCount: goal.targetCount,
      progressPercentage,
      remaining: Math.max(0, goal.targetCount - goal.currentCount),
      cycleNumber: goal.cycleNumber,
      status: goal.status as MonthlyBagGoalStats['status'],
      lastUpdatedAt: (goal.updatedAt ?? new Date()).toISOString(),
      // Cause fields are optional — omit rather than null so legacy goals stay clean
      ...(goal.causeType !== undefined && { causeType: goal.causeType }),
      ...(goal.causeTitle !== undefined && { causeTitle: goal.causeTitle }),
      ...(goal.causeDescription !== undefined && { causeDescription: goal.causeDescription }),
      ...(goal.seasonName !== undefined && { seasonName: goal.seasonName }),
      ...(goal.endDate !== undefined && { endDate: goal.endDate.toISOString() }),
      participantCount: goal.participantIds?.length ?? 0,
    };
  }

  private broadcastUpdate(stats: MonthlyBagGoalStats): void {
    const globalRoom = WEBSOCKET_ROOMS['GLOBAL'];
    if (globalRoom) {
      this.webSocketService.sendToRoom(
        globalRoom.name,
        WebSocketEvents.COMMUNITY_BAG_UPDATED,
        stats,
      );
    }
  }
}
