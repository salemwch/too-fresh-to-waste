/**
 * The registration chain of the order-issues module (registration-chains.md):
 * a provider with a @Cron or @OnEvent does nothing unless the module lists it,
 * and the compiler never notices a missing entry. Read from the decorators'
 * own metadata, plus the sweep task's lock contract run for real.
 */
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { UsersModule } from '../../users/user.module';
import { OrderIssuesAdminUserEventsListener } from '../listeners/admin-user-events.listener';
import { OrderIssuesController } from '../order-issues.controller';
import { REFUND_CASE_OPENED } from '../order-issues.events';
import { OrderIssuesModule } from '../order-issues.module';
import { OrderIssuesPrivacyService } from '../order-issues-privacy.service';
import { OrderIssuesService } from '../order-issues.service';
import { SupportCaseMailerService } from '../support-case-mailer.service';
import { PrivateUploadSweepTask } from '../private-upload-sweep.task';
import { SupportEmailSweepTask } from '../support-email-sweep.task';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('OrderIssuesModule registration', () => {
  it.each([
    ['the support-email sweep (its @Cron runs only if provided)', SupportEmailSweepTask],
    ['the private-upload sweep (orphan photos, unfinished erasures)', PrivateUploadSweepTask],
    ['the mailer (its @OnEvent refund-case listener)', SupportCaseMailerService],
    ['the account-deletion listener', OrderIssuesAdminUserEventsListener],
    ['the privacy service', OrderIssuesPrivacyService],
    ['the report service', OrderIssuesService],
  ])('provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, OrderIssuesModule)).toContain(provider);
  });

  it('exposes the controller and exports what UsersModule needs', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS, OrderIssuesModule)).toContain(
      OrderIssuesController,
    );
    expect(metadata(MODULE_METADATA.EXPORTS, OrderIssuesModule)).toContain(
      OrderIssuesPrivacyService,
    );
    expect(metadata(MODULE_METADATA.IMPORTS, UsersModule)).toContain(OrderIssuesModule);
  });

  it('the sweeps are scheduled on their own cron slots', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SupportEmailSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.SUPPORT_EMAIL_SWEEP });
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, PrivateUploadSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.PRIVATE_UPLOAD_SWEEP });
  });

  it('the listeners are bound to their events', () => {
    expect(
      Reflect.getMetadata(
        EVENT_LISTENER_METADATA,
        SupportCaseMailerService.prototype.onRefundCaseOpened,
      ),
    ).toEqual([expect.objectContaining({ event: REFUND_CASE_OPENED })]);
    expect(
      Reflect.getMetadata(
        EVENT_LISTENER_METADATA,
        OrderIssuesAdminUserEventsListener.prototype.handleUserDeletedLegacy,
      ),
    ).toEqual([expect.objectContaining({ event: 'admin.user.deleted' })]);
  });
});

describe('SupportEmailSweepTask', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const wonLock = () => {
    const runExclusive = jest.fn(async (_name: string, _ttl: number, task: () => Promise<void>) => {
      const result = await task();
      return result;
    });
    return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
  };

  it('runs one sweep under its own lock, with a TTL longer than a whole tick', async () => {
    const mailer = { sendDue: jest.fn().mockResolvedValue(3) };
    const { runExclusive, cronLock } = wonLock();

    await new SupportEmailSweepTask(mailer as never, cronLock).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.SUPPORT_EMAIL_SWEEP,
      CronLockTtl.STANDARD,
      expect.any(Function),
    );
    expect(mailer.sendDue).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another replica holds the lock', async () => {
    const mailer = { sendDue: jest.fn() };
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await new SupportEmailSweepTask(mailer as never, cronLock).handleSweep();

    expect(mailer.sendDue).not.toHaveBeenCalled();
  });

  it('logs a failing sweep and resolves, so the next tick still runs', async () => {
    const mailer = { sendDue: jest.fn().mockRejectedValue(new Error('mongo unavailable')) };

    await expect(
      new SupportEmailSweepTask(mailer as never, wonLock().cronLock).handleSweep(),
    ).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('mongo unavailable'),
      expect.any(String),
    );
  });
});

describe('PrivateUploadSweepTask', () => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => jest.restoreAllMocks());

  const result = { orphansDeleted: 1, intentsSettled: 0, erasuresCompleted: 0, failures: 0 };

  it('runs one sweep under its own lock', async () => {
    const privacy = { sweep: jest.fn().mockResolvedValue(result) };
    const runExclusive = jest.fn(async (_n: string, _t: number, task: () => Promise<void>) => {
      const r = await task();
      return r;
    });

    await new PrivateUploadSweepTask(
      privacy as never,
      {
        runExclusive,
      } as unknown as CronLockService,
    ).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.PRIVATE_UPLOAD_SWEEP,
      CronLockTtl.STANDARD,
      expect.any(Function),
    );
    expect(privacy.sweep).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another replica holds the lock', async () => {
    const privacy = { sweep: jest.fn() };
    await new PrivateUploadSweepTask(
      privacy as never,
      {
        runExclusive: jest.fn().mockResolvedValue(undefined),
      } as unknown as CronLockService,
    ).handleSweep();
    expect(privacy.sweep).not.toHaveBeenCalled();
  });

  it('logs a failing sweep and resolves, so the next tick still runs', async () => {
    const privacy = { sweep: jest.fn().mockRejectedValue(new Error('mongo unavailable')) };
    const runExclusive = jest.fn(async (_n: string, _t: number, task: () => Promise<void>) => {
      const r = await task();
      return r;
    });
    await expect(
      new PrivateUploadSweepTask(
        privacy as never,
        {
          runExclusive,
        } as unknown as CronLockService,
      ).handleSweep(),
    ).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('mongo unavailable'),
      expect.any(String),
    );
  });
});
