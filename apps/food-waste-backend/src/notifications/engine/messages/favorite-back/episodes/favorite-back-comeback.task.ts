import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../../../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../../../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../../../../common/services/cron-lock.service';
import { SentryService } from '../../../../../common/services/sentry.service';
import { EngineSettingsService } from '../../../settings/engine-settings.service';

import { ComebackEpisodes } from './comeback-episodes';
import { tickSettings } from './tick-settings';
import { WavePlanner } from './wave-planner';

const errorOf = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/**
 * Favourite-back comebacks, every minute (plan 1C), on one replica at a time:
 * committed comeback stamps become episodes (`ComebackEpisodes.discover`),
 * then due episodes plan their next wave (`WavePlanner.runDue`). With the
 * flag on, both read the tick's one settings read; when it fails, neither
 * step does anything (fail closed) and Sentry is told. With the flag off,
 * neither reads the settings: discovery records the off and the due
 * episodes end `flag_off`. A step that fails for another reason is
 * reported and does not stop the other: the next tick tries again from
 * MongoDB. While Redis is unreachable the tick is skipped (the lock fails
 * closed).
 */
@Injectable()
export class FavoriteBackComebackTask {
  private readonly logger = new Logger(FavoriteBackComebackTask.name);

  constructor(
    private readonly episodes: ComebackEpisodes,
    private readonly waves: WavePlanner,
    private readonly engineSettings: EngineSettingsService,
    private readonly cronLock: CronLockService,
    private readonly sentry: SentryService,
  ) {}

  @Cron(CronSchedule.FAVORITE_BACK_COMEBACKS)
  async handleTick(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.FAVORITE_BACK_COMEBACKS,
      CronLockTtl.QUICK,
      async () => {
        await this.tick(new Date());
      },
    );
  }

  /** One tick at `now`: discovery, then the waves. Never throws. */
  async tick(now: Date): Promise<void> {
    const settings = tickSettings(this.engineSettings);
    await this.step('discover', async () => {
      const { created, superseded } = await this.episodes.discover(now, settings);
      if (created > 0 || superseded > 0) {
        this.logger.log(`Comebacks: ${created} episode(s) opened, ${superseded} superseded`);
      }
    });
    await this.step('waves', async () => {
      const { claimed, planned, stopped } = await this.waves.runDue(now, settings);
      if (claimed > 0) {
        this.logger.log(
          `Comeback waves: ${claimed} episode(s), ${planned} push(es) planned, ${stopped} stopped`,
        );
      }
    });
  }

  private async step(name: 'discover' | 'waves', work: () => Promise<void>): Promise<void> {
    try {
      await work();
    } catch (error) {
      const failure = errorOf(error);
      this.logger.error(`Favourite-back comebacks (${name}) failed: ${failure.message}`);
      this.sentry.captureException(failure, { favoriteBackComebacks: { step: name } });
    }
  }
}
