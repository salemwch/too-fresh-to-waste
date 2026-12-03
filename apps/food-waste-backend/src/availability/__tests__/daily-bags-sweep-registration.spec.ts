/**
 * The registration chain of the Surprise Bag sweep (registration-chains.md: a
 * frequent `@Cron` has its slot, a sweep its lock): the task is a provider of
 * `AvailabilityModule`, runs on
 * `CronSchedule.DAILY_BAGS_SWEEP` and under `CronLockName.DAILY_BAGS_SWEEP`.
 * A task left out compiles and passes its own specs, then never runs: no
 * alert, no automatic publication. Read from module and decorator metadata;
 * what a run does is proven in `daily-bags-sweep.integration.spec.ts`.
 */
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { AvailabilityModule } from '../availability.module';
import { DailyBagAlertsService } from '../daily-bag-alerts.service';
import { DailyBagsService } from '../daily-bags.service';
import { DailyBagsSweepService, type SweepSummary } from '../daily-bags-sweep.service';
import { DailyBagsSweepTask } from '../daily-bags-sweep.task';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('Surprise Bag sweep registration', () => {
  it.each([
    ['the sweep task', DailyBagsSweepTask],
    ['the sweep', DailyBagsSweepService],
    ['the alerts', DailyBagAlertsService],
    ["today's bags", DailyBagsService],
  ])('AvailabilityModule provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, AvailabilityModule)).toContain(provider);
  });

  it('the sweep runs on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, DailyBagsSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.DAILY_BAGS_SWEEP });
  });
});

describe('DailyBagsSweepTask', () => {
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

  const build = (run: jest.Mock, cronLock: CronLockService): DailyBagsSweepTask =>
    new DailyBagsSweepTask({ run } as unknown as DailyBagsSweepService, cronLock);

  const summary = (over: Partial<SweepSummary> = {}): SweepSummary => ({
    prompts: 0,
    notices: 0,
    published: 0,
    ...over,
  });

  it('runs one sweep under its own lock, with the quick TTL', async () => {
    const run = jest.fn().mockResolvedValue(summary());
    const { runExclusive, cronLock } = wonLock();

    await build(run, cronLock).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.DAILY_BAGS_SWEEP,
      CronLockTtl.QUICK,
      expect.any(Function),
    );
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another replica holds the lock', async () => {
    const run = jest.fn();
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await build(run, cronLock).handleSweep();

    expect(run).not.toHaveBeenCalled();
  });

  it('logs what a run did, and stays quiet when it did nothing', async () => {
    const run = jest
      .fn()
      .mockResolvedValueOnce(summary({ prompts: 1, notices: 2, published: 3 }))
      .mockResolvedValueOnce(summary());
    const { cronLock } = wonLock();

    await build(run, cronLock).handleSweep();
    await build(run, cronLock).handleSweep();

    expect(infoLog).toHaveBeenCalledTimes(1);
    expect(infoLog).toHaveBeenCalledWith('Daily bags: 1 prompt(s), 2 notice(s), 3 published');
  });

  it('logs a failing run and resolves, so the next minute still runs', async () => {
    const run = jest.fn().mockRejectedValue(new Error('database unavailable'));

    await expect(build(run, wonLock().cronLock).handleSweep()).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      'Daily bags sweep failed: database unavailable',
      expect.any(String),
    );
  });
});
