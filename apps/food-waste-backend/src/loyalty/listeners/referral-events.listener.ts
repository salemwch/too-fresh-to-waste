import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  ADMIN_ESTABLISHMENT_APPROVED_EVENT,
  AdminEstablishmentApprovedEvent,
} from '../../common/events';
import { ORDER_COMPLETED_EVENT, OrderCompletedEvent } from '../../common/events/order.events';
import {
  USER_STATUS_WRITTEN_EVENT,
  UserStatusWrittenEvent,
} from '../../common/events/user-status.events';
import { ReferralSettlementService } from '../services/referral-settlement.service';

/**
 * Pays a referral as soon as it can: an order completed (the buyer's first
 * orders, the shop's first sales), a friend's account written ACTIVE again,
 * or a shop approved (which starts the shop's month). Every one is emitted
 * after its write commits, so the payout reads it. A failure is logged, never
 * thrown at the request that wrote the change: the daily settlement pays what
 * this missed.
 */
@Injectable()
export class ReferralEventsListener {
  private readonly logger = new Logger(ReferralEventsListener.name);

  constructor(private readonly settlement: ReferralSettlementService) {}

  @OnEvent(ORDER_COMPLETED_EVENT)
  async onOrderCompleted(event: OrderCompletedEvent): Promise<void> {
    await this.settle('Friend', event.userId);
    await this.settle('Shop', event.merchantId);
  }

  @OnEvent(USER_STATUS_WRITTEN_EVENT)
  async onStatusWritten(event: UserStatusWrittenEvent): Promise<void> {
    await this.settle('Friend', event.userId);
  }

  @OnEvent(ADMIN_ESTABLISHMENT_APPROVED_EVENT)
  async onShopApproved(event: AdminEstablishmentApprovedEvent): Promise<void> {
    await this.settle('Shop', event.ownerId);
  }

  private async settle(kind: 'Friend' | 'Shop', userId: string): Promise<void> {
    try {
      if (kind === 'Friend') {
        await this.settlement.settleFriendReferral(userId);
      } else {
        await this.settlement.settleBusinessReferral(userId);
      }
    } catch (error) {
      this.logger.error(
        `${kind} referral of ${userId} not paid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
