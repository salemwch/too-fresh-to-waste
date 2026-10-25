import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { Job } from 'bull';

import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
import {
  REVIEW_OWNER_NOTICE_JOB,
  ReviewOwnerNotifier,
  type ReviewOwnerNoticeJob,
} from '../review-owner-notifier.service';

export type { ReviewOwnerNoticeJob };

/**
 * Delivers one review's owed new-review email, on the notifications queue.
 * Queued by the claim (the punctual path) and by the sweep (the durable path,
 * for a job that was lost); both under the review's job id, so at most one
 * runs at a time. A throw is a recipient the provider did not take: Bull
 * retries, and those already mailed are skipped.
 *
 * Concurrency 1, on top of the queue's own: one review's notice is a few
 * emails, and there are a handful an hour.
 */
@Injectable()
@Processor(NOTIFICATION_QUEUE)
export class ReviewOwnerNoticeProcessor {
  constructor(private readonly notifier: ReviewOwnerNotifier) {}

  @Process(REVIEW_OWNER_NOTICE_JOB)
  async handle(job: Job<ReviewOwnerNoticeJob>): Promise<void> {
    await this.notifier.deliver(job.data.reviewId);
  }
}
