/**
 * The durable-deadline sweeps share one contract, driven from one table
 * so they cannot drift (testing.md rule 6):
 *
 * - each runs under its own lock name, so replicas never run it twice in a tick;
 * - a lost lock means the service is not called at all;
 * - a failing service is logged and swallowed, so the scheduler keeps the
 *   next tick and a rejected promise never reaches @nestjs/schedule.
 *
 * What each service does is covered against a real MongoDB in the
 * *.integration.spec.ts next to it.
 */
import { Logger } from '@nestjs/common';

import { EstablishmentReactivationTask } from '../../../admin/tasks/establishment-reactivation.task';
import { DailyBagsSweepTask } from '../../../availability/daily-bags-sweep.task';
import { DeliveryTimeoutSweepTask } from '../../../drivers/tasks/delivery-timeout-sweep.task';
import { OrderCompletionSweepTask } from '../../../loyalty/tasks/order-completion-sweep.task';
import { OwedOrderPointsSweepTask } from '../../../loyalty/tasks/owed-order-points-sweep.task';
import { NotificationEngineSweepTask } from '../../../notifications/engine/notification-engine-sweep.task';
import { PickupReminderSweepTask } from '../../../orders/tasks/pickup-reminder-sweep.task';
import { CronLockName, CronLockTtl } from '../../constants/cron-lock.constant';

import type { CronLockService } from '../cron-lock.service';

interface Sweep {
  name: string;
  lock: string;
  build: (
    service: Record<string, jest.Mock>,
    cronLock: CronLockService,
  ) => { run: () => Promise<void> };
  method: string;
  /** The lock TTL; the quick one unless a run can take longer. */
  ttl?: number;
}

const SWEEPS: Sweep[] = [
  {
    name: 'DeliveryTimeoutSweepTask',
    lock: CronLockName.DELIVERY_TIMEOUT_SWEEP,
    method: 'releaseOverdueAssignments',
    build: (service, cronLock) => {
      const task = new DeliveryTimeoutSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
  {
    name: 'PickupReminderSweepTask',
    lock: CronLockName.PICKUP_REMINDER_SWEEP,
    method: 'sendDueReminders',
    build: (service, cronLock) => {
      const task = new PickupReminderSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
  {
    name: 'EstablishmentReactivationTask',
    lock: CronLockName.ESTABLISHMENT_REACTIVATION,
    method: 'reactivateDueEstablishments',
    build: (service, cronLock) => {
      const task = new EstablishmentReactivationTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleReactivation();
        },
      };
    },
  },
  {
    name: 'OrderCompletionSweepTask',
    lock: CronLockName.LOYALTY_ORDER_COMPLETION_SWEEP,
    method: 'retryDueOrderCompletions',
    build: (service, cronLock) => {
      const task = new OrderCompletionSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
  {
    name: 'OwedOrderPointsSweepTask',
    lock: CronLockName.LOYALTY_OWED_ORDER_SWEEP,
    method: 'payOwedOrders',
    ttl: CronLockTtl.STANDARD,
    build: (service, cronLock) => {
      const task = new OwedOrderPointsSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
  {
    name: 'DailyBagsSweepTask',
    lock: CronLockName.DAILY_BAGS_SWEEP,
    method: 'run',
    build: (service, cronLock) => {
      const task = new DailyBagsSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
  {
    name: 'NotificationEngineSweepTask',
    lock: CronLockName.NOTIFICATION_ENGINE_SWEEP,
    method: 'sweep',
    build: (service, cronLock) => {
      const task = new NotificationEngineSweepTask(service as never, cronLock);
      return {
        run: async () => {
          await task.handleSweep();
        },
      };
    },
  },
];

describe.each(SWEEPS)('$name', ({ lock, method, build, ttl }) => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  /** A lock that is won, running the task as CronLockService does. */
  const wonLock = () => {
    const runExclusive = jest.fn(async (_name: string, _ttl: number, task: () => Promise<void>) => {
      const result = await task();
      return result;
    });
    return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
  };

  it('runs the service once under its own lock name, with its TTL', async () => {
    const service = { [method]: jest.fn().mockResolvedValue(2) };
    const { runExclusive, cronLock } = wonLock();

    await build(service, cronLock).run();

    expect(runExclusive).toHaveBeenCalledWith(lock, ttl ?? CronLockTtl.QUICK, expect.any(Function));
    expect(service[method]).toHaveBeenCalledTimes(1);
  });

  it('does not call the service when another replica holds the lock', async () => {
    const service = { [method]: jest.fn() };
    // runExclusive resolves without running the task when the lock is lost.
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await build(service, cronLock).run();

    expect(service[method]).not.toHaveBeenCalled();
  });

  it('logs a failing service and resolves, so the next tick still runs', async () => {
    const service = { [method]: jest.fn().mockRejectedValue(new Error('mongo unavailable')) };
    const { cronLock } = wonLock();

    await expect(build(service, cronLock).run()).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('mongo unavailable'),
      expect.any(String),
    );
  });
});
