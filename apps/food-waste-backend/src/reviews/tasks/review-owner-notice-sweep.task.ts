import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { ReviewOwnerNotifier } from '../review-owner-notifier.service';

/**
 * Queues again the new-review emails owed in MongoDB whose job was lost: the
 * enqueue failed (Redis down), the process died between the claim and the
 * enqueue, Redis lost its data, or the job ran out of attempts. Every five
 * minutes, after a grace a fresh claim is left to its own job. While Redis is
 * unreachable the tick is skipped (the lock fails closed); the notices stay
 * owed and go out when it returns, inside their 30-day window.
 */
@Injectable()
export class ReviewOwnerNoticeSweepTask {
  private readonly logger = new Logger(ReviewOwnerNoticeSweepTask.name);

  constructor(
    private readonly notifier: ReviewOwnerNotifier,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.REVIEW_OWNER_NOTICE_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.REVIEW_OWNER_NOTICE_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const queued = await this.notifier.sendOwed();
          if (queued > 0) {
            this.logger.log(`Queued ${queued} new-review email(s) whose job was lost`);
          }
        } catch (error) {
          this.logger.error(
            `New-review email sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
