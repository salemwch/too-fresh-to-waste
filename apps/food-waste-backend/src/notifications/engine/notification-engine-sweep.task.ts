import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';

import { NotificationEngine } from './notification-engine.service';

/**
 * The engine's catch-up, every five minutes: a `dispatching` row whose lease
 * ran out is marked `unknown` (FCM may have shown it; it is never sent again),
 * and every due row (planned, held, waiting to retry, or a `processing` row
 * whose worker died) is queued again under its due-time job id, oldest
 * first, page by page until none is left or SWEEP_BUDGET_MS is spent. While Redis is unreachable the tick is skipped (the lock
 * fails closed); the rows stay due and go out when it returns, each still
 * checked against its pickup cutoff.
 */
@Injectable()
export class NotificationEngineSweepTask {
  private readonly logger = new Logger(NotificationEngineSweepTask.name);

  constructor(
    private readonly engine: NotificationEngine,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.NOTIFICATION_ENGINE_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.NOTIFICATION_ENGINE_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const { unknown, queued } = await this.engine.sweep();
          if (unknown > 0) {
            this.logger.warn(
              `${unknown} push(es) lost their worker while dispatching: marked unknown, not resent`,
            );
          }
          if (queued > 0) {
            this.logger.log(`Queued ${queued} due push(es) whose job was lost`);
          }
        } catch (error) {
          this.logger.error(
            `Notification engine sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
