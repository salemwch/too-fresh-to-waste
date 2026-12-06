import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { OwnerHoldService } from './owner-hold.service';

/**
 * The owner hold's catch-up every 10 minutes (`OwnerHoldService.reconcile`):
 * a shop whose hold does not match its owner's account, after a lost event
 * or an email confirmed, or a held shop with an offer on sale again. Order
 * creation reads the owner itself, so this bounds how long the lists can
 * show a held shop's offers, never whether it takes an order. Locked, so
 * replicas never run it together; each shop's sync is a transaction that
 * conflicts with any other on the same shop.
 */
@Injectable()
export class OwnerHoldSweepTask {
  private readonly logger = new Logger(OwnerHoldSweepTask.name);

  constructor(
    private readonly ownerHold: OwnerHoldService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.OWNER_HOLD_SWEEP, { name: 'owner-hold-sweep' })
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.OWNER_HOLD_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        try {
          const done = await this.ownerHold.reconcile();
          if (done.held + done.released + done.kept + done.failed > 0) {
            this.logger.log(
              `Owner holds: ${done.held} held, ${done.released} released, ${done.kept} kept, ${done.failed} failed`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Owner hold sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
