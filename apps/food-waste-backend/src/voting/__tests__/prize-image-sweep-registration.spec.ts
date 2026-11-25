/**
 * The registration chain of the daily prize picture sweep
 * (registration-chains.md): a cleanup service and a task with its cron slot
 * and lock. A task left out of `VotingModule` compiles and passes its own
 * specs, and then never runs: unused pictures stay in storage for ever. Read
 * from module and decorator metadata. What the sweep deletes is proven in
 * `prize-image-upload.integration.spec.ts`.
 */
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import {
  PrizeImageCleanupService,
  type PrizeImageSweepResult,
} from '../services/prize-image-cleanup.service';
import { PrizeImageSweepTask } from '../tasks/prize-image-sweep.task';
import { VotingModule } from '../voting.module';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('prize picture sweep registration', () => {
  it.each([
    ['the cleanup service', PrizeImageCleanupService],
    ['the sweep task', PrizeImageSweepTask],
  ])('VotingModule provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, VotingModule)).toContain(provider);
  });

  it('the sweep runs on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, PrizeImageSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.PRIZE_IMAGE_SWEEP });
  });
});

describe('PrizeImageSweepTask', () => {
  let errorLog: jest.SpyInstance;
  let infoLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    infoLog = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  const wonLock = (): { runExclusive: jest.Mock; cronLock: CronLockService } => {
    const runExclusive = jest.fn(async (_lock: string, _ttl: number, task: () => Promise<void>) => {
      await task();
    });
    return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
  };

  const build = (sweep: jest.Mock, cronLock: CronLockService): PrizeImageSweepTask =>
    new PrizeImageSweepTask({ sweep } as unknown as PrizeImageCleanupService, cronLock);

  const result = (over: Partial<PrizeImageSweepResult> = {}): PrizeImageSweepResult => ({
    deleted: 0,
    kept: 0,
    failures: 0,
    undated: 0,
    ...over,
  });

  it('runs one sweep under its own lock (which also applies PROCESS_ROLE)', async () => {
    const sweep = jest.fn().mockResolvedValue(result({ deleted: 2 }));
    const { runExclusive, cronLock } = wonLock();

    await build(sweep, cronLock).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.PRIZE_IMAGE_SWEEP,
      CronLockTtl.STANDARD,
      expect.any(Function),
    );
    expect(sweep).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another worker holds the lock', async () => {
    const sweep = jest.fn();
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await build(sweep, cronLock).handleSweep();

    expect(sweep).not.toHaveBeenCalled();
  });

  it('names the deleted, the failed and the undated in its log line', async () => {
    const sweep = jest.fn().mockResolvedValue(result({ deleted: 3, failures: 1, undated: 2 }));

    await build(sweep, wonLock().cronLock).handleSweep();

    expect(infoLog).toHaveBeenCalledWith(
      'Prize picture sweep: 3 unused picture(s) deleted, 1 left for the next day, 2 skipped with no readable date',
    );
  });

  it.each<[string, Partial<PrizeImageSweepResult>]>([
    ['only undated objects', { undated: 1, kept: 1 }],
    ['only failures', { failures: 1 }],
  ])('logs a sweep with %s', async (_label, over) => {
    const sweep = jest.fn().mockResolvedValue(result(over));

    await build(sweep, wonLock().cronLock).handleSweep();

    expect(infoLog).toHaveBeenCalledTimes(1);
  });

  it('stays quiet when nothing was deleted, failed or skipped', async () => {
    const sweep = jest.fn().mockResolvedValue(result({ kept: 4 }));

    await build(sweep, wonLock().cronLock).handleSweep();

    expect(infoLog).not.toHaveBeenCalled();
  });

  it('logs a failing sweep and resolves, so the next day still runs', async () => {
    const sweep = jest.fn().mockRejectedValue(new Error('storage unavailable'));

    await expect(build(sweep, wonLock().cronLock).handleSweep()).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('storage unavailable'),
      expect.any(String),
    );
  });
});
