/**
 * The registration chain of the owner hold (registration-chains.md: a
 * frequent `@Cron` has its slot, a sweep its lock; a listener its events):
 * the service, its listener and its catch-up task are providers of
 * `AvailabilityModule`, the listener hears every status write
 * (`user.status_written`, announced by each writer), and the task runs on `CronSchedule.OWNER_HOLD_SWEEP`
 * under `CronLockName.OWNER_HOLD_SWEEP`. Any of them left out compiles and
 * passes the behaviour spec (`owner-hold.integration.spec.ts`, which wires
 * them by hand), then never runs.
 */
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import {
  USER_STATUS_WRITTEN_EVENT,
  UserStatusWrittenEvent,
} from '../../common/events/user-status.events';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { AvailabilityModule } from '../availability.module';
import { OwnerHoldListener } from '../owner-hold.listener';
import { OwnerHoldService, type OwnerHoldSweepSummary } from '../owner-hold.service';
import { OwnerHoldSweepTask } from '../owner-hold-sweep.task';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

const eventsOf = (handler: object): unknown[] =>
  metadata(EVENT_LISTENER_METADATA, handler).map(entry => (entry as { event: unknown }).event);

describe('Owner hold registration', () => {
  it.each([
    ['the hold', OwnerHoldService],
    ['its listener', OwnerHoldListener],
    ['its catch-up task', OwnerHoldSweepTask],
  ])('AvailabilityModule provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, AvailabilityModule)).toContain(provider);
  });

  it('the listener hears every status write, whoever wrote it', () => {
    expect(eventsOf(OwnerHoldListener.prototype.onStatusWritten)).toEqual([
      USER_STATUS_WRITTEN_EVENT,
    ]);
    expect(USER_STATUS_WRITTEN_EVENT).toBe('user.status_written');
  });

  it('the catch-up runs on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, OwnerHoldSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.OWNER_HOLD_SWEEP });
  });
});

describe('OwnerHoldListener', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('syncs the owner each event names', async () => {
    const syncOwner = jest.fn().mockResolvedValue([]);
    const listener = new OwnerHoldListener({ syncOwner } as unknown as OwnerHoldService);

    await listener.onStatusWritten(new UserStatusWrittenEvent('a'));
    await listener.onStatusWritten(new UserStatusWrittenEvent('b'));

    expect(syncOwner.mock.calls).toEqual([['a'], ['b']]);
  });

  it("a failing sync is logged, never thrown at the administrator's request", async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const syncOwner = jest.fn().mockRejectedValue(new Error('database unavailable'));
    const listener = new OwnerHoldListener({ syncOwner } as unknown as OwnerHoldService);

    await expect(
      listener.onStatusWritten(new UserStatusWrittenEvent('a')),
    ).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(
      'Owner hold sync failed for owner a: database unavailable',
      expect.any(String),
    );
  });
});

describe('OwnerHoldSweepTask', () => {
  let errorLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const wonLock = (): { runExclusive: jest.Mock; cronLock: CronLockService } => {
    const runExclusive = jest.fn(async (_lock: string, _ttl: number, task: () => Promise<void>) => {
      await task();
    });
    return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
  };

  const build = (reconcile: jest.Mock, cronLock: CronLockService): OwnerHoldSweepTask =>
    new OwnerHoldSweepTask({ reconcile } as unknown as OwnerHoldService, cronLock);

  const summary = (over: Partial<OwnerHoldSweepSummary> = {}): OwnerHoldSweepSummary => ({
    held: 0,
    released: 0,
    kept: 0,
    failed: 0,
    ...over,
  });

  it('runs one catch-up under its own lock', async () => {
    const reconcile = jest.fn().mockResolvedValue(summary());
    const { runExclusive, cronLock } = wonLock();

    await build(reconcile, cronLock).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.OWNER_HOLD_SWEEP,
      CronLockTtl.STANDARD,
      expect.any(Function),
    );
    expect(reconcile).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another replica holds the lock', async () => {
    const reconcile = jest.fn();
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await build(reconcile, cronLock).handleSweep();

    expect(reconcile).not.toHaveBeenCalled();
  });

  it.each<[string, Partial<OwnerHoldSweepSummary>]>([
    ['held', { held: 1 }],
    ['released', { released: 1 }],
    ['kept', { kept: 1 }],
    ['failed', { failed: 1 }],
  ])('logs a run that %s a shop, and stays quiet when it did nothing', async (_label, did) => {
    const reconcile = jest
      .fn()
      .mockResolvedValueOnce(summary(did))
      .mockResolvedValueOnce(summary());
    const { cronLock } = wonLock();

    await build(reconcile, cronLock).handleSweep();
    await build(reconcile, cronLock).handleSweep();

    expect(infoLog).toHaveBeenCalledTimes(1);
    const done = summary(did);
    expect(infoLog).toHaveBeenCalledWith(
      `Owner holds: ${done.held} held, ${done.released} released, ${done.kept} kept, ${done.failed} failed`,
    );
  });

  it('logs a failing run and resolves, so the next one still runs', async () => {
    const reconcile = jest.fn().mockRejectedValue(new Error('database unavailable'));

    await expect(build(reconcile, wonLock().cronLock).handleSweep()).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      'Owner hold sweep failed: database unavailable',
      expect.any(String),
    );
  });
});
