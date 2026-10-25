import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { SeasonWinnerNotifier } from '../services/season-winner-notifier.service';

/**
 * Queues again the winner pushes a season's close left owed in MongoDB when
 * their job was lost (the enqueue failed, the process died after the commit,
 * Redis lost its data) or ran out of attempts. Every five minutes, after a
 * grace a fresh close is left to its own job. While Redis is unreachable the
 * tick is skipped (the lock fails closed); the pushes stay owed and go out
 * when it returns, inside their window.
 */
@Injectable()
export class SeasonWinnerNoticeSweepTask {
  private readonly logger = new Logger(SeasonWinnerNoticeSweepTask.name);

  constructor(
    private readonly notifier: SeasonWinnerNotifier,
    private readonly cronLock: CronLockService,
  ) {}

  @Cron(CronSchedule.SEASON_WINNER_NOTICE_SWEEP)
  async handleSweep(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.SEASON_WINNER_NOTICE_SWEEP,
      CronLockTtl.QUICK,
      async () => {
        try {
          const queued = await this.notifier.sendOwed();
          if (queued > 0) {
            this.logger.log(`Queued the winner pushes of ${queued} season(s) whose job was lost`);
          }
        } catch (error) {
          this.logger.error(
            `Winner push sweep failed: ${(error as Error).message}`,
            (error as Error).stack,
          );
        }
      },
    );
  }
}
