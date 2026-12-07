/**
 * The send state machine on a real replica set (spec "Send state machine"):
 * one claim wins, leases, a crash before and after the point of no return,
 * retries, the key, the cap, quiet hours, devices, the wording at
 * send time. Real: everything in test/helpers/notification-engine-harness.ts
 * but FCM's `send`, the queue and Sentry.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/send-state-machine
 */
import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  fcmError,
  oid,
  type Sendable,
} from '../../../test/helpers/notification-engine-harness';
import { DEFAULT_ENGINE_SETTINGS } from '../engine/settings/engine-settings';
import {
  ENGINE_SEND_JOB,
  ENGINE_SEND_JOB_OPTIONS,
  engineSendJobId,
} from '../notifications.constants';
import { hashToken } from '../utils/push-device-result.util';

import { Types } from 'mongoose';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
const tokensSent = () => mockFcmSend.mock.calls.map(([message]) => message.token);
const everyLocale = (local: Record<string, unknown>) => ({ en: local, fr: local, ar: local });

describe('the send state machine (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`send_state_machine_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(fcmAnswers({}));
  });

  describe('a sent push', () => {
    it('is sent once, as the shop, the price and the window say, and records what it sent but never the token', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });

      const row = await h.row(id);
      expect(row).toMatchObject({
        status: 'sent',
        holdsKey: true,
        copyVersion: 0,
        copySource: 'default',
        locale: 'en',
        capDay: '2026-10-29',
        dispatchCount: 1,
        sentAt: NOON,
      });
      expect(row['devices']).toEqual([
        {
          tokenHash: hashToken('tok-a'),
          result: 'accepted',
          fcmMessageId: 'msg-tok-a',
          platform: 'android',
          attempt: 1,
        },
      ]);
      expect(row).not.toHaveProperty('nextAttemptAt');
      expect(row).not.toHaveProperty('leaseOwner');
      // The FCM stub builds its message id from the token (`msg-tok-a`); nothing else may hold the token.
      expect(JSON.stringify(row).replace(/"msg-tok-a"/g, '')).not.toContain('tok-a');
      const [message] = mockFcmSend.mock.calls[0] ?? [];
      expect(message?.notification?.body).toContain('7.00 TND instead of 12.00 TND');
      expect(message?.notification?.body).toContain('Pickup today until 15:00');
      expect(message?.android?.notification).toMatchObject({ tag: id, channelId: 'tftw_offers' });
      expect(message?.apns?.headers).toEqual({ 'apns-collapse-id': id });
      expect(message?.data).toEqual({ trigger: 'favorite_back', offerId: s.offerId, sendId: id });
      expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 1 });
    });

    it('two workers claiming one row: one dispatch', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);

      const outcomes = await Promise.all([h.engine.process(id, NOON), h.engine.process(id, NOON)]);

      expect(outcomes.map(o => o.status).sort()).toEqual(['not_claimed', 'sent']);
      expect(mockFcmSend).toHaveBeenCalledTimes(1);
    });

    it('is not claimed before it is due', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);

      await expect(h.engine.process(id, plus(NOON, -1))).resolves.toEqual({
        status: 'not_claimed',
      });
      expect((await h.row(id))['status']).toBe('planned');
    });
  });

  describe('crashes and leases', () => {
    it('a claim holds the row for a minute while it checks, a dispatch for five minutes while FCM answers', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      const seen: Record<string, unknown>[] = [];
      const lease = async () => {
        const row = await h.row(id);
        seen.push({ status: row['status'], nextAttemptAt: row['nextAttemptAt'] });
      };
      const load = h.factsLoader.load.bind(h.factsLoader);
      const spy = jest.spyOn(h.factsLoader, 'load').mockImplementationOnce(async (offerId, now) => {
        await lease();
        const read = await load(offerId, now);
        return read;
      });
      mockFcmSend.mockImplementation(async message => {
        await lease();
        const sent = await fcmAnswers({})(message);
        return sent;
      });

      const started = Date.now();
      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });
      const took = Date.now() - started;

      expect(seen).toEqual([
        { status: 'processing', nextAttemptAt: plus(NOON, MINUTE) },
        { status: 'dispatching', nextAttemptAt: expect.any(Date) },
      ]);
      // Five minutes from the move to dispatching, which came `took` or less after the claim.
      const dispatchLease = (seen[1]?.['nextAttemptAt'] as Date).getTime() - NOON.getTime();
      expect(dispatchLease).toBeGreaterThanOrEqual(5 * MINUTE);
      expect(dispatchLease).toBeLessThanOrEqual(5 * MINUTE + took);
      spy.mockRestore();
    });

    it('a crash in processing: left alone while the lease runs, then claimed again and sent once', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);
      await h.col('notification_sends').updateOne(
        { _id: oid(id) },
        {
          $set: {
            status: 'processing',
            leaseOwner: 'crashed-worker',
            nextAttemptAt: plus(NOON, MINUTE),
          },
          $inc: { attempt: 1 },
        },
      );

      await expect(h.engine.process(id, plus(NOON, 30_000))).resolves.toEqual({
        status: 'not_claimed',
      });
      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({ status: 'sent' });
      expect(mockFcmSend).toHaveBeenCalledTimes(1);
      expect((await h.row(id))['attempt']).toBe(2);
    });

    it('a crash in dispatching: unknown once the lease ends, never sent again', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);
      await h.col('notification_sends').updateOne(
        { _id: oid(id) },
        {
          $set: {
            status: 'dispatching',
            leaseOwner: 'crashed-worker',
            dispatchCount: 1,
            nextAttemptAt: plus(NOON, 5 * MINUTE),
          },
        },
      );

      await expect(h.engine.sweep(plus(NOON, 5 * MINUTE - 1))).resolves.toEqual({
        unknown: 0,
        queued: 0,
      });
      await expect(h.engine.sweep(plus(NOON, 5 * MINUTE))).resolves.toEqual({
        unknown: 1,
        queued: 0,
      });
      expect(await h.row(id)).toMatchObject({
        status: 'unknown',
        reason: 'lease_expired',
        holdsKey: true,
      });
      await expect(h.engine.process(id, plus(NOON, 10 * MINUTE))).resolves.toEqual({
        status: 'not_claimed',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('a worker that lost its lease during the checks sends nothing and takes no cap place', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      const load = h.factsLoader.load.bind(h.factsLoader);
      const spy = jest.spyOn(h.factsLoader, 'load').mockImplementationOnce(async (offerId, now) => {
        // Another worker takes the row over while this one reads.
        await h
          .col('notification_sends')
          .updateOne({ _id: oid(id) }, { $set: { leaseOwner: 'worker-b' } });
        const read = await load(offerId, now);
        return read;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });
      expect(mockFcmSend).not.toHaveBeenCalled();
      expect(await h.row(id)).toMatchObject({ status: 'processing', leaseOwner: 'worker-b' });
      // The day is marked on the row under the lease before any place is taken: this worker took none.
      expect(await h.promotional(s.userId)).toEqual({ day: undefined, count: undefined });
      spy.mockRestore();
    });

    it('ten crashed claims in a row: failed, and the key is free', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);
      await h.col('notification_sends').updateOne({ _id: oid(id) }, { $set: { attempt: 10 } });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'failed',
        reason: 'claims_exhausted',
      });
      expect(await h.row(id)).toMatchObject({ status: 'failed', holdsKey: false });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('retries', () => {
    it('only "not now" answers: retried at 1 and then 5 minutes, only to those devices, then failed with the key and the cap given back', async () => {
      const s = await h.sendable(NOON, { tokens: ['tok-a', 'tok-b'] });
      mockFcmSend.mockImplementation(
        fcmAnswers({
          'tok-a': fcmError('messaging/server-unavailable'),
          'tok-b': fcmError('messaging/registration-token-not-registered'),
        }),
      );
      const id = await h.planned(s, NOON);
      const first = plus(NOON, MINUTE);
      const second = plus(first, 5 * MINUTE);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'retry_wait',
        at: first,
      });
      await expect(h.engine.process(id, plus(first, -1))).resolves.toEqual({
        status: 'not_claimed',
      });
      await expect(h.engine.process(id, first)).resolves.toEqual({
        status: 'retry_wait',
        at: second,
      });
      await expect(h.engine.process(id, second)).resolves.toEqual({
        status: 'failed',
        reason: 'transient_exhausted',
      });

      expect(tokensSent()).toEqual(['tok-a', 'tok-b', 'tok-a', 'tok-a']);
      expect(await h.row(id)).toMatchObject({
        status: 'failed',
        holdsKey: false,
        dispatchCount: 3,
        retryTokenHashes: [hashToken('tok-a')],
      });
      expect(h.queue.add).toHaveBeenCalledWith(
        ENGINE_SEND_JOB,
        { sendId: id },
        { ...ENGINE_SEND_JOB_OPTIONS, jobId: engineSendJobId(id, first), delay: MINUTE },
      );
      expect(h.queue.add).toHaveBeenCalledWith(
        ENGINE_SEND_JOB,
        { sendId: id },
        { ...ENGINE_SEND_JOB_OPTIONS, jobId: engineSendJobId(id, second), delay: 5 * MINUTE },
      );
      expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 0 });
      await expect(
        h.engine.plan(
          { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt: second },
          second,
        ),
      ).resolves.toMatchObject({ planned: true });
    });

    it('a "not now" beside a possible display is retried to the "not now" device only, each answer with its platform', async () => {
      // tok-b registered before device state existed: its platform is unknown.
      const s = await h.sendable(NOON, {
        tokens: ['tok-a', 'tok-b'],
        preference: {
          deviceState: [
            {
              tokenHash: hashToken('tok-a'),
              osPermission: 'granted',
              platform: 'ios',
              updatedAt: NOON,
            },
          ],
        },
      });
      mockFcmSend.mockImplementation(
        fcmAnswers({ 'tok-a': fcmError('messaging/internal-error'), 'tok-b': fcmError() }),
      );
      const id = await h.planned(s, NOON);

      await h.engine.process(id, NOON);
      mockFcmSend.mockImplementation(fcmAnswers({}));
      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({ status: 'sent' });

      expect(tokensSent()).toEqual(['tok-a', 'tok-b', 'tok-a']);
      const answers = (await h.row(id))['devices'] as {
        tokenHash: string;
        platform: string;
        attempt: number;
      }[];
      expect(
        answers
          .map(d => `${d.attempt}:${d.tokenHash === hashToken('tok-a') ? 'a' : 'b'}:${d.platform}`)
          .sort(),
      ).toEqual(['1:a:ios', '1:b:unknown', '2:a:ios']);
    });

    it('dispatch could not start (push not set up): nothing sent, retried', async () => {
      const id = await h.planned(await h.sendable(NOON), NOON);
      h.firebase.ready = false;

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'retry_wait',
        at: plus(NOON, MINUTE),
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
      expect((await h.row(id))['devices']).toEqual([]);

      h.firebase.ready = true;
      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({ status: 'sent' });
    });

    describe('a device that may have shown it, beside one retried', () => {
      const SERVER_BUSY = 'messaging/server-unavailable';
      /** tok-a may have shown it (a timeout), tok-b is "not now": the row waits to retry tok-b. */
      const firstAttempt = async () => {
        const s = await h.sendable(NOON, { tokens: ['tok-a', 'tok-b'] });
        mockFcmSend.mockImplementation(
          fcmAnswers({ 'tok-a': fcmError(), 'tok-b': fcmError(SERVER_BUSY) }),
        );
        const id = await h.planned(s, NOON);
        await expect(h.engine.process(id, NOON)).resolves.toEqual({
          status: 'retry_wait',
          at: plus(NOON, MINUTE),
        });
        return { s, id };
      };
      /** Never told again that day: the key and the cap place stay taken. */
      const expectKeptAsUnknown = async (s: Sendable, id: string, at: Date) => {
        expect(await h.row(id)).toMatchObject({
          status: 'unknown',
          reason: 'ambiguous',
          holdsKey: true,
          mayHaveShown: true,
        });
        expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 1 });
        await expect(
          h.engine.plan(
            { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt: at },
            at,
          ),
        ).resolves.toEqual({ planned: false, reason: 'duplicate' });
      };

      it('every retry "not now": unknown, not failed', async () => {
        const { s, id } = await firstAttempt();
        const first = plus(NOON, MINUTE);
        const second = plus(first, 5 * MINUTE);

        await expect(h.engine.process(id, first)).resolves.toEqual({
          status: 'retry_wait',
          at: second,
        });
        await expect(h.engine.process(id, second)).resolves.toEqual({
          status: 'unknown',
          reason: 'ambiguous',
        });

        expect(tokensSent()).toEqual(['tok-a', 'tok-b', 'tok-b', 'tok-b']);
        await expectKeptAsUnknown(s, id, second);
      });

      it('the retried device turns out dead: unknown, not failed', async () => {
        const { s, id } = await firstAttempt();
        const first = plus(NOON, MINUTE);
        mockFcmSend.mockImplementation(
          fcmAnswers({ 'tok-b': fcmError('messaging/registration-token-not-registered') }),
        );

        await expect(h.engine.process(id, first)).resolves.toEqual({
          status: 'unknown',
          reason: 'ambiguous',
        });

        expect(tokensSent()).toEqual(['tok-a', 'tok-b', 'tok-b']);
        await expectKeptAsUnknown(s, id, first);
      });

      it('crashed claims while waiting to retry: unknown, not failed', async () => {
        const { s, id } = await firstAttempt();
        const first = plus(NOON, MINUTE);
        await h.col('notification_sends').updateOne({ _id: oid(id) }, { $set: { attempt: 10 } });

        await expect(h.engine.process(id, first)).resolves.toEqual({
          status: 'unknown',
          reason: 'ambiguous',
        });

        expect(tokensSent()).toEqual(['tok-a', 'tok-b']);
        await expectKeptAsUnknown(s, id, first);
      });

      it('the offer sold out by the retry: unknown, not skipped', async () => {
        const { s, id } = await firstAttempt();
        const first = plus(NOON, MINUTE);
        await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });

        await expect(h.engine.process(id, first)).resolves.toEqual({
          status: 'unknown',
          reason: 'ambiguous',
        });

        expect(tokensSent()).toEqual(['tok-a', 'tok-b']);
        await expectKeptAsUnknown(s, id, first);
      });
    });

    it('nothing shown, the offer sold out by the retry: skipped, the key and the cap given back', async () => {
      const s = await h.sendable(NOON);
      mockFcmSend.mockImplementation(
        fcmAnswers({ 'tok-a': fcmError('messaging/server-unavailable') }),
      );
      const id = await h.planned(s, NOON);
      const first = plus(NOON, MINUTE);
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'retry_wait',
        at: first,
      });
      await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });

      await expect(h.engine.process(id, first)).resolves.toEqual({
        status: 'skipped',
        reason: 'not_orderable',
      });

      expect(await h.row(id)).toMatchObject({
        status: 'skipped',
        holdsKey: false,
        mayHaveShown: false,
      });
      expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 0 });
      await expect(
        h.engine.plan(
          { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt: first },
          first,
        ),
      ).resolves.toMatchObject({ planned: true });
    });
  });

  describe('devices', () => {
    it('no device: failed no_device, the key and the cap given back', async () => {
      const s = await h.sendable(NOON, { tokens: [] });
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'failed',
        reason: 'no_device',
      });
      expect(await h.row(id)).toMatchObject({ holdsKey: false });
      expect((await h.promotional(s.userId)).count).toBeUndefined();
    });

    it('every device refused by the OS: skipped os_denied, not a failure', async () => {
      const id = await h.planned(
        await h.sendable(NOON, { tokens: ['tok-a'], denied: ['tok-a'] }),
        NOON,
      );

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'os_denied',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('a device the OS refuses is left out, the others are sent to', async () => {
      const id = await h.planned(
        await h.sendable(NOON, { tokens: ['tok-a', 'tok-b'], denied: ['tok-b'] }),
        NOON,
      );

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });
      expect(tokensSent()).toEqual(['tok-a']);
    });

    it('an answer FCM may have shown (a timeout): unknown, the key kept, never sent again', async () => {
      mockFcmSend.mockImplementation(fcmAnswers({ 'tok-a': fcmError() }));
      const id = await h.planned(await h.sendable(NOON), NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'unknown',
        reason: 'ambiguous',
      });
      expect(await h.row(id)).toMatchObject({ holdsKey: true });
      await expect(h.engine.process(id, plus(NOON, 10 * MINUTE))).resolves.toEqual({
        status: 'not_claimed',
      });
      expect(mockFcmSend).toHaveBeenCalledTimes(1);
    });

    it('every device dead: failed rejected, the key and the cap given back', async () => {
      mockFcmSend.mockImplementation(
        fcmAnswers({ 'tok-a': fcmError('messaging/registration-token-not-registered') }),
      );
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'failed',
        reason: 'rejected',
      });
      expect(await h.row(id)).toMatchObject({ holdsKey: false });
      expect((await h.promotional(s.userId)).count).toBe(0);
    });
  });

  describe('the key and the cap', () => {
    it('a second plan for the same person, offer and Tunis day is refused', async () => {
      const s = await h.sendable(NOON);
      await h.planned(s, NOON);

      await expect(
        h.engine.plan({
          type: 'favorite_back',
          userId: s.userId,
          offerId: s.offerId,
          dueAt: plus(NOON, 2 * 60 * MINUTE),
        }),
      ).resolves.toEqual({
        planned: false,
        reason: 'duplicate',
      });
      // 23:30 Tunis is still the 29th; 00:30 is the 30th, a new key.
      await expect(
        h.engine.plan({
          type: 'favorite_back',
          userId: s.userId,
          offerId: s.offerId,
          dueAt: new Date('2026-10-29T23:30:00.000Z'),
        }),
      ).resolves.toMatchObject({
        planned: true,
      });
    });

    it('queues the job at the due time, and a lost enqueue still leaves the row for the sweep', async () => {
      const s = await h.sendable(NOON);
      h.queue.add.mockRejectedValueOnce(new Error('redis down'));
      const due = plus(NOON, 10 * MINUTE);

      const result = await h.engine.plan(
        { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt: due },
        NOON,
      );

      expect(result).toMatchObject({ planned: true });
      const sendId = result.planned ? result.sendId : '';
      expect(h.queue.add).toHaveBeenCalledWith(
        ENGINE_SEND_JOB,
        { sendId },
        { ...ENGINE_SEND_JOB_OPTIONS, jobId: engineSendJobId(sendId, due), delay: 10 * MINUTE },
      );
      expect(await h.row(sendId)).toMatchObject({ status: 'planned', nextAttemptAt: due });
      await expect(h.engine.sweep(due)).resolves.toEqual({ unknown: 0, queued: 1 });
    });

    it('a cap skip gives the key back, and a later comeback that day reaches the person', async () => {
      const others = [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()];
      const s = await h.sendable(NOON, {
        preference: { promotionalDay: '2026-10-29', promotionalSends: others },
      });
      const first = await h.planned(s, NOON);

      await expect(h.engine.process(first, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap_reached',
      });
      expect(await h.row(first)).toMatchObject({ holdsKey: false });

      // Another push of the day ended unsent and gave its place back.
      await h
        .col('notification_preferences')
        .updateOne({ userId: oid(s.userId) }, { $set: { promotionalSends: others.slice(1) } });
      const later = plus(NOON, 30 * MINUTE);
      const second = await h.planned(s, later);

      await expect(h.engine.process(second, later)).resolves.toEqual({ status: 'sent' });
      expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 3 });
    });

    it("yesterday's count does not hold today back", async () => {
      const s = await h.sendable(NOON, {
        preference: {
          promotionalDay: '2026-10-28',
          promotionalSends: [new Types.ObjectId(), new Types.ObjectId(), new Types.ObjectId()],
        },
      });

      await expect(h.engine.process(await h.planned(s, NOON), NOON)).resolves.toEqual({
        status: 'sent',
      });
      expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 1 });
    });
  });

  describe('quiet hours (22:00 - 08:00 Tunis)', () => {
    it.each([
      ['21:59', '2026-10-29T20:59:00.000Z'],
      ['08:00', '2026-10-30T07:00:00.000Z'],
    ])('%s: sent', async (_label, iso) => {
      const now = new Date(iso);
      const id = await h.planned(await h.sendable(now), now);

      await expect(h.engine.process(id, now)).resolves.toEqual({ status: 'sent' });
    });

    it.each([
      ['22:00', '2026-10-29T21:00:00.000Z', '2026-10-30T07:00:00.000Z'],
      ['07:59', '2026-10-30T06:59:00.000Z', '2026-10-30T07:00:00.000Z'],
    ])(
      '%s: held until 08:00, the key kept, nothing sent, the job queued for the release',
      async (_label, iso, release) => {
        const now = new Date(iso);
        const until = new Date(release);
        const id = await h.planned(await h.sendable(now), now);

        await expect(h.engine.process(id, now)).resolves.toEqual({ status: 'held', until });

        expect(await h.row(id)).toMatchObject({
          status: 'held',
          holdsKey: true,
          nextAttemptAt: until,
          heldUntil: until,
        });
        expect(await h.row(id)).not.toHaveProperty('leaseOwner');
        expect(mockFcmSend).not.toHaveBeenCalled();
        expect(h.queue.add).toHaveBeenLastCalledWith(
          ENGINE_SEND_JOB,
          { sendId: id },
          {
            ...ENGINE_SEND_JOB_OPTIONS,
            jobId: engineSendJobId(id, until),
            delay: until.getTime() - now.getTime(),
          },
        );
      },
    );

    it('held, then released into a closed window: skipped, the key given back', async () => {
      const now = new Date('2026-10-29T21:30:00.000Z');
      const release = new Date('2026-10-30T07:00:00.000Z');
      const id = await h.planned(
        await h.sendable(now, { offer: { availableUntil: new Date('2026-10-29T22:30:00.000Z') } }),
        now,
      );

      await expect(h.engine.process(id, now)).resolves.toEqual({ status: 'held', until: release });
      await expect(h.engine.process(id, release)).resolves.toEqual({
        status: 'skipped',
        reason: 'not_orderable',
      });

      expect(await h.row(id)).toMatchObject({
        status: 'skipped',
        holdsKey: false,
        heldUntil: release,
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('consent revoked while held: caught at the release', async () => {
      const now = new Date('2026-10-29T21:30:00.000Z');
      const release = new Date('2026-10-30T07:00:00.000Z');
      const s = await h.sendable(now, {
        offer: { availableUntil: new Date('2026-10-30T15:00:00.000Z') },
      });
      const id = await h.planned(s, now);

      await h.engine.process(id, now);
      await h
        .col('notification_preferences')
        .updateOne(
          { userId: oid(s.userId) },
          { $set: { 'consents.favoriteBack.status': 'revoked', 'channels.offers.push': false } },
        );

      await expect(h.engine.process(id, release)).resolves.toEqual({
        status: 'skipped',
        reason: 'no_consent',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('switches and wording', () => {
    it.each([
      ['the flag is off', () => (h.env['FEATURE_FAVORITE_BACK'] = 'false')],
      ['the flag is not exactly "true"', () => (h.env['FEATURE_FAVORITE_BACK'] = 'TRUE')],
      [
        'the admin switched the type off',
        async () => {
          await h.settingsVersion(1, {
            ...DEFAULT_ENGINE_SETTINGS,
            types: { favorite_back: { enabled: false } },
          });
        },
      ],
    ])('%s: skipped type_disabled, the key given back', async (_label, turnOff) => {
      const id = await h.planned(await h.sendable(NOON), NOON);
      await turnOff();

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'type_disabled',
      });
      expect(await h.row(id)).toMatchObject({ holdsKey: false });
    });

    it('the admin wording, when it passes the guard: sent as written, recorded as admin with its version', async () => {
      const title = 'Back in stock {emoji}';
      await h.settingsVersion(2, DEFAULT_ENGINE_SETTINGS, {
        favorite_back: everyLocale({ title }),
      });
      const id = await h.planned(await h.sendable(NOON), NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });

      expect(mockFcmSend.mock.calls[0]?.[0].notification?.title).toBe('Back in stock \u{1F950}');
      expect(await h.row(id)).toMatchObject({ copySource: 'admin', copyVersion: 2 });
    });

    it('an admin wording that fails the guard at send: the default goes, Sentry is told, the row says default', async () => {
      const title = 'HURRY {emoji}';
      await h.settingsVersion(3, DEFAULT_ENGINE_SETTINGS, {
        favorite_back: everyLocale({ title }),
      });
      const id = await h.planned(await h.sendable(NOON), NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });

      expect(mockFcmSend.mock.calls[0]?.[0].notification?.title).not.toContain('HURRY');
      expect(await h.row(id)).toMatchObject({ copySource: 'default', copyVersion: 3 });
      expect(h.sentry.captureMessage).toHaveBeenCalledWith(
        expect.stringContaining('admin push wording'),
        'warning',
        expect.objectContaining({
          notificationEngine: expect.objectContaining({ copyVersion: 3 }),
        }),
        ['notification-engine-admin-copy', '3'],
      );
    });

    it('settings that cannot be read: nothing sent under the defaults, the row left for the sweep, Sentry told', async () => {
      // The admin turned the type off; a send that fell back to the defaults would go out.
      await h.settingsVersion(1, {
        ...DEFAULT_ENGINE_SETTINGS,
        types: { favorite_back: { enabled: false } },
      });
      const id = await h.planned(await h.sendable(NOON), NOON);
      const down = jest
        .spyOn(h.engineSettings as unknown as { latest(): Promise<unknown> }, 'latest')
        .mockRejectedValueOnce(new Error('store down'));

      const first = await h.engine.process(id, NOON);
      down.mockRestore();

      expect(first).toEqual({ status: 'check_failed' });
      expect(mockFcmSend).not.toHaveBeenCalled();
      expect(await h.row(id)).toMatchObject({
        status: 'processing',
        holdsKey: true,
        nextAttemptAt: plus(NOON, MINUTE),
      });
      expect(h.sentry.captureException).toHaveBeenCalledTimes(1);
      // Claimed again once the lease ends, under the settings now readable.
      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({
        status: 'skipped',
        reason: 'type_disabled',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('retention', () => {
    it('send rows are deleted 90 days after they were created (send_ttl)', async () => {
      const indexes = await h.col('notification_sends').indexes();

      const ttl = indexes.find(index => index.name === 'send_ttl');
      expect(ttl?.key).toEqual({ createdAt: 1 });
      expect(ttl?.expireAfterSeconds).toBe(7_776_000);
    });
  });

  describe('the sweep', () => {
    it('re-queues what is due (planned, held, retry_wait, a lapsed lease), nothing early and nothing finished', async () => {
      const due = [
        await h.planned(await h.sendable(NOON), NOON),
        await h.planned(await h.sendable(NOON), plus(NOON, -MINUTE)),
      ];
      const early = await h.planned(await h.sendable(NOON), plus(NOON, MINUTE));
      const sent = await h.planned(await h.sendable(NOON), NOON);
      await h.engine.process(sent, NOON);
      await h
        .col('notification_sends')
        .updateOne(
          { _id: oid(due[1] ?? '') },
          { $set: { status: 'processing', leaseOwner: 'crashed-worker' } },
        );
      h.queue.add.mockClear();

      await expect(h.engine.sweep(NOON)).resolves.toEqual({ unknown: 0, queued: 2 });

      const queued = h.queue.add.mock.calls.map(([, data]) => (data as { sendId: string }).sendId);
      expect(queued.sort()).toEqual([...due].sort());
      expect(queued).not.toContain(early);
    });
  });
});
