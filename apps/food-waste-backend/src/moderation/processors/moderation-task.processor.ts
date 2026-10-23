import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { CronLockService } from '../../common/services/cron-lock.service';
import { TimezoneUtil } from '../../common/utils/timezone.util';
import {
  LogLevel,
  LogCategory,
  MODERATION_SYSTEM_ACTOR_ID,
} from '../schemas/moderation-log.schema';
import { ModerationActionService } from '../services/moderation-action.service';
import { ModerationLogService } from '../services/moderation-log.service';

@Injectable()
export class ModerationTaskProcessor {
  private readonly logger = new Logger(ModerationTaskProcessor.name);

  constructor(
    private readonly moderationActionService: ModerationActionService,
    private readonly moderationLogService: ModerationLogService,
    private readonly cronLock: CronLockService,
  ) {}

  /**
   * Process expired moderation actions every hour
   */
  @Cron(CronSchedule.MODERATION_HOURLY)
  async processExpiredActions(): Promise<void> {
    await this.cronLock.runExclusive(
      CronLockName.MODERATION_HOURLY,
      CronLockTtl.STANDARD,
      async () => {
        await this.runExpiredActionProcessing();
      },
    );
  }

  private async runExpiredActionProcessing(): Promise<void> {
    try {
      this.logger.log('Starting expired actions processing...');

      const processedCount = await this.moderationActionService.processExpiredActions();

      this.logger.log(`Processed ${processedCount} expired moderation actions`);

      // Log the cleanup activity
      if (processedCount > 0) {
        await this.moderationLogService.logModerationEvent({
          level: LogLevel.INFO,
          category: LogCategory.SYSTEM_EVENT,
          action: 'EXPIRED_ACTIONS_CLEANUP',
          description: `Processed ${processedCount} expired moderation actions`,
          performedBy: MODERATION_SYSTEM_ACTOR_ID,
          isAutomated: true,
          automationRule: 'expired_actions_cleanup',
          metadata: { processedCount },
        });
      }
    } catch (error) {
      this.logger.error('Failed to process expired actions', error);

      // Log the error
      await this.moderationLogService
        .logModerationEvent({
          level: LogLevel.ERROR,
          category: LogCategory.SYSTEM_EVENT,
          action: 'EXPIRED_ACTIONS_CLEANUP_ERROR',
          description: 'Failed to process expired actions',
          performedBy: MODERATION_SYSTEM_ACTOR_ID,
          isAutomated: true,
          automationRule: 'expired_actions_cleanup',
          metadata: { error: (error as Error).message },
        })
        .catch(() => {
          // If logging fails, at least log to console
          this.logger.error('Failed to log cleanup error to database');
        });
    }
  }

  /**
   * Clean up old moderation logs (older than 1 year) - runs daily at midnight
   */
  @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT)
  async cleanupOldLogs(): Promise<void> {
    // This job performs no writes — the schema's TTL index does the deleting.
    // It is locked anyway so that "every @Cron is wrapped in runExclusive"
    // stays a simple, mechanically checkable invariant (see cron-lock-coverage
    // .spec.ts) rather than a rule with judgement-call exceptions.
    await this.cronLock.runExclusive(
      CronLockName.MODERATION_REPORT_CLEANUP,
      CronLockTtl.QUICK,
      async () => {
        this.logger.log('Old logs cleanup — handled by the TTL index, nothing to do');
        await Promise.resolve();
      },
    );
  }

  /**
   * Generate daily moderation summary - runs every day at 1 AM
   */
  @Cron('0 1 * * *')
  async generateDailyModerationSummary(): Promise<void> {
    await this.cronLock.runExclusive(CronLockName.MODERATION_DAILY, CronLockTtl.HEAVY, async () => {
      await this.runDailyModerationSummary();
    });
  }

  private async runDailyModerationSummary(): Promise<void> {
    try {
      this.logger.log('Generating daily moderation summary...');

      // Yesterday as a Tunis day, not the server's (UTC in production). Both
      // bounds are inclusive, so it ends at yesterday's last millisecond: ending
      // at today's midnight counted a log at exactly 00:00 in two summaries.
      const yesterday = TimezoneUtil.addDays(new Date(), -1);
      const from = TimezoneUtil.getStartOfDay(yesterday);
      const to = TimezoneUtil.getEndOfDay(yesterday);

      const stats = await this.moderationLogService.getModerationStatistics(from, to);

      // The summary is this job's whole output: saved, or the job failed.
      await this.moderationLogService.recordModerationEvent({
        level: LogLevel.INFO,
        category: LogCategory.SYSTEM_EVENT,
        action: 'DAILY_MODERATION_SUMMARY',
        description: `Daily moderation summary generated`,
        performedBy: MODERATION_SYSTEM_ACTOR_ID,
        isAutomated: true,
        automationRule: 'daily_summary',
        metadata: {
          date: TimezoneUtil.getCalendarDay(from),
          ...stats,
        },
        tags: ['daily-summary', 'statistics'],
      });

      this.logger.log(`Daily summary generated: ${stats.totalActions} total actions`);
    } catch (error) {
      this.logger.error(
        `Failed to generate daily summary: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
