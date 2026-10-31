/**
 * The one-minute comeback task on a real replica set (plan 1C, Task 3): one
 * replica at a time (the lock), discovery then the waves in the same tick,
 * one settings read shared by both, and nothing at all when that read fails.
 * Real: everything in the engine harness. Stand-ins: the Redis lock and FCM.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/episodes/__tests__/favorite-back-comeback.task
 */
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
} from '../../../../../../../test/helpers/notification-engine-harness';
import { CronLockName, CronLockTtl } from '../../../../../../common/constants/cron-lock.constant';
import type { CronLockService } from '../../../../../../common/services/cron-lock.service';
import type { SentryService } from '../../../../../../common/services/sentry.service';
import { FavoriteBackComebackTask } from '../favorite-back-comeback.task';

jest.mock('firebase-admin/messaging', () => ({
  getMessaging: () => ({ send: jest.fn().mockResolvedValue('msg') }),
}));

const MINUTE = 60_000;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);

describe('FavoriteBackComebackTask (real MongoDB)', () => {
  let h: EngineHarness;
  let lockHeldElsewhere: boolean;
  const lock = {
    runExclusive: jest.fn(async (_name: string, _ttl: number, work: () => Promise<void>) => {
      if (!lockHeldElsewhere) {
        await work();
      }
    }),
  };
  let task: FavoriteBackComebackTask;

  beforeAll(async () => {
    h = await engineHarness(`comeback_task_${Date.now()}`);
    task = new FavoriteBackComebackTask(
      h.episodes,
      h.waves,
      h.engineSettings,
      lock as unknown as CronLockService,
      h.sentry as unknown as SentryService,
    );
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    lockHeldElsewhere = false;
    lock.runExclusive.mockClear();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const TICK = plus(NOON, 3 * MINUTE);

  /** An orderable offer one saver favourited, back in stock at noon. */
  const cameBack = async (): Promise<string> => {
    const s = await h.sendable(NOON);
    await h
      .col('offers')
      .updateOne(
        { _id: new Types.ObjectId(s.offerId) },
        { $set: { comeback: { seq: 1, at: NOON, reason: 'stock' } } },
      );
    return s.offerId;
  };

  it('runs under its own lock, the quick TTL', async () => {
    await task.handleTick();

    expect(lock.runExclusive).toHaveBeenCalledWith(
      CronLockName.FAVORITE_BACK_COMEBACKS,
      CronLockTtl.QUICK,
      expect.any(Function),
    );
  });

  it('with the lock held elsewhere: no episode, no push planned', async () => {
    await cameBack();
    lockHeldElsewhere = true;
    const tick = jest.spyOn(task, 'tick');

    await task.handleTick();

    expect(tick).not.toHaveBeenCalled();

    expect(await h.col('offer_comebacks').countDocuments()).toBe(0);
    expect(await h.col('notification_sends').countDocuments()).toBe(0);
  });

  it('a stamp past its settle time is discovered and its first wave planned in the same tick, on one settings read', async () => {
    const offerId = await cameBack();
    const read = jest.spyOn(h.engineSettings, 'current');

    await task.tick(TICK);

    expect(await h.col('offer_comebacks').findOne({})).toMatchObject({
      offerId: new Types.ObjectId(offerId),
      status: 'open',
      wave: 1,
    });
    expect(await h.col('notification_sends').countDocuments({ wave: 1 })).toBe(1);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('settings that cannot be read: nothing discovered, nothing planned, Sentry told', async () => {
    const offerId = await cameBack();
    await h.col('offer_comebacks').insertOne({
      offerId: new Types.ObjectId(offerId),
      seq: 0,
      reason: 'stock',
      comebackAt: NOON,
      status: 'open',
      wave: 0,
      nextWaveAt: NOON,
    });
    jest
      .spyOn(h.engineSettings as unknown as { latest(): Promise<unknown> }, 'latest')
      .mockRejectedValue(new Error('store down'));

    await expect(task.tick(TICK)).resolves.toBeUndefined();

    expect(await h.col('offer_comebacks').countDocuments()).toBe(1);
    expect(await h.col('offer_comebacks').findOne({})).toMatchObject({ seq: 0, wave: 0 });
    expect(await h.col('notification_sends').countDocuments()).toBe(0);
    expect(h.sentry.captureException).toHaveBeenCalledTimes(2);
  });

  it('a discovery that fails for another reason does not stop the due waves', async () => {
    const offerId = await cameBack();
    await h.col('offer_comebacks').insertOne({
      offerId: new Types.ObjectId(offerId),
      seq: 1,
      reason: 'stock',
      comebackAt: NOON,
      status: 'open',
      wave: 0,
      nextWaveAt: NOON,
    });
    jest.spyOn(h.episodes, 'discover').mockRejectedValueOnce(new Error('offers read failed'));

    await task.tick(TICK);

    expect(await h.col('notification_sends').countDocuments({ wave: 1 })).toBe(1);
    expect(h.sentry.captureException).toHaveBeenCalledTimes(1);
  });

  it('with the flag off: the off is remembered, nothing is discovered, a due episode ends flag_off, and the settings are not needed', async () => {
    const offerId = await cameBack();
    const open = new Types.ObjectId();
    await h.col('offer_comebacks').insertOne({
      _id: open,
      offerId: new Types.ObjectId(offerId),
      seq: 1,
      reason: 'stock',
      comebackAt: NOON,
      status: 'open',
      wave: 1,
      nextWaveAt: NOON,
    });
    h.env['FEATURE_FAVORITE_BACK'] = 'false';
    const read = jest
      .spyOn(h.engineSettings as unknown as { latest(): Promise<unknown> }, 'latest')
      .mockRejectedValue(new Error('store down'));

    await task.tick(TICK);

    expect(await h.col('notification_engine_state').findOne({})).toMatchObject({
      flagOffSeenAt: plus(NOON, 3 * MINUTE),
    });
    expect(await h.col('offer_comebacks').countDocuments()).toBe(1);
    expect(await h.col('offer_comebacks').findOne({ _id: open })).toMatchObject({
      status: 'done',
      stopReason: 'flag_off',
      doneAt: TICK,
    });
    expect(await h.col('notification_sends').countDocuments()).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(h.sentry.captureException).not.toHaveBeenCalled();
  });
});
