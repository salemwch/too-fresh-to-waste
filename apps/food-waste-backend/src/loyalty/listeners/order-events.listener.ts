/**
 * Order Events Listener for Loyalty Module
 * Handles order-related events to award loyalty points and update gamification
 *
 * @module loyalty/listeners
 */

import { PointReasonCode } from '@foodwaste/shared';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import { hasErrorCode } from '../../common/errors';
import { OrderCompletedEvent } from '../../common/events';
import { MonthlyBagGoalService } from '../../community-goal/community-goal.service';
import { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { VotingService } from '../../voting/voting.service';
import type { AddPointsDto } from '../dto/loyalty-account.dto';
import { LoyaltyService } from '../loyalty.service';
import type { PointReason } from '../schemas/loyalty-account.schema';
import { GamificationService } from '../services/gamification.service';
import {
  ORDER_EFFECTS,
  type CompletedOrderWork,
  type OrderCompletionWork,
  type OrderEffect,
  type OrderEffectClaim,
} from '../utils/order-points-row.util';

/** Orders the sweep takes per run; a run finishes well inside its lock. */
const SWEEP_BATCH = 100;

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

@Injectable()
export class OrderEventsListener {
  private readonly logger = new Logger(OrderEventsListener.name);
  private readonly POINTS_PER_BAG = 10;

  constructor(
    private readonly loyaltyService: LoyaltyService,
    private readonly gamificationService: GamificationService,
    private readonly monthlyBagGoalService: MonthlyBagGoalService,
    private readonly leaderboardCache: LeaderboardCacheService,
    private readonly votingService: VotingService,
  ) {}

  // ============================================
  // ORDER COMPLETED HANDLERS
  // ============================================

  /**
   * EventEmitter2 handler for order completion. Every event runs in process
   * (`EventBusService.emit`), so nothing redelivers it: a step that fails
   * after the points are paid is retried from MongoDB by
   * `retryDueOrderCompletions` (the order's row keeps `completionPending`);
   * points that failed to pay are found from the order by `OwedOrderPointsService`.
   * Nothing is thrown into the emitter.
   */
  @OnEvent('order.completed')
  async handleOrderCompletedLegacy(event: OrderCompletedEvent): Promise<void> {
    try {
      await this.completeOrder(event);
    } catch (error) {
      this.logger.error(
        `Failed to pay the points of order ${event.orderId} (order.completed): ${messageOf(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Shared logic: Award loyalty points and update gamification. Also how the
   * owed-order sweep (`OwedOrderPointsService`) pays an order the event never
   * paid: the credit refuses a second row for the same order, so either way
   * the order is paid once. Throws when the points could not be paid.
   *
   * The points are written with the rest of the order's work on their row
   * (`completionPending`), in one update; `finishOrder` then runs that work
   * and takes it off the row once every step succeeded.
   *
   * SAFETY FALLBACK: Creates loyalty account if it doesn't exist
   * - Primary: Account created on registration (user-events.listener)
   * - Fallback: Account created here on first order (for legacy users)
   */
  async completeOrder(event: OrderCompletedEvent): Promise<void> {
    this.logger.log(`Processing order.completed event for order: ${event.orderId}`);

    const totalBags = event.metadata?.itemCount ?? 1;
    const pointsToAward = totalBags * this.POINTS_PER_BAG;
    // A delivered order emits order.completed too; an event without
    // deliveryMode is a pickup.
    const delivered = event.metadata?.deliveryMode === 'delivery';
    const pickupPoints: AddPointsDto = {
      amount: pointsToAward,
      reason: delivered
        ? `Order delivered - ${totalBags} bag(s)`
        : `Order pickup completed - ${totalBags} bag(s)`,
      orderId: event.orderId,
      orderAmount: event.totalAmount,
      bagCount: totalBags,
    };
    const pickupReason: PointReason = {
      code: delivered ? PointReasonCode.ORDER_DELIVERY : PointReasonCode.ORDER_PICKUP,
      params: { bags: totalBags },
    };
    // completedAt may be a Date or an ISO string (a serialised event).
    // Referral windows and the season are judged by when the order completed,
    // not when this ran, as long as the referral or cycle is still open to it:
    // the referral sweep waits out a grace period, the season cron does not.
    const work: OrderCompletionWork = {
      merchantId: event.merchantId,
      completedAt: new Date(event.completedAt),
      bags: totalBags,
    };

    // SAFETY FALLBACK: Create loyalty account if it doesn't exist (lazy creation)
    // This handles edge cases:
    // 1. Users who registered before auto-creation feature was implemented
    // 2. Race conditions during registration
    // 3. Failed registration event processing
    try {
      await this.loyaltyService.addPoints(event.userId, pickupPoints, pickupReason, work);

      this.logger.log(
        `✅ Awarded ${pointsToAward} loyalty points to user ${event.userId} for order ${event.orderId} (${totalBags} bags)`,
      );
    } catch (error) {
      // No loyalty account yet: create it and retry. Checked by code, not by
      // text - the English copy of the message is allowed to change.
      if (hasErrorCode(error, 'LOYALTY_ACCOUNT_NOT_FOUND')) {
        this.logger.warn(
          `Loyalty account not found for user ${event.userId}, creating now (fallback)`,
        );

        await this.gamificationService.createLoyaltyAccountForNewUser(event.userId);

        // Retry adding points
        await this.loyaltyService.addPoints(event.userId, pickupPoints, pickupReason, work);

        this.logger.log(
          `✅ Created loyalty account and awarded ${pointsToAward} points to user ${event.userId}`,
        );
      } else {
        throw error; // Re-throw other errors
      }
    }

    await this.finishOrder({ ...work, userId: event.userId, orderId: event.orderId });
  }

  /**
   * Runs every step of a completed order's work, each on its own: one that
   * fails does not stop the others. Every step counts once per order however
   * often it runs (each keys on the order), so running them all again is how
   * a failed one is retried. When all succeeded, the order's retry state
   * comes off its row; otherwise it stays, and the sweep runs them again.
   *
   * @returns whether every step succeeded.
   */
  private async finishOrder(order: CompletedOrderWork): Promise<boolean> {
    const { userId, orderId, merchantId, completedAt, bags } = order;

    // Everything below counts once per order, however often it runs: each
    // step keys on the order. See .claude/work/streak-caps-per-season.md.
    const once =
      (effect: OrderEffect): OrderEffectClaim =>
      async session => {
        const claimed = await this.loyaltyService.claimOrderEffect(
          userId,
          orderId,
          effect,
          session,
        );
        return claimed;
      };

    const steps: ReadonlyArray<readonly [string, () => Promise<void>]> = [
      [
        'friend bag count',
        async () => {
          await this.gamificationService.updateFriendBagCount(userId, bags, completedAt, orderId);
        },
      ],
      [
        // Judged in the season the order completed in.
        'purchase streak',
        async () => {
          const streak = await this.gamificationService.updatePurchaseStreak(
            userId,
            bags,
            completedAt,
            orderId,
          );
          if (streak.completed) {
            this.logger.log(
              `Purchase streak completed! +${streak.pointsAwarded} points for user ${userId}`,
            );
          }
        },
      ],
      [
        'business order count',
        async () => {
          await this.gamificationService.updateBusinessOrderCount(
            merchantId,
            bags,
            completedAt,
            orderId,
          );
        },
      ],
      [
        'community goal',
        async () => {
          await this.monthlyBagGoalService.incrementBagCount(
            bags,
            userId,
            once(ORDER_EFFECTS.COMMUNITY_GOAL),
          );
        },
      ],
      [
        'season bags',
        async () => {
          await this.votingService.incrementSeasonBagProgress(
            bags,
            completedAt,
            once(ORDER_EFFECTS.SEASON_BAGS),
          );
        },
      ],
      // A Redis cache, rebuilt from MongoDB on boot; it logs its own failures.
      [
        'merchant leaderboard',
        async () => {
          await this.leaderboardCache.incrementMerchantScore(merchantId, bags, orderId);
        },
      ],
    ];

    const failures: string[] = [];
    for (const [name, run] of steps) {
      try {
        await run();
      } catch (error) {
        failures.push(`${name}: ${messageOf(error)}`);
      }
    }

    if (failures.length > 0) {
      this.logger.error(
        `Order ${orderId} (user ${userId}): ${failures.join('; ')}. ` +
          `Its points are paid; the rest is retried from MongoDB.`,
      );
      return false;
    }

    try {
      await this.loyaltyService.finishOrderCompletion(userId, orderId);
    } catch (error) {
      // Every step is done; the sweep will only run them once more, idempotently.
      this.logger.warn(
        `Order ${orderId}: its work is done but still marked pending: ${messageOf(error)}`,
      );
    }
    this.logger.log(`Successfully processed order completion for loyalty: ${orderId}`);
    return true;
  }

  /**
   * Catch-up sweep (`OrderCompletionSweepTask`): runs again the work of every
   * order whose retry is due at `now`. Each order is leased first, so two
   * sweeps never run it together, and its next retry is already scheduled
   * (or it is parked, on its last) before its steps run.
   *
   * @returns how many orders it finished.
   */
  async retryDueOrderCompletions(now: Date = new Date()): Promise<number> {
    const due = await this.loyaltyService.leaseDueOrderCompletions(now, SWEEP_BATCH);
    let finished = 0;
    for (const order of due) {
      const done = await this.finishOrder(order);
      if (done) {
        finished += 1;
      } else if (order.lastAttempt) {
        this.logger.error(
          `Order ${order.orderId} (user ${order.userId}) parked after ${order.attempt} retries: ` +
            `its points are paid, the steps above are not. Look at pointsHistory.completionPending.`,
        );
      }
    }
    return finished;
  }
}
