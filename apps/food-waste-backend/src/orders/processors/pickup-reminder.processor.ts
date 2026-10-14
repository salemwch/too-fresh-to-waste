import { Process, Processor } from '@nestjs/bull';
import { Injectable, Logger } from '@nestjs/common';
import { Job } from 'bull';

import { QueueConcurrency } from '../../common/constants/queue-concurrency.constant';
import { PickupReminderService } from '../services/pickup-reminder.service';

/**
 * Job payload. Only `orderId` is read: the service reloads the order so a
 * cancelled or collected order is never reminded. The other fields stay so
 * jobs queued before this change still parse.
 */
export interface PickupReminderJobData {
  orderId: string;
  customerId: string;
  establishmentName: string;
  offerTitle: string;
  availableUntil: string;
}

/**
 * The punctual path of the 2-hour reminder: a delayed job scheduled when the
 * order is created. The durable path is PickupReminderSweepTask; both send
 * through PickupReminderService.sendIfDue, which sends at most once.
 */
@Injectable()
@Processor('pickup-reminders')
export class PickupReminderProcessor {
  private readonly logger = new Logger(PickupReminderProcessor.name);

  constructor(private readonly pickupReminders: PickupReminderService) {}

  @Process({ name: 'send-2h-reminder', concurrency: QueueConcurrency.PICKUP_REMINDERS })
  async handlePickupReminder(job: Job<PickupReminderJobData>): Promise<void> {
    const sent = await this.pickupReminders.sendIfDue(job.data.orderId);
    if (!sent) {
      this.logger.debug(
        `Pickup reminder for order ${job.data.orderId} skipped: not due, already sent, or the order moved on`,
      );
    }
  }
}
