/**
 * Comeback stamps become episodes, on a real replica set (plan 1C, Task 1):
 * one episode per `<offerId>:<seq>` however often or however concurrently it
 * is discovered, a 24-hour lookback, no replay of what was stamped while the
 * feature flag was off, a later comeback superseding the open one, the first
 * wave after the settle time, and nothing at all when the settings cannot be
 * read.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/episodes/__tests__/comeback-episodes
 */
import { type Model, Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
} from '../../../../../../../test/helpers/notification-engine-harness';
import { DEFAULT_ENGINE_SETTINGS } from '../../../../settings/engine-settings';
import { recentComebacksFilter } from '../comeback-episodes';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);

type Json = Record<string, unknown>;

describe('comeback episodes (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`comeback_episodes_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
  });

  /** An offer whose last comeback is `seq`, stamped at `at`. */
  const stamped = async (at: Date, seq = 1, offerId = new Types.ObjectId()) => {
    await h.col('offers').updateOne(
      { _id: offerId },
      {
        $set: { title: 'Surprise bag', comeback: { seq, at, reason: 'stock' } },
      },
      { upsert: true },
    );
    return offerId;
  };
  const episodes = async (offerId?: Types.ObjectId): Promise<Json[]> => {
    const found = await h
      .col('offer_comebacks')
      .find(offerId === undefined ? {} : { offerId })
      .sort({ seq: 1 })
      .toArray();
    return found as Json[];
  };

  describe('one episode per comeback', () => {
    it('the same stamp discovered twice gives one episode', async () => {
      const offerId = await stamped(NOON);

      await expect(h.episodes.discover(plus(NOON, MINUTE))).resolves.toEqual({
        created: 1,
        superseded: 0,
      });
      await expect(h.episodes.discover(plus(NOON, 2 * MINUTE))).resolves.toEqual({
        created: 0,
        superseded: 0,
      });

      const found = await episodes(offerId);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({
        offerId,
        seq: 1,
        reason: 'stock',
        comebackAt: NOON,
        status: 'open',
        wave: 0,
        nextWaveAt: plus(NOON, DEFAULT_ENGINE_SETTINGS.settleMinutes * MINUTE),
      });
      expect(found[0]).not.toHaveProperty('leaseUntil');
      expect(found[0]).not.toHaveProperty('doneAt');
    });

    it('two concurrent discoveries of the same stamp give one episode, created once', async () => {
      const offerId = await stamped(NOON);
      const now = plus(NOON, MINUTE);

      const results = await Promise.all([
        h.episodes.discover(now),
        h.episodes.discover(now),
        h.episodes.discover(now),
      ]);

      expect(results.reduce((sum, r) => sum + r.created, 0)).toBe(1);
      expect(await episodes(offerId)).toHaveLength(1);
    });

    it('losing the insert to another instance (E11000) is not an error: theirs stands, the rest goes on', async () => {
      const lost = await stamped(NOON, 2);
      const other = await stamped(NOON);
      await h.col('offer_comebacks').insertOne({
        offerId: lost,
        seq: 1,
        reason: 'stock',
        comebackAt: NOON,
        status: 'open',
        wave: 0,
        nextWaveAt: NOON,
      });
      // The model as the service holds it: the other instance inserts first, then the key refuses this one.
      const model = (h.episodes as unknown as { episodeModel: Model<unknown> }).episodeModel;
      jest.spyOn(model, 'updateOne').mockImplementationOnce(((filter: Json) => ({
        exec: async () => {
          await h.col('offer_comebacks').insertOne({
            ...filter,
            reason: 'stock',
            comebackAt: NOON,
            status: 'open',
            wave: 0,
            nextWaveAt: NOON,
          });
          throw Object.assign(new Error('E11000 duplicate key'), { code: 11000 });
        },
      })) as unknown as typeof model.updateOne);

      const result = await h.episodes.discover(plus(NOON, MINUTE));
      jest.restoreAllMocks();

      expect(result.created).toBe(1);
      expect(await episodes(lost)).toEqual([
        expect.objectContaining({ seq: 1, status: 'done', stopReason: 'superseded' }),
        expect.objectContaining({ seq: 2, status: 'open' }),
      ]);
      expect(await episodes(other)).toHaveLength(1);
    });

    it('any other write failure is thrown to the task', async () => {
      await stamped(NOON);
      const model = (h.episodes as unknown as { episodeModel: Model<unknown> }).episodeModel;
      jest.spyOn(model, 'updateOne').mockImplementationOnce((() => ({
        exec: async () => {
          await Promise.resolve();
          throw new Error('write failed');
        },
      })) as unknown as typeof model.updateOne);

      await expect(h.episodes.discover(plus(NOON, MINUTE))).rejects.toThrow('write failed');
      jest.restoreAllMocks();
    });
  });

  describe('the lookback', () => {
    it('a stamp one second older than 24 hours is ignored; one a second inside is found', async () => {
      const old = await stamped(plus(NOON, -DAY - 1000));
      const recent = await stamped(plus(NOON, -DAY + 1000));

      await expect(h.episodes.discover(NOON)).resolves.toEqual({ created: 1, superseded: 0 });

      expect(await episodes(old)).toHaveLength(0);
      expect(await episodes(recent)).toHaveLength(1);
    });

    it('an offer that never came back is never matched', async () => {
      await h.col('offers').insertOne({ _id: new Types.ObjectId(), title: 'Surprise bag' });

      await expect(h.episodes.discover(NOON)).resolves.toEqual({ created: 0, superseded: 0 });
      expect(await episodes()).toHaveLength(0);
    });

    it('a malformed stamp is not an episode', async () => {
      await h.col('offers').insertMany([
        { title: 'no seq', comeback: { at: NOON, reason: 'stock' } },
        { title: 'zero seq', comeback: { seq: 0, at: NOON, reason: 'stock' } },
        { title: 'odd reason', comeback: { seq: 1, at: NOON, reason: 'magic' } },
      ]);

      await expect(h.episodes.discover(plus(NOON, MINUTE))).resolves.toEqual({
        created: 0,
        superseded: 0,
      });
    });

    it('reads its offers through offers_comeback_at', async () => {
      await stamped(NOON);

      const explained = (await h
        .col('offers')
        .find(recentComebacksFilter(plus(NOON, -DAY)))
        .explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } };

      expect(JSON.stringify(explained.queryPlanner.winningPlan)).toContain(
        '"indexName":"offers_comeback_at"',
      );
    });
  });

  describe('the feature flag', () => {
    it('off: every tick records it and discovers nothing', async () => {
      h.env['FEATURE_FAVORITE_BACK'] = 'false';
      await stamped(NOON);

      await expect(h.episodes.discover(plus(NOON, MINUTE))).resolves.toEqual({
        created: 0,
        superseded: 0,
      });
      await expect(h.episodes.discover(plus(NOON, 2 * MINUTE))).resolves.toEqual({
        created: 0,
        superseded: 0,
      });

      expect(await episodes()).toHaveLength(0);
      expect(
        await h.col('notification_engine_state').findOne({ _id: 'favorite_back' as never }),
      ).toMatchObject({ flagOffSeenAt: plus(NOON, 2 * MINUTE) });
    });

    it('a stamp made while it was off is never announced; one made after it came on is', async () => {
      const whileOff = await stamped(NOON);
      h.env['FEATURE_FAVORITE_BACK'] = 'false';
      for (let minute = 0; minute <= 4; minute += 1) {
        await h.episodes.discover(plus(NOON, minute * MINUTE));
      }

      h.env['FEATURE_FAVORITE_BACK'] = 'true';
      await expect(h.episodes.discover(plus(NOON, 5 * MINUTE))).resolves.toEqual({
        created: 0,
        superseded: 0,
      });
      const afterOn = await stamped(plus(NOON, 5 * MINUTE + 30_000));
      await expect(h.episodes.discover(plus(NOON, 6 * MINUTE))).resolves.toEqual({
        created: 1,
        superseded: 0,
      });

      expect(await episodes(whileOff)).toHaveLength(0);
      expect(await episodes(afterOn)).toHaveLength(1);
    });

    it('downtime does not move the floor: with the flag never off, a stamp from hours ago is found', async () => {
      const offerId = await stamped(plus(NOON, -5 * HOUR));

      await h.episodes.discover(NOON);

      expect(await episodes(offerId)).toHaveLength(1);
    });
  });

  describe('a later comeback', () => {
    it('opens its own episode and closes the open one as superseded', async () => {
      const offerId = await stamped(NOON, 1);
      await h.episodes.discover(plus(NOON, MINUTE));
      await stamped(plus(NOON, HOUR), 2, offerId);
      const now = plus(NOON, HOUR + MINUTE);

      await expect(h.episodes.discover(now)).resolves.toEqual({ created: 1, superseded: 1 });

      const [first, second] = await episodes(offerId);
      expect(first).toMatchObject({
        seq: 1,
        status: 'done',
        stopReason: 'superseded',
        doneAt: now,
      });
      expect(second).toMatchObject({
        seq: 2,
        status: 'open',
        wave: 0,
        comebackAt: plus(NOON, HOUR),
      });
    });

    it('closes an older open episode left behind by a crash between the two writes', async () => {
      const offerId = await stamped(plus(NOON, HOUR), 2);
      // Episode 2 exists, episode 1 is still open: the close never ran.
      for (const seq of [1, 2]) {
        await h.col('offer_comebacks').insertOne({
          offerId,
          seq,
          reason: 'stock',
          comebackAt: NOON,
          status: 'open',
          wave: 0,
          nextWaveAt: NOON,
        });
      }

      await expect(h.episodes.discover(plus(NOON, 2 * HOUR))).resolves.toEqual({
        created: 0,
        superseded: 1,
      });

      const [first, second] = await episodes(offerId);
      expect(first).toMatchObject({ seq: 1, status: 'done', stopReason: 'superseded' });
      expect(second).toMatchObject({ seq: 2, status: 'open' });
    });

    it('never touches an episode that already ended, nor one of another offer', async () => {
      const offerId = await stamped(plus(NOON, HOUR), 2);
      const other = await stamped(NOON, 1);
      const doneAt = plus(NOON, 30 * MINUTE);
      await h.col('offer_comebacks').insertOne({
        offerId,
        seq: 1,
        reason: 'stock',
        comebackAt: NOON,
        status: 'done',
        stopReason: 'max_waves',
        doneAt,
        wave: 3,
        nextWaveAt: NOON,
      });

      await expect(h.episodes.discover(plus(NOON, 2 * HOUR))).resolves.toEqual({
        created: 2,
        superseded: 0,
      });

      expect((await episodes(offerId))[0]).toMatchObject({
        seq: 1,
        stopReason: 'max_waves',
        doneAt,
      });
      expect(await episodes(other)).toEqual([expect.objectContaining({ status: 'open' })]);
    });
  });

  describe('settings', () => {
    it('the first wave is due the stored settle time after the stamp', async () => {
      await h.settingsVersion(1, { ...DEFAULT_ENGINE_SETTINGS, settleMinutes: 7 });
      const offerId = await stamped(NOON);

      await h.episodes.discover(plus(NOON, MINUTE));

      expect((await episodes(offerId))[0]).toMatchObject({ nextWaveAt: plus(NOON, 7 * MINUTE) });
    });

    it('a settings read failure creates nothing and throws to the task', async () => {
      const offerId = await stamped(NOON, 2);
      await h.col('offer_comebacks').insertOne({
        offerId,
        seq: 1,
        reason: 'stock',
        comebackAt: NOON,
        status: 'open',
        wave: 0,
        nextWaveAt: NOON,
      });
      const down = jest
        .spyOn(h.engineSettings as unknown as { latest(): Promise<unknown> }, 'latest')
        .mockRejectedValueOnce(new Error('store down'));

      await expect(h.episodes.discover(plus(NOON, MINUTE))).rejects.toThrow();
      down.mockRestore();

      const found = await episodes(offerId);
      expect(found).toHaveLength(1);
      expect(found[0]).toMatchObject({ seq: 1, status: 'open' });
    });
  });

  it('keeps an ended episode 30 days (episode_ttl), and one episode per comeback (episode_key)', async () => {
    const indexes = await h.col('offer_comebacks').indexes();

    expect(indexes.find(index => index.name === 'episode_ttl')).toMatchObject({
      key: { doneAt: 1 },
      expireAfterSeconds: 30 * 86_400,
    });
    expect(indexes.find(index => index.name === 'episode_key')).toMatchObject({
      key: { offerId: 1, seq: 1 },
      unique: true,
    });
    expect(indexes.find(index => index.name === 'episode_due')).toMatchObject({
      key: { status: 1, nextWaveAt: 1 },
    });
  });
});
