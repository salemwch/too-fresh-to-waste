/**
 * The reconciliation job reports to its Sentry cron monitor (audit F-09).
 * A real Sentry client runs with a transport that records envelopes, so these
 * tests assert the check-ins the SDK actually sends, not calls to a mock.
 */
import * as Sentry from '@sentry/node';

import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { KonnectOrderService } from '../services/konnect-order.service';

import {
  PaymentReconciliationTask,
  RECONCILIATION_MONITOR_SLUG,
  RECONCILIATION_SCHEDULE,
  RECONCILIATION_TIMEZONE,
} from './payment-reconciliation.task';

interface CheckIn {
  monitor_slug: string;
  status: string;
  monitor_config?: { schedule: { type: string; value: string }; timezone?: string };
}

const checkIns: CheckIn[] = [];

/** A model whose `find(...).limit(...)` resolves to `rows`, or rejects with `error`. */
const modelReturning = (rows: unknown[], error?: Error) => ({
  find: () => ({
    limit: async () => {
      if (error !== undefined) {
        throw error;
      }
      const result = await Promise.resolve(rows);
      return result;
    },
  }),
  findByIdAndUpdate: async () => {
    const result = await Promise.resolve({});
    return result;
  },
});

const lockThat = (wins: boolean) =>
  ({
    runExclusive: async (_name: string, _ttl: number, fn: () => Promise<void>) => {
      if (wins) {
        await fn();
      }
    },
  }) as unknown as CronLockService;

const taskWith = (attemptModel: unknown, lock: CronLockService) =>
  new PaymentReconciliationTask(
    attemptModel as never,
    modelReturning([]) as never,
    { handleOrderWebhook: jest.fn() } as unknown as KonnectOrderService,
    lock,
  );

describe('PaymentReconciliationTask Sentry cron monitor', () => {
  beforeAll(() => {
    Sentry.init({
      dsn: 'https://public@o0.ingest.sentry.io/0',
      environment: 'test',
      defaultIntegrations: false,
      skipOpenTelemetrySetup: true,
      transport: () => ({
        send: async (envelope: unknown) => {
          const [, items] = envelope as [unknown, Array<[{ type: string }, unknown]>];
          for (const [header, payload] of items) {
            if (header.type === 'check_in') {
              checkIns.push(payload as CheckIn);
            }
          }
          const response = await Promise.resolve({});
          return response;
        },
        flush: async () => {
          const flushed = await Promise.resolve(true);
          return flushed;
        },
      }),
    });
  });

  afterAll(async () => {
    await Sentry.close();
  });

  beforeEach(() => {
    checkIns.length = 0;
  });

  it('reports a run that finishes as ok, on the schedule the job actually runs on', async () => {
    await taskWith(modelReturning([]), lockThat(true)).reconcilePendingPayments();
    await Sentry.flush(1000);

    expect(checkIns.map(c => [c.monitor_slug, c.status])).toEqual([
      [RECONCILIATION_MONITOR_SLUG, 'in_progress'],
      [RECONCILIATION_MONITOR_SLUG, 'ok'],
    ]);
    // The monitor expects a check-in on the same cron line the scheduler uses.
    const scheduled = Reflect.getMetadata(
      'SCHEDULE_CRON_OPTIONS', // @nestjs/schedule's metadata key for @Cron
      PaymentReconciliationTask.prototype.reconcilePendingPayments,
    ) as { cronTime: string; timeZone: string };
    expect(checkIns[0]?.monitor_config).toEqual(
      expect.objectContaining({
        schedule: { type: 'crontab', value: scheduled.cronTime },
        timezone: scheduled.timeZone,
      }),
    );
    expect([scheduled.cronTime, scheduled.timeZone]).toEqual([
      RECONCILIATION_SCHEDULE,
      RECONCILIATION_TIMEZONE,
    ]);
  });

  it('reports a run that fails as an error, so a broken reconciliation raises an issue', async () => {
    const failing = modelReturning([], new Error('database unavailable'));

    await expect(taskWith(failing, lockThat(true)).reconcilePendingPayments()).rejects.toThrow(
      'database unavailable',
    );
    await Sentry.flush(1000);

    expect(checkIns.map(c => c.status)).toEqual(['in_progress', 'error']);
  });

  it('does not report from a process that did not win the lock, since it did not run', async () => {
    await taskWith(modelReturning([]), lockThat(false)).reconcilePendingPayments();
    await Sentry.flush(1000);

    expect(checkIns).toEqual([]);
  });

  it('runs in its CronSchedule slot, the value the monitor reports', () => {
    // Off second 0 by minute only: Sentry's crontab has no seconds field.
    expect(RECONCILIATION_SCHEDULE).toBe(CronSchedule.PAYMENT_RECONCILIATION);
    expect(RECONCILIATION_SCHEDULE.split(' ')).toHaveLength(5);
  });
});
