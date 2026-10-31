/**
 * The daily outcome counters (plan 1C, Task 4), on a real replica set: each
 * send-row transition counted once (the engine's end, every once-write of
 * OutcomeRecorder), replays included; skipped, failed and unknown kept out
 * of every rate; one bucket per Tunis day, wording version and locale; zeros
 * for an empty range. Real: the engine harness, NotificationStatsService.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/notification-stats
 */
import { type Model, Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  fcmError,
  oid,
  type Sendable,
} from '../../../test/helpers/notification-engine-harness';
import { OrderCreatedEvent } from '../../common/events/order.events';
import { SWEEP_BATCH } from '../engine/ledger/send-ledger';
import { statsKeyOf } from '../outcomes/notification-stats.service';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
const DAY = '2026-10-29';

type Json = Record<string, unknown>;

describe('notification stats (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`notification_stats_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(fcmAnswers({}));
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const sent = async (s: Sendable, at: Date = NOON): Promise<string> => {
    const id = await h.planned(s, at);
    await expect(h.engine.process(id, at)).resolves.toEqual({ status: 'sent' });
    return id;
  };
  const buckets = async (): Promise<Json[]> => {
    const docs = await h.col('notification_stats').find({}).sort({ day: 1, locale: 1 }).toArray();
    return docs.map(({ _id, createdAt, updatedAt, ...rest }) => rest);
  };
  const dayOf = (day: string) => new Date(`${day}T00:00:00.000Z`);

  describe('counted once per transition', () => {
    it('a sent push, opened, an order after the open, completed, refunded, then the person opted out: each counter once, replays included', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const order = new OrderCreatedEvent(
        new Types.ObjectId().toHexString(),
        s.userId,
        [s.offerId],
        plus(NOON, HOUR),
      );

      for (let replay = 0; replay < 2; replay += 1) {
        await h.recorder.open(s.userId, id, plus(NOON, 5 * MINUTE));
        await h.recorder.attribute(order);
        await h.recorder.purchaseCompleted(order.orderId, plus(NOON, 90 * MINUTE));
        await h.recorder.purchaseReversed(order.orderId, plus(NOON, 100 * MINUTE));
        await h.recorder.optOut(s.userId, 'push_disabled', plus(NOON, 2 * HOUR));
        await h.recorder.osPermissionRevoked(s.userId, plus(NOON, 3 * HOUR));
        await h.recorder.favoriteRemoved(s.userId, s.offerId, plus(NOON, 4 * HOUR));
      }
      // A second process of an ended row is not a second end.
      await h.engine.process(id, plus(NOON, MINUTE));

      expect(await buckets()).toEqual([
        {
          day: dayOf(DAY),
          messageType: 'favorite_back',
          copyVersion: 0,
          locale: 'en',
          sent: 1,
          opened: 1,
          attributedAfterOpen: 1,
          purchasedAfterOpen: 1,
          purchaseReversed: 1,
          optOutPushDisabled: 1,
          osPermissionRevoked: 1,
          favoriteRemoved: 1,
        },
      ]);
    });

    it('an order without an open, completed, and a consent revoke, land on their own counters', async () => {
      const s = await h.sendable(NOON);
      await sent(s);
      const order = new OrderCreatedEvent(
        new Types.ObjectId().toHexString(),
        s.userId,
        [s.offerId],
        plus(NOON, HOUR),
      );

      await h.recorder.attribute(order);
      await h.recorder.purchaseCompleted(order.orderId, plus(NOON, 2 * HOUR));
      await h.recorder.optOut(s.userId, 'consent_revoked', plus(NOON, HOUR));

      expect(await buckets()).toEqual([
        expect.objectContaining({
          sent: 1,
          attributedWithoutOpen: 1,
          purchasedWithoutOpen: 1,
          optOutConsentRevoked: 1,
        }),
      ]);
      expect((await buckets())[0]).not.toHaveProperty('attributedAfterOpen');
      expect((await buckets())[0]).not.toHaveProperty('purchasedAfterOpen');
      expect((await buckets())[0]).not.toHaveProperty('purchaseReversed');
    });

    it('an attributed order never completed is no successful purchase', async () => {
      const s = await h.sendable(NOON);
      await sent(s);

      await h.recorder.attribute(
        new OrderCreatedEvent(
          new Types.ObjectId().toHexString(),
          s.userId,
          [s.offerId],
          plus(NOON, HOUR),
        ),
      );

      const { counts, rates } = (await h.stats.read(DAY, DAY)).total;
      expect(counts).toMatchObject({ attributedWithoutOpen: 1, purchasedWithoutOpen: 0 });
      expect(rates).toMatchObject({ attributed: 1, purchase: 0 });
    });

    it('two first writes to a new bucket at once: one bucket, both counted', async () => {
      const key = { day: DAY, messageType: 'favorite_back', copyVersion: 3, locale: 'fr' } as const;

      await Promise.all(
        Array.from({ length: 6 }, async () => {
          await h.stats.increment(key, 'opened');
        }),
      );

      expect(await buckets()).toEqual([
        { day: dayOf(DAY), messageType: 'favorite_back', copyVersion: 3, locale: 'fr', opened: 6 },
      ]);
    });

    it('a counter that cannot be written does not undo or fail the send', async () => {
      const s = await h.sendable(NOON);
      jest
        .spyOn(
          (h.stats as unknown as { statModel: { updateOne: (...a: unknown[]) => unknown } })
            .statModel,
          'updateOne',
        )
        .mockImplementation(() => ({
          exec: async () => {
            await Promise.resolve();
            throw new Error('stats down');
          },
        }));

      const id = await sent(s);

      expect(await h.row(id)).toMatchObject({ status: 'sent' });
      expect(await buckets()).toEqual([]);
    });
  });

  describe('outside every rate', () => {
    it('a cap_reached skip and an ambiguous unknown are counts by reason, never sent', async () => {
      const capped = await h.sendable(NOON, {
        preference: {
          promotionalDay: DAY,
          promotionalSends: [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()],
        },
      });
      const cappedId = await h.planned(capped, NOON);
      await expect(h.engine.process(cappedId, NOON)).resolves.toMatchObject({
        reason: 'cap_reached',
      });
      mockFcmSend.mockImplementation(fcmAnswers({ 'tok-a': fcmError() }));
      const shown = await h.sendable(NOON);
      const shownId = await h.planned(shown, NOON);
      await expect(h.engine.process(shownId, NOON)).resolves.toMatchObject({
        reason: 'ambiguous',
      });

      const read = await h.stats.read(DAY, DAY);

      expect(read.total.counts).toMatchObject({
        sent: 0,
        skipped: { cap_reached: 1 },
        unknown: { ambiguous: 1 },
      });
      expect(read.total.rates).toEqual({
        open: 0,
        attributed: 0,
        purchase: 0,
        optOut: 0,
        optOutConsentRevoked: 0,
        optOutPushDisabled: 0,
        osPermissionRevoked: 0,
        favoriteRemoved: 0,
      });
      // Ended before dispatch: no wording or locale was chosen.
      expect(read.rows.map(r => [r.copyVersion, r.locale])).toEqual(
        expect.arrayContaining([
          [null, null],
          [0, 'en'],
        ]),
      );
    });

    it('rates are over sent only: 1 opened of 2 sent, beside a skip, is 0.5', async () => {
      const a = await h.sendable(NOON);
      const b = await h.sendable(NOON);
      const aId = await sent(a);
      await sent(b);
      const quiet = await h.sendable(NOON, { preference: { consents: {} } });
      await h.engine.process(await h.planned(quiet, NOON), NOON);
      await h.recorder.open(a.userId, aId, plus(NOON, MINUTE));

      const read = await h.stats.read(DAY, DAY);

      expect(read.total.counts).toMatchObject({ sent: 2, opened: 1, skipped: { no_consent: 1 } });
      expect(read.total.rates.open).toBe(0.5);
    });

    it('a dispatch whose lease ran out is counted unknown: lease_expired, once', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h.col('notification_sends').updateOne(
        { _id: oid(id) },
        {
          $set: {
            status: 'dispatching',
            nextAttemptAt: NOON,
            leaseOwner: 'gone',
            copyVersion: 0,
            locale: 'en',
          },
        },
      );

      await h.engine.sweep(plus(NOON, MINUTE));
      await h.engine.sweep(plus(NOON, 2 * MINUTE));

      expect(await buckets()).toEqual([
        expect.objectContaining({ copyVersion: 0, locale: 'en', unknown: { lease_expired: 1 } }),
      ]);
    });
  });

  describe('races and ends (lens 4 #2 #3 #4 #7, lens 1 #9)', () => {
    type SendModel = Model<Record<string, unknown>>;
    const engineSends = () => (h.engine as unknown as { sendModel: SendModel }).sendModel;
    const recorderSends = () => (h.recorder as unknown as { sendModel: SendModel }).sendModel;
    const lapsed = async (count: number): Promise<Types.ObjectId[]> => {
      const rows = Array.from({ length: count }, () => {
        const id = new Types.ObjectId();
        return {
          _id: id,
          type: 'favorite_back',
          userId: new Types.ObjectId(),
          offerId: new Types.ObjectId(),
          sendKey: `k:${id.toHexString()}`,
          holdsKey: true,
          status: 'dispatching',
          dueAt: NOON,
          nextAttemptAt: NOON,
          leaseOwner: 'gone',
          copyVersion: 0,
          locale: 'en',
        };
      });
      await h.col('notification_sends').insertMany(rows);
      return rows.map(row => row._id);
    };

    it('a worker that ends a lapsed row sent between the sweep read and its write: kept sent, not counted unknown', async () => {
      const id = (await lapsed(1))[0] as Types.ObjectId;
      const model = engineSends();
      const find = model.find.bind(model);
      jest.spyOn(model, 'find').mockImplementationOnce(((...args: unknown[]) => {
        const query = (find as (...a: unknown[]) => { exec: () => Promise<unknown> })(...args);
        const exec = query.exec.bind(query);
        query.exec = async () => {
          const read = await exec();
          // The worker's own end lands after the sweep read the row.
          await h.col('notification_sends').updateOne(
            { _id: id },
            {
              $set: { status: 'sent', sentAt: NOON },
              $unset: { nextAttemptAt: '', leaseOwner: '' },
            },
          );
          return read;
        };
        return query;
      }) as never);

      await expect(h.engine.sweep(plus(NOON, MINUTE))).resolves.toMatchObject({ unknown: 0 });

      expect(await h.row(String(id))).toMatchObject({ status: 'sent' });
      expect((await h.row(String(id)))['reason']).toBeUndefined();
      expect(await buckets()).toEqual([]);
    });

    it('more lapsed rows than a page: one page when the budget is spent, the rest on the next sweep, each counted once', async () => {
      await lapsed(SWEEP_BATCH + 1);

      await expect(h.engine.sweep(plus(NOON, MINUTE), 0)).resolves.toMatchObject({
        unknown: SWEEP_BATCH,
      });
      expect(await h.col('notification_sends').countDocuments({ status: 'dispatching' })).toBe(1);
      await expect(h.engine.sweep(plus(NOON, 2 * MINUTE), 0)).resolves.toMatchObject({
        unknown: 1,
      });

      expect((await buckets()).map(b => b['unknown'])).toEqual([
        { lease_expired: SWEEP_BATCH + 1 },
      ]);
    });

    it('a worker that lost its lease before its end: lease_lost, and nothing counted', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      mockFcmSend.mockImplementation(async message => {
        // Another worker took the row over while FCM was answering.
        await h
          .col('notification_sends')
          .updateOne({ _id: oid(id) }, { $set: { leaseOwner: 'another-worker' } });
        return `msg-${message.token}`;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(await buckets()).toEqual([]);
    });

    it('a failed end is counted in failed.<reason>, out of every rate', async () => {
      const s = await h.sendable(NOON, { tokens: [] });

      await h.engine.process(await h.planned(s, NOON), NOON);

      const read = await h.stats.read(DAY, DAY);
      expect(read.total.counts).toMatchObject({ sent: 0, failed: { no_device: 1 }, unknown: {} });
      expect(Object.values(read.total.rates).every(rate => rate === 0)).toBe(true);
    });

    it('two opt-outs at once (a consent revoke and the push switch off): one opt-out, counted once', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      // Both read the row before either writes it.
      const model = recorderSends();
      const write = model.updateOne.bind(model);
      let arrived = 0;
      let release: () => void = () => undefined;
      const bothRead = new Promise<void>(resolve => {
        release = resolve;
      });
      jest.spyOn(model, 'updateOne').mockImplementation(((...args: unknown[]) => {
        arrived += 1;
        if (arrived === 2) {
          release();
        }
        const pending = bothRead.then(async () => {
          const query = (write as (...a: unknown[]) => { exec: () => Promise<unknown> })(...args);
          const result = await query.exec();
          return result;
        });
        return {
          exec: async () => {
            const result = await pending;
            return result;
          },
        };
      }) as never);

      const counted = await Promise.all([
        h.recorder.optOut(s.userId, 'consent_revoked', plus(NOON, HOUR)),
        h.recorder.optOut(s.userId, 'push_disabled', plus(NOON, HOUR)),
      ]);

      expect(arrived).toBe(2);
      expect(counted[0] + counted[1]).toBe(1);
      const total = (await h.stats.read(DAY, DAY)).total.counts;
      expect(total.optOutConsentRevoked + total.optOutPushDisabled).toBe(1);
      expect((await h.row(id))['optOutKind']).toEqual(expect.any(String));
    });
  });

  describe("every outcome on the push's Tunis day, across midnight (lens 4 #6)", () => {
    /** 23:30 in Tunis on 29 October: every outcome below comes after midnight. */
    const LATE = new Date('2026-10-29T22:30:00.000Z');
    const sentLate = async () => {
      const id = new Types.ObjectId();
      const userId = new Types.ObjectId();
      const offerId = new Types.ObjectId();
      await h.col('notification_sends').insertOne({
        _id: id,
        type: 'favorite_back',
        userId,
        offerId,
        sendKey: `k:${id.toHexString()}`,
        holdsKey: true,
        status: 'sent',
        dueAt: LATE,
        sentAt: LATE,
        copyVersion: 0,
        locale: 'en',
      });
      return { id: id.toHexString(), userId: userId.toHexString(), offerId: offerId.toHexString() };
    };
    const order = (p: { userId: string; offerId: string }, at: Date) =>
      new OrderCreatedEvent(new Types.ObjectId().toHexString(), p.userId, [p.offerId], at);

    it('the open, both attributions and purchases, a reversal, both opt-outs, the OS revoke and the favourite removal', async () => {
      const a = await sentLate();
      const b = await sentLate();
      await h.recorder.open(a.userId, a.id, plus(LATE, 40 * MINUTE));
      const [forA, forB] = [order(a, plus(LATE, HOUR)), order(b, plus(LATE, HOUR))];
      await h.recorder.attribute(forA);
      await h.recorder.attribute(forB);
      await h.recorder.purchaseCompleted(forA.orderId, plus(LATE, 90 * MINUTE));
      await h.recorder.purchaseCompleted(forB.orderId, plus(LATE, 90 * MINUTE));
      await h.recorder.purchaseReversed(forB.orderId, plus(LATE, 3 * HOUR));
      await h.recorder.optOut(a.userId, 'consent_revoked', plus(LATE, 2 * HOUR));
      await h.recorder.optOut(b.userId, 'push_disabled', plus(LATE, 2 * HOUR));
      await h.recorder.osPermissionRevoked(a.userId, plus(LATE, 2 * HOUR));
      await h.recorder.favoriteRemoved(b.userId, b.offerId, plus(LATE, 2 * HOUR));

      expect(await buckets()).toEqual([
        expect.objectContaining({
          day: dayOf('2026-10-29'),
          opened: 1,
          attributedAfterOpen: 1,
          attributedWithoutOpen: 1,
          purchasedAfterOpen: 1,
          purchasedWithoutOpen: 1,
          purchaseReversed: 1,
          optOutConsentRevoked: 1,
          optOutPushDisabled: 1,
          osPermissionRevoked: 1,
          favoriteRemoved: 1,
        }),
      ]);
    });
  });

  describe('buckets', () => {
    it('the Tunis day boundary: 23:59 and 00:00 Tunis are two days', async () => {
      const at2359 = new Date('2026-10-29T22:59:00.000Z');
      const at0000 = new Date('2026-10-29T23:00:00.000Z');

      expect(statsKeyOf({ type: 'favorite_back' }, at2359).day).toBe('2026-10-29');
      expect(statsKeyOf({ type: 'favorite_back' }, at0000).day).toBe('2026-10-30');

      for (const at of [at2359, at0000]) {
        const id = new Types.ObjectId();
        const userId = new Types.ObjectId();
        await h.col('notification_sends').insertOne({
          _id: id,
          type: 'favorite_back',
          userId,
          offerId: new Types.ObjectId(),
          sendKey: `k:${id.toHexString()}`,
          holdsKey: true,
          status: 'sent',
          dueAt: at,
          sentAt: at,
          copyVersion: 0,
          locale: 'en',
        });
        await h.recorder.open(userId.toHexString(), id.toHexString(), plus(at, MINUTE));
      }

      expect((await buckets()).map(b => [b['day'], b['opened']])).toEqual([
        [dayOf('2026-10-29'), 1],
        [dayOf('2026-10-30'), 1],
      ]);
    });

    it('two locales are kept apart', async () => {
      await sent(await h.sendable(NOON));
      await sent(await h.sendable(NOON, { user: { preferences: { language: 'ar' } } }));

      expect((await buckets()).map(b => [b['locale'], b['sent']])).toEqual([
        ['ar', 1],
        ['en', 1],
      ]);
    });

    it('an empty range: zeros and no rows, never NaN', async () => {
      const read = await h.stats.read('2026-01-01', '2026-03-31');

      expect(read.rows).toEqual([]);
      expect(Object.values(read.total.rates).every(rate => rate === 0)).toBe(true);
      expect(read.total.counts).toMatchObject({
        sent: 0,
        opened: 0,
        skipped: {},
        failed: {},
        unknown: {},
      });
    });

    it('reads both ends of the range and nothing outside it, by day', async () => {
      for (const day of ['2026-10-01', '2026-10-02', '2026-10-03']) {
        await h.stats.increment(
          { day, messageType: 'favorite_back', copyVersion: 0, locale: 'en' },
          'sent',
        );
      }

      const read = await h.stats.read('2026-10-02', '2026-10-03');

      expect(read.rows.map(r => r.day)).toEqual(['2026-10-02', '2026-10-03']);
      expect(read.total.counts.sent).toBe(2);
    });

    it('one bucket per key (stat_key), kept 24 months (stat_ttl), no user id', async () => {
      const indexes = await h.col('notification_stats').indexes();

      expect(indexes.find(index => index.name === 'stat_key')).toMatchObject({
        key: { day: 1, messageType: 1, copyVersion: 1, locale: 1 },
        unique: true,
      });
      expect(indexes.find(index => index.name === 'stat_ttl')).toMatchObject({
        key: { day: 1 },
        expireAfterSeconds: 730 * 86_400,
      });
    });
  });
});
