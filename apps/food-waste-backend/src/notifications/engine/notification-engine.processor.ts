import { Process, Processor } from '@nestjs/bull';
import { Injectable } from '@nestjs/common';
import { Job } from 'bull';

import {
  ENGINE_SEND_JOB,
  type EngineSendJob,
  NOTIFICATION_QUEUE,
} from '../notifications.constants';

import { NotificationEngine } from './notification-engine.service';

/**
 * Runs one planned push (`NotificationEngine.process`) on the notifications
 * queue. Queued by `plan`, by a hold until quiet hours end, by a retry and by
 * the sweep, each under the row's due-time job id, so the same row and due
 * time never wait twice. One attempt (ENGINE_SEND_JOB_OPTIONS): the row is
 * the state and retries on its own schedule, so a job that throws costs at
 * most the sweep's five minutes. Concurrency 1, Bull's default; plan 1C sizes
 * it with the waves.
 */
@Injectable()
@Processor(NOTIFICATION_QUEUE)
export class NotificationEngineProcessor {
  constructor(private readonly engine: NotificationEngine) {}

  @Process(ENGINE_SEND_JOB)
  async handle(job: Job<EngineSendJob>): Promise<void> {
    await this.engine.process(job.data.sendId);
  }
}
