import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { DailyBagsSweepService } from './daily-bags-sweep.service';

/**
 * Runs the Surprise Bag sweep every minute (`DailyBagsSweepService`): the
 * alerts are 20 and 15 minutes before a time chosen to the minute. Locked,
 * so replicas never run it together; each alert and publication is also
 * claimed on its day record, so a run overlapping another still sends one
 * alert and makes one offer. The quick TTL: a run reads today's due bags
 * only, and a crashed holder blocks at most the next two minutes.
 */
@Injectable()
export class DailyBagsSweepTask {
  private readonly logger = new Logger(DailyBagsSweepTask.name);

  constructor(
    private readonly sweep: DailyBagsSweepService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.DAILY_BAGS_SWEEP, { name: 'daily-bags-sweep' })
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.DAILY_BAGS_SWEEP, CronLockTtl.QUICK, async () => {
      try {
        const done = await this.sweep.run();
        if (done.prompts + done.notices + done.published > 0) {
          this.logger.log(
            `Daily bags: ${done.prompts} prompt(s), ${done.notices} notice(s), ${done.published} published`,
          );
        }
      } catch (error) {
        this.logger.error(
          `Daily bags sweep failed: ${(error as Error).message}`,
          (error as Error).stack,
        );
      }
    });
  }
}
