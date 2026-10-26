import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { OwedOrderPointsService } from '../services/owed-order-points.service';

/**
 * Pays the points of completed orders whose `order.completed` failed before
 * paying them (see OwedOrderPointsService). Hourly, over a two-day window: a
 * run reads at most 2 x 5 pages of orders and the next goes on from where it
 * stopped, so how often an order is checked depends on the volume (see
 * `OWED_ORDER_LOOKBACK_MS`). The standard TTL covers a run that has many owed
 * orders to pay after an outage.
 */
@Injectable()
export class OwedOrderPointsSweepTask {
  private readonly logger = new Logger(OwedOrderPointsSweepTask.name);

  constructor(
    private readonly owedOrders: OwedOrderPointsService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.LOYALTY_OWED_ORDER_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.LOYALTY_OWED_ORDER_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        try {
          const paid = await this.owedOrders.payOwedOrders();
          if (paid > 0) {
            this.logger.warn(`Paid the points of ${paid} order(s) their event had not paid`);
          }
        } catch (error) {
          this.logger.error(
            `Owed order points sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
