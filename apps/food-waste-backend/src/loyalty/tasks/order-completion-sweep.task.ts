import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { OrderEventsListener } from '../listeners/order-events.listener';

/**
 * Runs again the work of completed orders whose `order.completed` step failed
 * after their points were paid (friend bag count, purchase streak, business
 * order count, community goal, season bags). The work and its retry time live
 * on the order's points row (`completionPending`): MongoDB is the record,
 * this schedule only makes it punctual. Every five minutes, so a retry runs
 * within five minutes of its time. While Redis is unreachable the sweep skips
 * its ticks (the lock fails closed) and catches up after.
 */
@Injectable()
export class OrderCompletionSweepTask {
  private readonly logger = new Logger(OrderCompletionSweepTask.name);

  constructor(
    private readonly orderEvents: OrderEventsListener,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.LOYALTY_ORDER_COMPLETION_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.LOYALTY_ORDER_COMPLETION_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const finished = await this.orderEvents.retryDueOrderCompletions();
          if (finished > 0) {
            this.logger.log(`Finished the work of ${finished} completed order(s) on retry`);
          }
        } catch (error) {
          this.logger.error(
            `Order completion sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
