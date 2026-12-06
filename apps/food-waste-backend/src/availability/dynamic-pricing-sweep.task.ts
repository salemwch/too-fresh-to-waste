import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../common/constants/cron-lock.constant';
import { CronSchedule } from '../common/constants/cron-schedule.constant';
import { CronLockService } from '../common/services/cron-lock.service';
import { DynamicPricingService } from './dynamic-pricing.service';

/**
 * Runs the dynamic pricing sweep every five minutes (`DynamicPricingService`).
 * Locked, so replicas never run it together; each write is also guarded on
 * the level and fifth it judged, so a run overlapping another still steps
 * once. The quick TTL: a run reads today's few dynamic offers only.
 */
@Injectable()
export class DynamicPricingSweepTask {
  private readonly logger = new Logger(DynamicPricingSweepTask.name);

  constructor(
    private readonly pricing: DynamicPricingService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.DYNAMIC_PRICING_SWEEP, { name: 'dynamic-pricing-sweep' })
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.DYNAMIC_PRICING_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const done = await this.pricing.run();
          if (done.lowered > 0) {
            this.logger.log(
              `Dynamic pricing: ${done.judged} fifth(s) judged, ${done.lowered} price(s) lowered`,
            );
          }
        } catch (error) {
          this.logger.error(
            `Dynamic pricing sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
