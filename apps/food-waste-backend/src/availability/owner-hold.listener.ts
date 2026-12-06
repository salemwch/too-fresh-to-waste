import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  USER_STATUS_WRITTEN_EVENT,
  type UserStatusWrittenEvent,
} from '../common/events/user-status.events';
import type { ShopHoldSync } from '../establishments/utils/owner-hold.util';
import { OwnerHoldService } from './owner-hold.service';

/**
 * Holds or releases an owner's shops as soon as anything writes the
 * account's status (`user.status_written`): an administrator, the owner's
 * email confirmation, a Google take-over, closing, erasing, anonymising or
 * restoring the account. The sync reads the account itself, so events
 * arriving out of order still leave the shops matching the account as it
 * is. An event is in-process and may be lost: the catch-up
 * (`OwnerHoldService.reconcile`) finds any shop left behind, and every path
 * that puts an offer on sale reads the owner itself. A failure is logged,
 * never thrown at the request that wrote the status.
 */
@Injectable()
export class OwnerHoldListener {
  private readonly logger = new Logger(OwnerHoldListener.name);

  constructor(private readonly ownerHold: OwnerHoldService) {}

  @OnEvent(USER_STATUS_WRITTEN_EVENT)
  async onStatusWritten(event: UserStatusWrittenEvent): Promise<void> {
    try {
      const synced = await this.ownerHold.syncOwner(event.userId);
      const changed = synced.filter((shop: ShopHoldSync) => shop.action !== 'none');
      if (changed.length > 0) {
        this.logger.log(
          `Owner ${event.userId}: ${changed.map(shop => `${String(shop._id)} ${shop.action}`).join(', ')}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Owner hold sync failed for owner ${event.userId}: ${(error as Error).message}`,
        (error as Error).stack,
      );
    }
  }
}
