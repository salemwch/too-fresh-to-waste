import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';

import { SupportCaseMailerService } from './support-case-mailer.service';

/**
 * Sends the support emails that were not sent when their report or refund case
 * was stored: the provider failed, the process restarted mid-send, or the
 * in-process event was lost. Every five minutes, each email on its own retry
 * schedule (supportEmailRetryDelayMs), never given up. The outbox state lives on the
 * documents, so a skipped tick (Redis down: the lock fails closed) only delays.
 */
@Injectable()
export class SupportEmailSweepTask {
  private readonly logger = new Logger(SupportEmailSweepTask.name);

  constructor(
    private readonly mailer: SupportCaseMailerService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.SUPPORT_EMAIL_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.SUPPORT_EMAIL_SWEEP,
      CronLockTtl.STANDARD,
      async () => {
        try {
          const sent = await this.mailer.sendDue();
          if (sent > 0) {
            this.logger.log(`Sent ${sent} support email(s) that had not gone out`);
          }
        } catch (error) {
          this.logger.error(
            `Support email sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
