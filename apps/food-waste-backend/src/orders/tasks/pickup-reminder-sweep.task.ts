import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { PickupReminderService } from '../services/pickup-reminder.service';

/**
 * Catches up 2-hour pickup reminders the delayed job missed (a Redis that lost
 * its data loses the job). Runs every five minutes, so a missed reminder
 * normally goes out within five minutes of its time, and never more than
 * PICKUP_REMINDER_LATE_LIMIT_MS late. While Redis is unreachable the sweep
 * skips its ticks (the lock fails closed); a reminder whose late limit passes
 * meanwhile is not sent. See PickupReminderService.
 */
@Injectable()
export class PickupReminderSweepTask {
  private readonly logger = new Logger(PickupReminderSweepTask.name);

  constructor(
    private readonly pickupReminders: PickupReminderService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.PICKUP_REMINDER_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.PICKUP_REMINDER_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const sent = await this.pickupReminders.sendDueReminders();
          if (sent > 0) {
            this.logger.log(`Sent ${sent} pickup reminder(s) the queue had not`);
          }
        } catch (error) {
          this.logger.error(
            `Pickup reminder sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
