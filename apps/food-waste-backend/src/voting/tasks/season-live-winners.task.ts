import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { SeasonProgressService } from '../services/season-progress.service';
import { SeasonQualifyReminderService } from '../services/season-qualify-reminder.service';

/**
 * Keeps the live season's would-be grand prize winners in Redis for the
 * leaderboard's chips and the progress card (`SeasonProgressService`), and
 * sends the last-week "save more bags to qualify" reminders. While Redis is
 * unreachable a tick is skipped (the lock fails closed): the chips read as
 * not known and the reminders wait for the next hour of the week.
 */
@Injectable()
export class SeasonLiveWinnersTask {
  private readonly logger = new Logger(SeasonLiveWinnersTask.name);

  constructor(
    private readonly progress: SeasonProgressService,
    private readonly reminders: SeasonQualifyReminderService,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.SEASON_LIVE_WINNERS)
  async refreshWinners(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.SEASON_LIVE_WINNERS,
      CronLockTtl.STANDARD,
      async () => {
        try {
          await this.progress.refreshLiveWinners();
        } catch (error) {
          this.logger.error(
            `Live winners refresh failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }

  @Cron(CronSchedule.SEASON_QUALIFY_REMINDER)
  async sendReminders(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.SEASON_QUALIFY_REMINDER,
      CronLockTtl.QUICK,
      async () => {
        try {
          const sent = await this.reminders.remindDue();
          if (sent > 0) {
            this.logger.log(`Sent ${sent} season qualify reminder(s)`);
          }
        } catch (error) {
          this.logger.error(
            `Season qualify reminders failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
