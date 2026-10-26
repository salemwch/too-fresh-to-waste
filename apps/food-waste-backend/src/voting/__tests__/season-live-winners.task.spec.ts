/**
 * SeasonLiveWinnersTask - the two jobs behind concept D: the live winners the
 * leaderboard's chips and the progress card read, and the last-week qualify
 * reminders. Each runs on its own cron slot under its own lock; a failure is
 * logged and the tick resolves, so the next one still runs. What each job does
 * is the season-progress integration spec.
 */
import { Logger } from '@nestjs/common';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import type { SeasonProgressService } from '../services/season-progress.service';
import type { SeasonQualifyReminderService } from '../services/season-qualify-reminder.service';
import { SeasonLiveWinnersTask } from '../tasks/season-live-winners.task';

const wonLock = (): { runExclusive: jest.Mock; cronLock: CronLockService } => {
  const runExclusive = jest.fn(async (_lock: string, _ttl: number, task: () => Promise<void>) => {
    await task();
  });
  return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
};
const lostLock = (): CronLockService =>
  ({ runExclusive: jest.fn().mockResolvedValue(undefined) }) as unknown as CronLockService;

const build = (
  progress: Partial<SeasonProgressService>,
  reminders: Partial<SeasonQualifyReminderService>,
  cronLock: CronLockService,
) =>
  new SeasonLiveWinnersTask(
    progress as SeasonProgressService,
    reminders as SeasonQualifyReminderService,
    cronLock,
  );

let errorLog: jest.SpyInstance;

beforeEach(() => {
  errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
});

describe('SeasonLiveWinnersTask', () => {
  it('runs each job on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SeasonLiveWinnersTask.prototype.refreshWinners),
    ).toMatchObject({ cronTime: CronSchedule.SEASON_LIVE_WINNERS });
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SeasonLiveWinnersTask.prototype.sendReminders),
    ).toMatchObject({ cronTime: CronSchedule.SEASON_QUALIFY_REMINDER });
  });

  it('refreshes the live winners under its lock, and only that', async () => {
    const progress = { refreshLiveWinners: jest.fn().mockResolvedValue(3) };
    const reminders = { remindDue: jest.fn() };
    const { runExclusive, cronLock } = wonLock();

    await build(progress, reminders, cronLock).refreshWinners();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.SEASON_LIVE_WINNERS,
      CronLockTtl.STANDARD,
      expect.any(Function),
    );
    expect(progress.refreshLiveWinners).toHaveBeenCalledTimes(1);
    expect(reminders.remindDue).not.toHaveBeenCalled();
  });

  it('reminds at the current time under its own lock, and only that', async () => {
    const progress = { refreshLiveWinners: jest.fn() };
    let remindedAt: Date | undefined;
    const reminders = {
      remindDue: jest.fn(async (now: Date = new Date()) => {
        remindedAt = now;
        await Promise.resolve();
        return 1;
      }),
    };
    const { runExclusive, cronLock } = wonLock();
    const before = Date.now();

    await build(progress, reminders, cronLock).sendReminders();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.SEASON_QUALIFY_REMINDER,
      CronLockTtl.QUICK,
      expect.any(Function),
    );
    // A stale or fixed clock would remind the wrong week.
    expect(remindedAt?.getTime()).toBeGreaterThanOrEqual(before);
    expect(remindedAt?.getTime()).toBeLessThanOrEqual(Date.now());
    expect(progress.refreshLiveWinners).not.toHaveBeenCalled();
  });

  it('does nothing when another worker holds the lock', async () => {
    const progress = { refreshLiveWinners: jest.fn() };
    const reminders = { remindDue: jest.fn() };
    const task = build(progress, reminders, lostLock());

    await task.refreshWinners();
    await task.sendReminders();

    expect(progress.refreshLiveWinners).not.toHaveBeenCalled();
    expect(reminders.remindDue).not.toHaveBeenCalled();
  });

  it.each([
    ['refreshWinners', 'Live winners refresh failed'],
    ['sendReminders', 'Season qualify reminders failed'],
  ] as const)('%s logs a failure and resolves, so the next tick still runs', async (job, log) => {
    const progress = { refreshLiveWinners: jest.fn().mockRejectedValue(new Error('redis down')) };
    const reminders = { remindDue: jest.fn().mockRejectedValue(new Error('redis down')) };

    await expect(build(progress, reminders, wonLock().cronLock)[job]()).resolves.toBeUndefined();

    expect(errorLog).toHaveBeenCalledWith(expect.stringContaining(log), expect.anything());
  });
});
