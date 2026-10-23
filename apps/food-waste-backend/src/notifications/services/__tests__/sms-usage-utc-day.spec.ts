/**
 * Twilio usage is read in UTC days and months, whatever zone the server runs
 * in.
 *
 * Twilio dates its usage records by UTC day. The service built "today" with
 * `setHours(0, 0, 0, 0)` and the month with `new Date(year, month, 1)`, both
 * in the server's zone: right only because production happens to run in UTC.
 * Business days elsewhere in the API are Tunis days (`TimezoneUtil` defaults
 * to Africa/Tunis), so these cases also fail if the Tunis day is used here.
 *
 * Jest pins the process to UTC (global-setup-tz.js) and a test cannot move it,
 * so the old server-zone code passes here. It was seen to fail by running this
 * file with the process in Africa/Tunis and that global setup replaced. The
 * helper's own independence from the host zone is proven in a child process by
 * `common/utils/__tests__/timezone.util.spec.ts`.
 *
 * The observable output of a usage read is the `sms.service.usage.metrics`
 * event it emits for the monitoring dashboards.
 */

import { SmsNotificationService } from '../sms-notification.service';

import type { ConfigService } from '@nestjs/config';
import type { EventEmitter2 } from '@nestjs/event-emitter';
import type { Model } from 'mongoose';

import type { RedisService } from '../../../redis/redis.service';
import type { UserDocument } from '../../../users/schemas/user.schema';
import type { OptOutManagerService } from '../opt-out-manager.service';
import type { PhoneValidatorService } from '../phone-validator.service';

jest.mock('twilio');

interface UsageInternals {
  twilioClient: unknown;
  fetchTodaysUsage(): Promise<void>;
  fetchUsageWithCorrectAPI(): Promise<void>;
}

function buildService(usageRecords: unknown[]): { service: UsageInternals; emit: jest.Mock } {
  const config = {
    get: <T>(_key: string, defaultValue?: T): T | undefined => defaultValue,
  } as unknown as ConfigService;
  const emit = jest.fn();

  const service = new SmsNotificationService(
    config,
    {} as PhoneValidatorService,
    {} as OptOutManagerService,
    { emit } as unknown as EventEmitter2,
    { getClient: jest.fn().mockResolvedValue(null) } as unknown as RedisService,
    {} as Model<UserDocument>,
  ) as unknown as UsageInternals;

  // SMS_ENABLED defaults to false, so no real client was built; give it one
  // that answers the usage API the way Twilio does.
  service.twilioClient = {
    usage: { records: { list: jest.fn().mockResolvedValue(usageRecords) } },
  };
  return { service, emit };
}

const reportedUsage = (emit: jest.Mock): unknown[] =>
  emit.mock.calls
    .filter(([event]) => event === 'sms.service.usage.metrics')
    .map(([, payload]) => (payload as { usage: number }).usage);

describe('Twilio usage days are UTC days', () => {
  afterEach(() => {
    jest.useRealTimers();
  });

  it("reads today's UTC record at 23:30 UTC, already tomorrow in Tunis", async () => {
    jest.useFakeTimers({ now: new Date('2026-10-23T23:30:00.000Z') });
    const { service, emit } = buildService([
      { category: 'sms', startDate: '2026-10-23', count: '12', price: '0.5', priceUnit: 'USD' },
    ]);

    await service.fetchTodaysUsage();

    expect(reportedUsage(emit)).toEqual([12]);
  });

  it("does not read yesterday's UTC record as today's", async () => {
    jest.useFakeTimers({ now: new Date('2026-10-24T00:30:00.000Z') });
    const { service, emit } = buildService([
      { category: 'sms', startDate: '2026-10-23', count: '12', price: '0.5', priceUnit: 'USD' },
    ]);

    await service.fetchTodaysUsage();

    expect(reportedUsage(emit)).toEqual([]);
  });

  it("reads this month's UTC record at 23:30 UTC on the last day, already next month in Tunis", async () => {
    jest.useFakeTimers({ now: new Date('2026-10-31T23:30:00.000Z') });
    const { service, emit } = buildService([
      { category: 'sms', startDate: '2026-10-01', count: '340', price: '9', priceUnit: 'USD' },
    ]);

    await service.fetchUsageWithCorrectAPI();

    // Read once by the month query; nothing falls through to today's query.
    expect(reportedUsage(emit)).toEqual([340]);
  });
});
