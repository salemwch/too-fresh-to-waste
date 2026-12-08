import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  ADMIN_ESTABLISHMENT_APPROVED_EVENT,
  AdminEstablishmentApprovedEvent,
} from '../../common/events';
import {
  USER_STATUS_WRITTEN_EVENT,
  UserStatusWrittenEvent,
} from '../../common/events/user-status.events';
import { ReferralSettlementService } from '../services/referral-settlement.service';

/**
 * Pays a referral as soon as the person invited joins: a friend's account
 * confirmed (`user.status_written` follows the email confirmation and a Google
 * take-over) or a shop approved. A failure is logged, never thrown at the
 * request that wrote the change: the daily settlement pays what this missed.
 */
@Injectable()
export class ReferralEventsListener {
  private readonly logger = new Logger(ReferralEventsListener.name);

  constructor(private readonly settlement: ReferralSettlementService) {}

  @OnEvent(USER_STATUS_WRITTEN_EVENT)
  async onStatusWritten(event: UserStatusWrittenEvent): Promise<void> {
    try {
      await this.settlement.settleFriendReferral(event.userId);
    } catch (error) {
      this.logger.error(
        `Friend referral of ${event.userId} not paid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  @OnEvent(ADMIN_ESTABLISHMENT_APPROVED_EVENT)
  async onShopApproved(event: AdminEstablishmentApprovedEvent): Promise<void> {
    try {
      await this.settlement.settleBusinessReferral(event.ownerId);
    } catch (error) {
      this.logger.error(
        `Shop referral of ${event.ownerId} not paid: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
