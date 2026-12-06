/**
 * Favourite-back waves on a real replica set (plan 1C, Task 2): a due
 * episode is leased, checked against its stop rules in order, sized to the
 * bags left, and plans its fairly ordered candidates through the engine; a
 * crashed or concurrent planner never doubles a wave or a person.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/episodes/__tests__/wave-planner
 */
import { UserRole, UserStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  oid,
  type SendableOptions,
} from '../../../../../../../test/helpers/notification-engine-harness';
import { DEFAULT_ENGINE_SETTINGS } from '../../../../settings/engine-settings';
import { lastToldMatch } from '../wave-planner';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
/** The i-th element, which the spec made: failing loudly if it is not there. */
const nth = <T>(list: readonly T[], i: number): T => {
  const found = list[i];
  if (found === undefined) {
    throw new Error(`no element ${i}`);
  }
  return found;
};

type Json = Record<string, unknown>;

describe('favourite-back waves (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`wave_planner_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** A shop and its orderable offer with `bags` left (of 5), nobody saving it yet. */
  const offerWith = async (now: Date, bags: number, options: SendableOptions = {}) => {
    const s = await h.sendable(now, {
      ...options,
      offer: { totalQuantity: 5, soldQuantity: 5 - bags, ...options.offer },
      favourite: null,
      preference: null,
    });
    return s;
  };
  /** `n` savers of the offer, saved a day apart in order (the first is the earliest). */
  const savers = async (offerId: string, now: Date, n: number): Promise<string[]> => {
    const made: string[] = [];
    for (let i = 0; i < n; i += 1) {
      made.push(
        await h.saver(offerId, now, { favourite: { addedAt: plus(NOON, (i - 30) * DAY) } }),
      );
    }
    return made;
  };
  const episode = async (offerId: string, extra: Json = {}): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await h.col('offer_comebacks').insertOne({
      _id,
      offerId: oid(offerId),
      seq: 1,
      reason: 'stock',
      comebackAt: plus(NOON, -2 * MINUTE),
      status: 'open',
      wave: 0,
      nextWaveAt: NOON,
      ...extra,
    });
    return _id;
  };
  const episodeDoc = async (id: Types.ObjectId): Promise<Json> => {
    const found = await h.col('offer_comebacks').findOne({ _id: id });
    return found as Json;
  };
  const rowsOf = async (id: Types.ObjectId): Promise<Json[]> => {
    const found = await h
      .col('notification_sends')
      .find({ episodeId: id })
      .sort({ _id: 1 })
      .toArray();
    return found as Json[];
  };
  const usersOf = (rows: Json[]) =>
    rows.map(row => (row['userId'] as Types.ObjectId).toHexString());
  /** A favourite-back push `userId` was sent at `sentAt`, about some other offer. */
  const told = async (userId: string, sentAt: Date, extra: Json = {}) => {
    const row: Json = {
      type: 'favorite_back',
      userId: oid(userId),
      offerId: new Types.ObjectId(),
      sendKey: `told:${new Types.ObjectId().toHexString()}`,
      holdsKey: false,
      status: 'sent',
      dueAt: sentAt,
      sentAt,
      ...extra,
    };
    // A row that was never sent has no sentAt at all (the driver would store undefined as null).
    if (row['sentAt'] === undefined) {
      delete row['sentAt'];
    }
    await h.col('notification_sends').insertOne(row);
  };

  describe('a wave', () => {
    it('plans ceil(bags x 3) people in fairness order, then waits the wave interval', async () => {
      const s = await offerWith(NOON, 1);
      const people = await savers(s.offerId, NOON, 5);
      // first and second never told (a skipped row and another type are not a telling).
      await told(nth(people, 0), plus(NOON, -HOUR), { status: 'skipped', sentAt: undefined });
      await told(nth(people, 1), plus(NOON, -HOUR), { type: 'other_type' });
      await told(nth(people, 2), plus(NOON, -2 * DAY));
      await told(nth(people, 3), plus(NOON, -HOUR));
      await told(nth(people, 4), plus(NOON, -10 * DAY));
      const id = await episode(s.offerId);

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 1, planned: 3, stopped: 0 });

      const rows = await rowsOf(id);
      expect(usersOf(rows)).toEqual([nth(people, 0), nth(people, 1), nth(people, 4)]);
      for (const row of rows) {
        expect(row).toMatchObject({
          type: 'favorite_back',
          offerId: oid(s.offerId),
          status: 'planned',
          dueAt: NOON,
          wave: 1,
          holdsKey: true,
        });
      }
      expect(h.queue.add).toHaveBeenCalledTimes(3);
      const after = await episodeDoc(id);
      expect(after).toMatchObject({
        status: 'open',
        wave: 1,
        nextWaveAt: plus(NOON, DEFAULT_ENGINE_SETTINGS.waveIntervalMinutes * MINUTE),
      });
      expect(after).not.toHaveProperty('leaseUntil');
    });

    it('is not due before its time, and a later tick at its time plans it', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 1);
      const id = await episode(s.offerId, { nextWaveAt: plus(NOON, MINUTE) });

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 0, planned: 0, stopped: 0 });
      expect(await rowsOf(id)).toHaveLength(0);

      await expect(h.waves.runDue(plus(NOON, MINUTE))).resolves.toMatchObject({ planned: 1 });
    });

    it('wave 2 re-reads the bags and skips everyone already planned, even on a new Tunis day', async () => {
      // 21:55 in Tunis: wave 2 waits out quiet hours to 08:00, a new day, so the send key would let a repeat through.
      const late = new Date('2026-10-29T20:55:00.000Z');
      const morning = new Date('2026-10-30T07:00:00.000Z');
      const s = await offerWith(late, 1, { offer: { availableUntil: plus(morning, 3 * HOUR) } });
      await savers(s.offerId, late, 10);
      const id = await episode(s.offerId, { nextWaveAt: late });

      await h.waves.runDue(late);
      const wave1 = usersOf(await rowsOf(id));
      expect(wave1).toHaveLength(3);
      await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 3 } });

      await expect(h.waves.runDue(plus(late, 10 * MINUTE))).resolves.toMatchObject({ planned: 0 });
      await expect(h.waves.runDue(morning)).resolves.toMatchObject({ planned: 6 });

      const rows = await rowsOf(id);
      const wave2 = rows.filter(row => row['wave'] === 2);
      expect(wave2).toHaveLength(6);
      expect(usersOf(wave2).filter(user => wave1.includes(user))).toEqual([]);
      expect(new Set(usersOf(rows)).size).toBe(9);
      expect(await episodeDoc(id)).toMatchObject({ wave: 2 });
    });

    it('a person the send key refuses (already told today) does not count: the next one is planned', async () => {
      const s = await offerWith(NOON, 1);
      const [first, ...rest] = await savers(s.offerId, NOON, 4);
      if (first === undefined) {
        throw new Error('no saver');
      }
      await h.engine.plan({
        type: 'favorite_back',
        userId: first,
        offerId: s.offerId,
        dueAt: plus(NOON, -HOUR),
      });
      const id = await episode(s.offerId);

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 3 });

      expect(usersOf(await rowsOf(id))).toEqual(rest);
    });

    it('never plans a person without consent, a merchant, a suspended user, the shop owner, or a favourite that is off', async () => {
      const s = await offerWith(NOON, 3);
      const good = await h.saver(s.offerId, NOON);
      await h.saver(s.offerId, NOON, {
        preference: { consents: { favoriteBack: { status: 'revoked', source: 'settings' } } },
      });
      await h.saver(s.offerId, NOON, { preference: { consents: {} } });
      await h.saver(s.offerId, NOON, { preference: null });
      await h.saver(s.offerId, NOON, { user: { role: UserRole.MERCHANT } });
      await h.saver(s.offerId, NOON, { user: { status: UserStatus.SUSPENDED } });
      await h.saver(s.offerId, NOON, { userId: s.ownerId });
      await h.saver(s.offerId, NOON, { favourite: { isActive: false } });
      await h.saver(s.offerId, NOON, { favourite: { preferences: { pushNotifications: false } } });
      await h.saver(s.offerId, NOON, { favourite: { type: 'establishment' } });
      const id = await episode(s.offerId);

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 1 });

      expect(usersOf(await rowsOf(id))).toEqual([good]);
    });

    it('never plans inside quiet hours: the wave waits for their end, and the next one keeps its spacing', async () => {
      // 23:00 in Tunis; quiet hours end at 08:00 (07:00Z).
      const night = new Date('2026-10-29T22:00:00.000Z');
      const morning = new Date('2026-10-30T07:00:00.000Z');
      const s = await offerWith(night, 1, { offer: { availableUntil: plus(morning, 3 * HOUR) } });
      await savers(s.offerId, night, 6);
      const id = await episode(s.offerId, { nextWaveAt: night });

      await expect(h.waves.runDue(night)).resolves.toEqual({ claimed: 1, planned: 0, stopped: 0 });

      expect(await rowsOf(id)).toHaveLength(0);
      const waiting = await episodeDoc(id);
      expect(waiting).toMatchObject({ status: 'open', wave: 0, nextWaveAt: morning });
      expect(waiting).not.toHaveProperty('leaseUntil');
      // A minute before the end: nothing is due.
      await expect(h.waves.runDue(plus(morning, -MINUTE))).resolves.toMatchObject({ claimed: 0 });

      await expect(h.waves.runDue(morning)).resolves.toMatchObject({ planned: 3 });

      expect(await episodeDoc(id)).toMatchObject({
        wave: 1,
        nextWaveAt: plus(morning, DEFAULT_ENGINE_SETTINGS.waveIntervalMinutes * MINUTE),
      });
    });

    it('a person whose last push ended unknown (it may have shown) counts as told, at its dispatch', async () => {
      const s = await offerWith(NOON, 1);
      const people = await savers(s.offerId, NOON, 3);
      const [never, unknown, longAgo] = [nth(people, 0), nth(people, 1), nth(people, 2)];
      await told(unknown, plus(NOON, -HOUR), {
        status: 'unknown',
        reason: 'ambiguous',
        sentAt: undefined,
        dispatchedAt: plus(NOON, -HOUR),
      });
      await told(longAgo, plus(NOON, -10 * DAY));
      const id = await episode(s.offerId);

      await h.waves.runDue(NOON);

      expect(usersOf(await rowsOf(id))).toEqual([never, longAgo, unknown]);
    });

    it('flag seen off after the comeback, then on again: the episode ends flag_off at its next wave', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 2);
      const before = await episode(s.offerId);
      await h
        .col('notification_engine_state')
        .insertOne({ _id: 'favorite_back' as never, flagOffSeenAt: plus(NOON, -MINUTE) });

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 1, planned: 0, stopped: 1 });

      expect(await episodeDoc(before)).toMatchObject({ status: 'done', stopReason: 'flag_off' });
      expect(await rowsOf(before)).toHaveLength(0);
    });

    it('a comeback stamped after the last time the flag was seen off plans as usual', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 2);
      const after = await episode(s.offerId, { comebackAt: plus(NOON, -MINUTE) });
      await h
        .col('notification_engine_state')
        .insertOne({ _id: 'favorite_back' as never, flagOffSeenAt: plus(NOON, -MINUTE) });

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 2, stopped: 0 });

      expect(await episodeDoc(after)).toMatchObject({ status: 'open', wave: 1 });
    });

    it('reads "last told" through send_user_sent', async () => {
      const userId = new Types.ObjectId();
      await told(userId.toHexString(), NOON);

      const explained = (await h
        .col('notification_sends')
        .find(lastToldMatch([userId]))
        .explain('queryPlanner')) as { queryPlanner: { winningPlan: unknown } };

      const plan = JSON.stringify(explained.queryPlanner.winningPlan);
      expect(plan).toContain('"indexName":"send_user_sent"');
      expect(plan).not.toContain('COLLSCAN');
    });
  });

  describe('stop rules', () => {
    type Setup = (s: { offerId: string; shopId: string }) => Promise<void>;
    const noop: Setup = async () => {
      await Promise.resolve();
    };
    const flagOff: Setup = async () => {
      await Promise.resolve();
      h.env['FEATURE_FAVORITE_BACK'] = 'false';
    };
    const typeOff: Setup = async () => {
      await h.settingsVersion(1, {
        ...DEFAULT_ENGINE_SETTINGS,
        types: { favorite_back: { enabled: false } },
      });
    };
    const offerSet =
      (set: Json): Setup =>
      async s => {
        await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: set });
      };
    const offerGone: Setup = async s => {
      await h.col('offers').deleteOne({ _id: oid(s.offerId) });
    };
    const shopOff: Setup = async s => {
      await h
        .col('establishments')
        .updateOne({ _id: oid(s.shopId) }, { $set: { isActive: false } });
    };
    const soldOut = offerSet({ soldQuantity: 5 });
    const ending = offerSet({ availableUntil: plus(NOON, 29 * MINUTE) });
    const noPrice = offerSet({ pricing: {} });
    const both =
      (...setups: Setup[]): Setup =>
      async s => {
        for (const setup of setups) {
          await setup(s);
        }
      };

    it.each<[string, Setup, Json, number, string]>([
      ['the feature flag is off', flagOff, {}, 1, 'flag_off'],
      ['the type is turned off', typeOff, {}, 1, 'type_disabled'],
      ['the offer sold out', soldOut, {}, 1, 'not_orderable'],
      ['the offer was soft-deleted', offerSet({ isDeleted: true }), {}, 1, 'not_orderable'],
      ['the offer is gone', offerGone, {}, 1, 'not_orderable'],
      ['the offer was hidden', offerSet({ isActive: false }), {}, 1, 'not_orderable'],
      ['the pickup ends in 29 minutes', ending, {}, 1, 'pickup_ending'],
      ['the shop is switched off', shopOff, {}, 1, 'shop_inactive'],
      ['the offer has no price, so dispatch refuses its facts', noPrice, {}, 1, 'invalid_facts'],
      [
        'the shop is suspended',
        async s => {
          await h
            .col('establishments')
            .updateOne({ _id: oid(s.shopId) }, { $set: { status: 'suspended' } });
        },
        {},
        1,
        'shop_inactive',
      ],
      ['three waves were planned', noop, { wave: 3 }, 1, 'max_waves'],
      ['nobody saved it', noop, {}, 0, 'nobody_left'],
      // Their order: the first rule that applies names the stop.
      ['flag off and sold out', both(flagOff, soldOut), {}, 1, 'flag_off'],
      ['type off and sold out', both(typeOff, soldOut), {}, 1, 'type_disabled'],
      ['sold out and shop off', both(soldOut, shopOff), {}, 1, 'not_orderable'],
      ['pickup ending and shop off', both(ending, shopOff), {}, 1, 'pickup_ending'],
      ['shop off and three waves', shopOff, { wave: 3 }, 1, 'shop_inactive'],
      ['shop off and no price', both(shopOff, noPrice), {}, 1, 'shop_inactive'],
      ['no price and three waves', noPrice, { wave: 3 }, 1, 'invalid_facts'],
      ['three waves and nobody', noop, { wave: 3 }, 0, 'max_waves'],
    ])(
      '%s: the episode ends, nothing planned',
      async (_label, setup, extra, saverCount, reason) => {
        const s = await offerWith(NOON, 1);
        await savers(s.offerId, NOON, saverCount);
        const id = await episode(s.offerId, extra);
        await setup(s);

        await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 1, planned: 0, stopped: 1 });

        const after = await episodeDoc(id);
        expect(after).toMatchObject({ status: 'done', stopReason: reason, doneAt: NOON });
        expect(after).not.toHaveProperty('leaseUntil');
        expect(await rowsOf(id)).toHaveLength(0);
        expect(h.queue.add).not.toHaveBeenCalled();
      },
    );

    it('a pickup ending exactly at the cutoff still plans', async () => {
      const s = await offerWith(NOON, 1, { offer: { availableUntil: plus(NOON, 30 * MINUTE) } });
      await savers(s.offerId, NOON, 1);
      await episode(s.offerId);

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 1, stopped: 0 });
    });

    it('maxWaves set to 1 stops after one wave', async () => {
      await h.settingsVersion(1, { ...DEFAULT_ENGINE_SETTINGS, maxWaves: 1 });
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 6);
      const id = await episode(s.offerId);

      await h.waves.runDue(NOON);
      await expect(h.waves.runDue(plus(NOON, 10 * MINUTE))).resolves.toEqual({
        claimed: 1,
        planned: 0,
        stopped: 1,
      });

      expect(await episodeDoc(id)).toMatchObject({
        status: 'done',
        stopReason: 'max_waves',
        wave: 1,
      });
      expect(await rowsOf(id)).toHaveLength(3);
    });

    it('an episode that already ended is never claimed', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 1);
      await episode(s.offerId, { status: 'done', stopReason: 'superseded', doneAt: NOON });

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 0, planned: 0, stopped: 0 });
    });
  });

  describe('leases', () => {
    it('a crashed wave, its lease expired and rows already planned, resumes and never makes a second row for a person', async () => {
      const s = await offerWith(NOON, 1);
      const people = await savers(s.offerId, NOON, 5);
      const id = await episode(s.offerId, { leaseUntil: plus(NOON, -MINUTE) });
      // The crashed worker planned the first two of the wave's three.
      for (const userId of people.slice(0, 2)) {
        await h.engine.plan({
          type: 'favorite_back',
          userId,
          offerId: s.offerId,
          dueAt: plus(NOON, -3 * MINUTE),
          episodeId: id.toHexString(),
          wave: 1,
        });
      }

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 1 });

      const rows = await rowsOf(id);
      expect(usersOf(rows)).toEqual(people.slice(0, 3));
      expect(new Set(usersOf(rows)).size).toBe(rows.length);
      expect(await episodeDoc(id)).toMatchObject({ wave: 1 });
    });

    it('an episode whose lease is still running is left to its holder', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 2);
      const id = await episode(s.offerId, { leaseUntil: plus(NOON, MINUTE) });

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 0, planned: 0, stopped: 0 });

      expect(await rowsOf(id)).toHaveLength(0);
      expect(await episodeDoc(id)).toMatchObject({ wave: 0, leaseUntil: plus(NOON, MINUTE) });
    });

    it('two concurrent runs make one wave', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 8);
      const id = await episode(s.offerId);

      const results = await Promise.all([h.waves.runDue(NOON), h.waves.runDue(NOON)]);

      expect(results.reduce((sum, r) => sum + r.claimed, 0)).toBe(1);
      expect(await rowsOf(id)).toHaveLength(3);
      expect(await episodeDoc(id)).toMatchObject({ wave: 1 });
    });

    it('a worker that lost its lease mid-wave plans no one more and writes nothing to the episode', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 3);
      const id = await episode(s.offerId);
      const taken = plus(NOON, 5 * MINUTE);
      const plan = h.engine.plan.bind(h.engine);
      jest.spyOn(h.engine, 'plan').mockImplementationOnce(async (input, now) => {
        // Another worker claimed the episode while this one was planning.
        await h.col('offer_comebacks').updateOne({ _id: id }, { $set: { leaseUntil: taken } });
        const result = await plan(input, now);
        return result;
      });

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 1, planned: 1, stopped: 0 });

      expect(await rowsOf(id)).toHaveLength(1);
      expect(await episodeDoc(id)).toMatchObject({ status: 'open', wave: 0, leaseUntil: taken });
    });

    it('a wave that outlives its lease stops when the next tick takes it: the two never exceed one wave', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 8);
      const id = await episode(s.offerId);
      const plan = h.engine.plan.bind(h.engine);
      let second: unknown;
      jest.spyOn(h.engine, 'plan').mockImplementationOnce(async (input, now) => {
        const result = await plan(input, now);
        // This planner stalls past its lease; the tick three minutes on claims the episode.
        second = await h.waves.runDue(plus(NOON, 3 * MINUTE));
        return result;
      });

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ claimed: 1, planned: 1 });

      expect(second).toEqual({ claimed: 1, planned: 2, stopped: 0 });
      const rows = await rowsOf(id);
      expect(rows).toHaveLength(3);
      expect(new Set(usersOf(rows)).size).toBe(3);
      expect(await episodeDoc(id)).toMatchObject({
        wave: 1,
        nextWaveAt: plus(NOON, 3 * MINUTE + DEFAULT_ENGINE_SETTINGS.waveIntervalMinutes * MINUTE),
      });
    });

    it('a slow wave renews its lease from the time it has taken, so the next tick leaves it alone', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 8);
      const id = await episode(s.offerId);
      const plan = h.engine.plan.bind(h.engine);
      const realNow = Date.now.bind(Date);
      let second: unknown;
      let calls = 0;
      jest.spyOn(h.engine, 'plan').mockImplementation(async (input, now) => {
        calls += 1;
        if (calls === 1) {
          // The first plan takes three minutes: past the claim's own lease.
          jest.spyOn(Date, 'now').mockImplementation(() => realNow() + 3 * MINUTE);
        } else if (calls === 2) {
          // Renewed before this plan, from NOON + 3 min: a tick at NOON + 4 min finds it held.
          second = await h.waves.runDue(plus(NOON, 4 * MINUTE));
        }
        const result = await plan(input, now);
        return result;
      });

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ claimed: 1, planned: 3 });

      expect(second).toEqual({ claimed: 0, planned: 0, stopped: 0 });
      expect(await rowsOf(id)).toHaveLength(3);
      expect(await episodeDoc(id)).toMatchObject({ wave: 1 });
    });

    it('a resumed wave counts every row its crashed run planned, whoever has since left the candidates', async () => {
      const s = await offerWith(NOON, 1);
      const people = await savers(s.offerId, NOON, 6);
      const id = await episode(s.offerId, { leaseUntil: plus(NOON, -MINUTE) });
      // The crashed worker planned two of the wave's three; both then left the candidates.
      for (const userId of people.slice(0, 2)) {
        await h.engine.plan({
          type: 'favorite_back',
          userId,
          offerId: s.offerId,
          dueAt: plus(NOON, -3 * MINUTE),
          episodeId: id.toHexString(),
          wave: 1,
        });
      }
      await h
        .col('favorites')
        .updateOne({ userId: oid(nth(people, 0)) }, { $set: { isActive: false } });
      await h
        .col('favorites')
        .updateOne(
          { userId: oid(nth(people, 1)) },
          { $set: { 'preferences.pushNotifications': false } },
        );

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ planned: 1 });

      expect(usersOf(await rowsOf(id))).toEqual(people.slice(0, 3));
    });

    it('a worker that lost its lease before a stop does not end the episode', async () => {
      const s = await offerWith(NOON, 1);
      const other = await offerWith(NOON, 1);
      await savers(other.offerId, NOON, 1);
      // Another episode first in the collection: a stop that ignored its filter would end that one.
      const bystander = await episode(other.offerId, { nextWaveAt: plus(NOON, MINUTE) });
      const id = await episode(s.offerId);
      const taken = plus(NOON, 5 * MINUTE);
      const source = h.factsLoader.source.bind(h.factsLoader);
      jest.spyOn(h.factsLoader, 'source').mockImplementationOnce(async offerId => {
        await h.col('offer_comebacks').updateOne({ _id: id }, { $set: { leaseUntil: taken } });
        const read = await source(offerId);
        return { ...read, offer: { ...read.offer, soldQuantity: 5 } };
      });

      await expect(h.waves.runDue(NOON)).resolves.toMatchObject({ claimed: 1, stopped: 1 });

      expect(await episodeDoc(id)).toMatchObject({ status: 'open', wave: 0, leaseUntil: taken });
      const untouched = await episodeDoc(bystander);
      expect(untouched).toMatchObject({ status: 'open', wave: 0 });
      expect(untouched).not.toHaveProperty('stopReason');
    });

    it('takes at most 20 episodes a tick, the most overdue first', async () => {
      // Inserted least overdue first, so the claim's order is not the collection's.
      const ids: Types.ObjectId[] = [];
      for (let i = 0; i < 21; i += 1) {
        const s = await offerWith(NOON, 1);
        ids.push(await episode(s.offerId, { nextWaveAt: plus(NOON, -(i + 1) * MINUTE) }));
      }

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 20, planned: 0, stopped: 20 });

      expect(await episodeDoc(nth(ids, 0))).toMatchObject({ status: 'open' });
      for (const id of ids.slice(1)) {
        expect(await episodeDoc(id)).toMatchObject({ status: 'done', stopReason: 'nobody_left' });
      }
    });
  });

  describe('failures', () => {
    it('settings that cannot be read: nothing claimed, nothing planned, and the task is told', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 2);
      const id = await episode(s.offerId);
      jest
        .spyOn(h.engineSettings as unknown as { latest(): Promise<unknown> }, 'latest')
        .mockRejectedValueOnce(new Error('store down'));

      await expect(h.waves.runDue(NOON)).rejects.toThrow();

      expect(await rowsOf(id)).toHaveLength(0);
      const after = await episodeDoc(id);
      expect(after).toMatchObject({ status: 'open', wave: 0 });
      expect(after).not.toHaveProperty('leaseUntil');
    });

    it('a read that fails for one episode leaves it leased for a later tick; the others go on', async () => {
      const a = await offerWith(NOON, 1);
      const b = await offerWith(NOON, 1);
      await savers(a.offerId, NOON, 1);
      await savers(b.offerId, NOON, 1);
      const first = await episode(a.offerId, { nextWaveAt: plus(NOON, -2 * MINUTE) });
      const second = await episode(b.offerId, { nextWaveAt: plus(NOON, -MINUTE) });
      jest.spyOn(h.factsLoader, 'source').mockRejectedValueOnce(new Error('read failed'));

      await expect(h.waves.runDue(NOON)).resolves.toEqual({ claimed: 2, planned: 1, stopped: 0 });

      expect(await episodeDoc(first)).toMatchObject({
        status: 'open',
        wave: 0,
        leaseUntil: plus(NOON, 2 * MINUTE),
      });
      expect(await rowsOf(first)).toHaveLength(0);
      expect(await episodeDoc(second)).toMatchObject({ wave: 1 });
      expect(h.sentry.captureException).toHaveBeenCalledTimes(1);
    });

    it('an episode that fails on every claim is tried five times, then ends wave_failed', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 1);
      const id = await episode(s.offerId);
      jest.spyOn(h.factsLoader, 'source').mockRejectedValue(new Error('read failed'));
      // Each try waits for the last one's lease to run out.
      const tryAt = (i: number) => plus(NOON, i * 3 * MINUTE);

      for (let i = 0; i < 4; i += 1) {
        await expect(h.waves.runDue(tryAt(i))).resolves.toEqual({
          claimed: 1,
          planned: 0,
          stopped: 0,
        });
      }
      expect(await episodeDoc(id)).toMatchObject({ status: 'open', wave: 0 });

      await expect(h.waves.runDue(tryAt(4))).resolves.toEqual({
        claimed: 1,
        planned: 0,
        stopped: 1,
      });

      const after = await episodeDoc(id);
      expect(after).toMatchObject({ status: 'done', stopReason: 'wave_failed', doneAt: tryAt(4) });
      expect(after).not.toHaveProperty('leaseUntil');
      expect(h.sentry.captureException).toHaveBeenCalledTimes(5);
      await expect(h.waves.runDue(tryAt(5))).resolves.toMatchObject({ claimed: 0 });
    });

    it('a wave that succeeds after a failure starts the count again', async () => {
      const s = await offerWith(NOON, 1);
      await savers(s.offerId, NOON, 9);
      const id = await episode(s.offerId);
      const source = jest.spyOn(h.factsLoader, 'source');
      source.mockRejectedValueOnce(new Error('read failed'));
      await h.waves.runDue(NOON);
      await h.waves.runDue(plus(NOON, 3 * MINUTE));

      const after = await episodeDoc(id);
      expect(after).toMatchObject({ status: 'open', wave: 1 });
      expect(after).not.toHaveProperty('failedRuns');
    });
  });
});
