import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { UsersService } from '../user.service';

/**
 * Daily at 05:30: anonymises accounts closed more than 30 days ago
 * (UsersService.anonymizeClosedAccounts). The row stays; only what identifies
 * the person goes. Replaces the archive's removal of user rows. Then publishes
 * `admin.user.deleted` for any anonymised account that never got it. The state
 * is in MongoDB (`status`, `deletedAt`, `erasureNotifiedAt`), so a skipped run
 * only delays.
 *
 * Daily, so no slot in cron-schedule.constant.ts (that rule is for jobs
 * running hourly or more often); 05:30 keeps it clear of the 05:00 archive.
 */
@Injectable()
export class ClosedAccountAnonymizationTask {
  private readonly logger = new Logger(ClosedAccountAnonymizationTask.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron('0 30 5 * * *')
  async handleAnonymization(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.CLOSED_ACCOUNT_ANONYMIZATION,
      CronLockTtl.HEAVY,
      async () => {
        try {
          const { anonymized, notified } = await this.usersService.anonymizeClosedAccounts();
          if (anonymized > 0 || notified > 0) {
            this.logger.log(
              `Closed accounts anonymised: ${anonymized}, erasures published: ${notified}`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Closed account anonymisation failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
