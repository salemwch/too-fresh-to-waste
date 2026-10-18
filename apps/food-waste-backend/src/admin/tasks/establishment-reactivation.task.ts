import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { EstablishmentManagementService } from '../services/establishment-management.service';

/**
 * Ends suspensions whose scheduled reactivation date has passed. The schedule
 * is stored on the establishment (metadata.scheduledReactivation), so nothing
 * depends on Redis. Every five minutes. See
 * EstablishmentManagementService.reactivateDueEstablishments.
 */
@Injectable()
export class EstablishmentReactivationTask {
  private readonly logger = new Logger(EstablishmentReactivationTask.name);

  constructor(
    private readonly establishments: EstablishmentManagementService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.ESTABLISHMENT_REACTIVATION)
  async handleReactivation(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.ESTABLISHMENT_REACTIVATION,
      CronLockTtl.QUICK,
      async () => {
        try {
          const reactivated = await this.establishments.reactivateDueEstablishments();
          if (reactivated > 0) {
            this.logger.log(`Reactivated ${reactivated} establishment(s) on schedule`);
          }
        } catch (error) {
          this.logger.error(
            `Establishment reactivation sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
