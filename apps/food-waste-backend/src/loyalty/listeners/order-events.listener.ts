/**
 * Order Events Listener for Loyalty Module
 * Handles order-related events to award loyalty points and update gamification
 *
 * Dual-mode listener:
 * - @OnEvent: Legacy EventEmitter2 (fallback)
 * - @RabbitSubscribe: RabbitMQ message broker (production)
 *
 * @module loyalty/listeners
 */

import { PointReasonCode } from '@foodwaste/shared';
import { RabbitSubscribe, Nack } from '@golevelup/nestjs-rabbitmq';
import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { plainToClass } from 'class-transformer';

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
  type OrderEffect,
  type OrderEffectClaim,
} from '../utils/order-points-row.util';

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
   * LEGACY: EventEmitter2 handler for order completion
   */
  @OnEvent('order.completed')
  async handleOrderCompletedLegacy(event: OrderCompletedEvent): Promise<void> {
    // EventEmitter cannot retry and must not break the emitter's flow; the
    // failure is logged at error level with the order id. The broker's copy
    // of the same event is requeued and finishes the order.
    try {
      await this.processOrderLoyalty(event);
    } catch (error) {
      this.logger.error(
        `Failed to process order.completed event for order ${event.orderId}: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * RABBITMQ: Message broker handler for order completion
   */
  @RabbitSubscribe({
    exchange: 'foodwaste.events',
    routingKey: 'order.completed',
    queue: 'foodwaste.loyalty.order-completed',
    queueOptions: {
      durable: true,
      arguments: {
        'x-dead-letter-exchange': 'foodwaste.dlx',
        'x-message-ttl': 86400000, // 24 hours
      },
    },
  })
  async handleOrderCompletedRabbitMQ(msg: object): Promise<void | Nack> {
    try {
      const event = plainToClass(OrderCompletedEvent, msg);
      await this.processOrderLoyalty(event);
      // Auto-ACK on success
    } catch (error) {
      this.logger.error(`RabbitMQ: Failed to process order.completed event for loyalty`, error);
      return new Nack(true); // Requeue for retry
    }
  }

  /**
   * Shared logic: Award loyalty points and update gamification
   *
   * Throws on a failed step, so RabbitMQ requeues the message: every step
   * counts once per order, so the redelivery skips what was done and finishes
   * the rest. (Requeued messages keep their 24-hour TTL, then dead-letter.)
   *
   * SAFETY FALLBACK: Creates loyalty account if it doesn't exist
   * - Primary: Account created on registration (user-events.listener)
   * - Fallback: Account created here on first order (for legacy users)
   */
  private async processOrderLoyalty(event: OrderCompletedEvent): Promise<void> {
    this.logger.log(`Processing order.completed event for order: ${event.orderId}`);

    const totalBags = event.metadata?.itemCount ?? 1;
    const pointsToAward = totalBags * this.POINTS_PER_BAG;
    // A delivered order emits order.completed too; a message queued before
    // deliveryMode existed was a pickup.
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

    // SAFETY FALLBACK: Create loyalty account if it doesn't exist (lazy creation)
    // This handles edge cases:
    // 1. Users who registered before auto-creation feature was implemented
    // 2. Race conditions during registration
    // 3. Failed registration event processing
    try {
      await this.loyaltyService.addPoints(event.userId, pickupPoints, pickupReason);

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
        await this.loyaltyService.addPoints(event.userId, pickupPoints, pickupReason);

        this.logger.log(
          `✅ Created loyalty account and awarded ${pointsToAward} points to user ${event.userId}`,
        );
      } else {
        throw error; // Re-throw other errors
      }
    }

    // A queued event carries completedAt as an ISO string. Referral windows
    // and the season are judged by when the order completed, not when this
    // ran, as long as the referral or cycle is still open to it: the referral
    // sweep waits out the queue TTL, the season cron does not.
    const completedAt = new Date(event.completedAt);

    // Everything below counts once per order, however often the event
    // arrives: each step keys on the order, and a delivery that stopped part
    // way is finished by the next one. See .claude/work/streak-caps-per-season.md.
    const once =
      (effect: OrderEffect): OrderEffectClaim =>
      async session => {
        const claimed = await this.loyaltyService.claimOrderEffect(
          event.userId,
          event.orderId,
          effect,
          session,
        );
        return claimed;
      };

    // Update gamification tracking
    await this.gamificationService.updateFriendBagCount(
      event.userId,
      totalBags,
      completedAt,
      event.orderId,
    );
    // The purchase streak is judged in the season the order completed in,
    // and counts this order's bags once, however often the event arrives.
    const streakResult = await this.gamificationService.updatePurchaseStreak(
      event.userId,
      totalBags,
      completedAt,
      event.orderId,
    );

    if (streakResult.completed) {
      this.logger.log(
        `Purchase streak completed! +${streakResult.pointsAwarded} points for user ${event.userId}`,
      );
    }

    // Update business referral tracking for merchant
    await this.gamificationService.updateBusinessOrderCount(
      event.merchantId,
      event.metadata?.itemCount ?? 1,
      completedAt,
      event.orderId,
    );

    // Increment community bag goal (non-blocking — must NOT fail loyalty flow)
    try {
      await this.monthlyBagGoalService.incrementBagCount(
        totalBags,
        event.userId,
        once(ORDER_EFFECTS.COMMUNITY_GOAL),
      );
    } catch (goalError) {
      this.logger.warn(
        `Community goal increment failed for order ${event.orderId}: ${(goalError as Error).message}`,
      );
    }

    // Increment voting cycle season bag progress (non-blocking)
    try {
      await this.votingService.incrementSeasonBagProgress(
        totalBags,
        completedAt,
        once(ORDER_EFFECTS.SEASON_BAGS),
      );
    } catch (votingError) {
      this.logger.warn(
        `Voting goal increment failed for order ${event.orderId}: ${(votingError as Error).message}`,
      );
    }

    // Update merchant leaderboard cache (non-blocking)
    try {
      await this.leaderboardCache.incrementMerchantScore(
        event.merchantId,
        totalBags,
        event.orderId,
      );
    } catch (cacheError) {
      this.logger.warn(
        `Merchant leaderboard cache update failed for order ${event.orderId}: ${(cacheError as Error).message}`,
      );
    }

    this.logger.log(`Successfully processed order completion for loyalty: ${event.orderId}`);
  }
}
