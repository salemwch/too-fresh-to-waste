import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { Job } from 'bull';

import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import {
  SeasonWinnerNotifier,
  type SeasonWinnerNoticeJob,
} from '../services/season-winner-notifier.service';
import { SEASON_WINNER_NOTICE_JOB } from '../voting.constants';

/**
 * Sends a closed season's owed winner pushes, on the notifications queue.
 * Queued by the close (the punctual path) and by the sweep (the durable path);
 * both under the season's job id, so at most one runs at a time. A throw is a
 * push FCM did not take: Bull retries, and the winners already told are
 * skipped. Concurrency 1: a season closes a few times a year.
 */
@Injectable()
@Processor(NOTIFICATION_QUEUE)
export class SeasonWinnerNoticeProcessor {
  constructor(private readonly notifier: SeasonWinnerNotifier) {}

  @Process(SEASON_WINNER_NOTICE_JOB)
  async handle(job: Job<SeasonWinnerNoticeJob>): Promise<void> {
    await this.notifier.deliver(job.data.cycleId);
  }
}
