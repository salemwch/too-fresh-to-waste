/**
 * The registration chain of the owed notices (registration-chains.md): the
 * merchant's new-review email and the season winner push are each a notifier,
 * a processor on the notifications queue and a sweep task. A processor or a
 * sweep left out of its module compiles and passes its own specs, and then
 * never runs: the notice stays owed for ever. Read from module and decorator
 * metadata. Their behaviour is the two durability integration specs.
 */
import { BullModule } from '@nestjs/bull';
import { Logger } from '@nestjs/common';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronLockName, CronLockTtl } from '../../common/constants/cron-lock.constant';
import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { ReviewOwnerNoticeProcessor } from '../../reviews/processors/review-owner-notice.processor';
import { ReviewOwnerNotifier } from '../../reviews/review-owner-notifier.service';
import { ReviewsModule } from '../../reviews/reviews.module';
import { ReviewOwnerNoticeSweepTask } from '../../reviews/tasks/review-owner-notice-sweep.task';
import { SeasonWinnerNoticeProcessor } from '../../voting/processors/season-winner-notice.processor';
import { SeasonWinnerNotifier } from '../../voting/services/season-winner-notifier.service';
import { SeasonWinnerNoticeSweepTask } from '../../voting/tasks/season-winner-notice-sweep.task';
import { VotingModule } from '../../voting/voting.module';
import { NotificationsModule } from '../notifications.module';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('owed notice registration', () => {
  it('NotificationsModule shares its queue, so the notices use the one queue', () => {
    expect(metadata(MODULE_METADATA.EXPORTS, NotificationsModule)).toContain(BullModule);
    expect(metadata(MODULE_METADATA.IMPORTS, ReviewsModule)).toContain(NotificationsModule);
    expect(metadata(MODULE_METADATA.IMPORTS, VotingModule)).toContain(NotificationsModule);
  });

  it.each([
    ['the new-review notifier', ReviewsModule, ReviewOwnerNotifier],
    ['the new-review job processor', ReviewsModule, ReviewOwnerNoticeProcessor],
    ['the new-review sweep', ReviewsModule, ReviewOwnerNoticeSweepTask],
    ['the winner notifier', VotingModule, SeasonWinnerNotifier],
    ['the winner job processor', VotingModule, SeasonWinnerNoticeProcessor],
    ['the winner sweep', VotingModule, SeasonWinnerNoticeSweepTask],
  ])('provides %s', (_label, module, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, module)).toContain(provider);
  });

  it('the sweeps run on their own cron slots', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, ReviewOwnerNoticeSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.REVIEW_OWNER_NOTICE_SWEEP });
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, SeasonWinnerNoticeSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.SEASON_WINNER_NOTICE_SWEEP });
  });
});

describe.each([
  [
    'ReviewOwnerNoticeSweepTask',
    CronLockName.REVIEW_OWNER_NOTICE_SWEEP,
    (notifier: unknown, lock: CronLockService) =>
      new ReviewOwnerNoticeSweepTask(notifier as ReviewOwnerNotifier, lock),
  ],
  [
    'SeasonWinnerNoticeSweepTask',
    CronLockName.SEASON_WINNER_NOTICE_SWEEP,
    (notifier: unknown, lock: CronLockService) =>
      new SeasonWinnerNoticeSweepTask(notifier as SeasonWinnerNotifier, lock),
  ],
])('%s', (_name, lockName, build) => {
  let errorLog: jest.SpyInstance;

  beforeEach(() => {
    errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });

  const wonLock = (): { runExclusive: jest.Mock; cronLock: CronLockService } => {
    const runExclusive = jest.fn(async (_lock: string, _ttl: number, task: () => Promise<void>) => {
      await task();
    });
    return { runExclusive, cronLock: { runExclusive } as unknown as CronLockService };
  };

  it('runs one sweep under its own lock (which also applies PROCESS_ROLE)', async () => {
    const notifier = { sendOwed: jest.fn().mockResolvedValue(2) };
    const { runExclusive, cronLock } = wonLock();

    await build(notifier, cronLock).handleSweep();

    expect(runExclusive).toHaveBeenCalledWith(lockName, CronLockTtl.QUICK, expect.any(Function));
    expect(notifier.sendOwed).toHaveBeenCalledTimes(1);
  });

  it('does nothing when another worker holds the lock', async () => {
    const notifier = { sendOwed: jest.fn() };
    const cronLock = {
      runExclusive: jest.fn().mockResolvedValue(undefined),
    } as unknown as CronLockService;

    await build(notifier, cronLock).handleSweep();

    expect(notifier.sendOwed).not.toHaveBeenCalled();
  });

  it('logs a failing sweep and resolves, so the next tick still runs', async () => {
    const notifier = { sendOwed: jest.fn().mockRejectedValue(new Error('mongo unavailable')) };

    await expect(build(notifier, wonLock().cronLock).handleSweep()).resolves.toBeUndefined();
    expect(errorLog).toHaveBeenCalledWith(
      expect.stringContaining('mongo unavailable'),
      expect.any(String),
    );
  });
});
