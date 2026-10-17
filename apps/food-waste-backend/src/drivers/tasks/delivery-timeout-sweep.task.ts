import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { DriversService } from '../drivers.service';

/**
 * Catches up delivery timeouts the delayed job missed (a Redis that lost its
 * data loses the job). Runs every five minutes, so an overdue assignment is
 * normally released within five minutes of its deadline. That bound needs the
 * lock, which lives in Redis: while Redis is unreachable the sweep skips its
 * ticks (the lock fails closed), and a backlog larger than one batch takes
 * more than one tick. See DriversService.releaseOverdueAssignments.
 */
@Injectable()
export class DeliveryTimeoutSweepTask {
  private readonly logger = new Logger(DeliveryTimeoutSweepTask.name);

  constructor(
    private readonly driversService: DriversService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.DELIVERY_TIMEOUT_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.DELIVERY_TIMEOUT_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const released = await this.driversService.releaseOverdueAssignments();
          if (released > 0) {
            this.logger.warn(`Released ${released} overdue delivery assignment(s)`);
          }
        } catch (error) {
          this.logger.error(
            `Delivery timeout sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
