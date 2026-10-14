/**
 * The queued job only identifies the order; the service decides whether a
 * reminder is still due. A job queued before this change carries extra fields
 * that must be ignored, not trusted.
 */
import { PickupReminderProcessor, type PickupReminderJobData } from './pickup-reminder.processor';

import type { Job } from 'bull';
import type { PickupReminderService } from '../services/pickup-reminder.service';

const jobFor = (data: Partial<PickupReminderJobData>) => ({ data }) as Job<PickupReminderJobData>;

describe('PickupReminderProcessor', () => {
  it('sends through the service by order id, ignoring the stale fields an old job carries', async () => {
    const sendIfDue = jest.fn().mockResolvedValue(true);
    const processor = new PickupReminderProcessor({
      sendIfDue,
    } as unknown as PickupReminderService);

    await processor.handlePickupReminder(
      jobFor({
        orderId: 'order-1',
        customerId: 'someone-else',
        establishmentName: 'Old name',
        offerTitle: 'Old title',
        availableUntil: '2020-01-01T00:00:00.000Z',
      }),
    );

    expect(sendIfDue).toHaveBeenCalledWith('order-1');
    expect(sendIfDue).toHaveBeenCalledTimes(1);
  });

  it('completes the job without retrying when nothing is due', async () => {
    const sendIfDue = jest.fn().mockResolvedValue(false);
    const processor = new PickupReminderProcessor({
      sendIfDue,
    } as unknown as PickupReminderService);

    // Resolving marks the job complete; a throw would make Bull retry a
    // reminder that is already sent or no longer wanted.
    await expect(
      processor.handlePickupReminder(jobFor({ orderId: 'order-2' })),
    ).resolves.toBeUndefined();
  });
});
