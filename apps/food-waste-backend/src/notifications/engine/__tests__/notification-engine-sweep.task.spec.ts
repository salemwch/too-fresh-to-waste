/**
 * What the engine's catch-up tells the operators. The lock, the TTL and the
 * swallowed failure are driven for every sweep in
 * common/services/__tests__/deadline-sweep-tasks.spec.ts; this is the part
 * only this sweep has: its two counts, each worth a line only when above zero.
 */
import { Logger } from '@nestjs/common';

import type { CronLockService } from '../../../common/services/cron-lock.service';
import type { NotificationEngine } from '../notification-engine.service';
import { NotificationEngineSweepTask } from '../notification-engine-sweep.task';

const run = async (counts: { unknown: number; queued: number }) => {
  const cronLock = {
    runExclusive: jest.fn(async (_name: string, _ttl: number, task: () => Promise<void>) => {
      await task();
    }),
  } as unknown as CronLockService;
  const engine = { sweep: jest.fn().mockResolvedValue(counts) } as unknown as NotificationEngine;
  await new NotificationEngineSweepTask(engine, cronLock).handleSweep();
};

describe('NotificationEngineSweepTask: what it reports', () => {
  let warn: jest.SpyInstance;
  let log: jest.SpyInstance;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    log = jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('says nothing when nothing was lost and nothing was queued', async () => {
    await run({ unknown: 0, queued: 0 });

    expect(warn).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
  });

  it('warns about pushes that lost their worker, and only that', async () => {
    await run({ unknown: 2, queued: 0 });

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(
      '2 push(es) lost their worker while dispatching: marked unknown, not resent',
    );
    expect(log).not.toHaveBeenCalled();
  });

  it('logs the due pushes it queued again, and only that', async () => {
    await run({ unknown: 0, queued: 3 });

    expect(log).toHaveBeenCalledTimes(1);
    expect(log).toHaveBeenCalledWith('Queued 3 due push(es) whose job was lost');
    expect(warn).not.toHaveBeenCalled();
  });

  it('reports both when both happened', async () => {
    await run({ unknown: 1, queued: 1 });

    expect(warn).toHaveBeenCalledWith(expect.stringContaining('1 push(es) lost their worker'));
    expect(log).toHaveBeenCalledWith('Queued 1 due push(es) whose job was lost');
  });
});
