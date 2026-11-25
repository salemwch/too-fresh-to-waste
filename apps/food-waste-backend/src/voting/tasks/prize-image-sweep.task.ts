import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { PrizeImageCleanupService } from '../services/prize-image-cleanup.service';

/**
 * Daily: deletes prize pictures older than `PRIZE_IMAGE_UNUSED_GRACE_MS` (a
 * week) that no season holds
 * (`PrizeImageCleanupService.sweep`). The state is the storage listing and
 * the seasons, so a skipped day only delays.
 */
@Injectable()
export class PrizeImageSweepTask {
  private readonly logger = new Logger(PrizeImageSweepTask.name);

  constructor(
    private readonly cleanup: PrizeImageCleanupService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.PRIZE_IMAGE_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.PRIZE_IMAGE_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        try {
          const result = await this.cleanup.sweep();
          if (result.deleted + result.failures + result.undated > 0) {
            this.logger.log(
              `Prize picture sweep: ${result.deleted} unused picture(s) deleted, ${result.failures} left for the next day, ${result.undated} skipped with no readable date`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Prize picture sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
