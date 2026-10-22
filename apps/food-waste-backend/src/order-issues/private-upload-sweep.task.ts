import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';

import { OrderIssuesPrivacyService } from './order-issues-privacy.service';

/**
 * Hourly: deletes report photos whose request died before storing the report,
 * and finishes erasures of closed accounts (OrderIssuesPrivacyService.sweep).
 * The state is in MongoDB (upload intents, account status), so a skipped tick
 * only delays.
 */
@Injectable()
export class PrivateUploadSweepTask {
  private readonly logger = new Logger(PrivateUploadSweepTask.name);

  constructor(
    private readonly privacy: OrderIssuesPrivacyService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.PRIVATE_UPLOAD_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.PRIVATE_UPLOAD_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        try {
          const result = await this.privacy.sweep();
          if (result.orphansDeleted + result.erasuresCompleted + result.failures > 0) {
            this.logger.log(
              `Private upload sweep: ${result.orphansDeleted} orphan photo(s) deleted, ${result.erasuresCompleted} erasure(s) finished, ${result.failures} left for the next pass`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Private upload sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
