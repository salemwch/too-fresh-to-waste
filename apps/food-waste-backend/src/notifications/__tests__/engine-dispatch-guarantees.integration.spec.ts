/**
 * What the engine promises around a dispatch, on a real replica set: ids are
 * read one way, the cap place belongs to the send (never to a worker), a
 * worker that lost the row writes nothing, a slow FCM cannot outlive the
 * lease, the admin's settings reach the send, the checks run in their order,
 * and the sweep reaches every due row. Real: everything in
 * test/helpers/notification-engine-harness.ts but FCM's `send`, the queue and
 * Sentry.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/engine-dispatch-guarantees
 */
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  fcmError,
  oid,
} from '../../../test/helpers/notification-engine-harness';
import { NOTIFICATION_DEVICE_TOKENS_MAX } from '../../common/constants/document-limits.constant';
import { DISPATCH_TIMEOUT_MS, MAX_CLAIMS, SWEEP_BATCH } from '../engine/ledger/send-ledger';
import { type ProcessOutcome } from '../engine/notification-engine.service';
import { PromotionalCapService } from '../engine/promotional-cap.service';
import { DEFAULT_ENGINE_SETTINGS } from '../engine/settings/engine-settings';
import { PushNotificationService } from '../services/push-notification.service';
import { hashToken, type PushDispatchOptions } from '../utils/push-device-result.util';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
/** 12:00 in Tunis (UTC+1). */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const DAY = '2026-10-29';
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);
const tokensSent = () => mockFcmSend.mock.calls.map(([message]) => message.token);
/** A Tunis day on which `n` other sends already hold a place. */
const dayWith = (n: number) => ({
  promotionalDay: DAY,
  promotionalSends: Array.from({ length: n }, () => new Types.ObjectId()),
});

type Reserve = PromotionalCapService['reserve'];
const realReserve = PromotionalCapService.prototype.reserve;
/** The next `reserve` runs `around(take)`, where `take` is the real reservation. */
const aroundNextReserve = (around: (take: () => Promise<boolean>) => Promise<boolean>) =>
  jest.spyOn(PromotionalCapService.prototype, 'reserve').mockImplementationOnce(async function (
    this: PromotionalCapService,
    ...args: Parameters<Reserve>
  ) {
    const took = await around(async () => {
      const result = await realReserve.apply(this, args);
      return result;
    });
    return took;
  });

describe('the engine around a dispatch (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`engine_dispatch_guarantees_${Date.now()}`);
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

  /** Another worker takes the row over while this one reads the offer. */
  const takenOverDuringChecks = (id: string, alsoThen?: () => Promise<void>) => {
    const load = h.factsLoader.load.bind(h.factsLoader);
    return jest.spyOn(h.factsLoader, 'load').mockImplementationOnce(async (offerId, now) => {
      await h
        .col('notification_sends')
        .updateOne({ _id: oid(id) }, { $set: { leaseOwner: 'worker-b' } });
      await alsoThen?.();
      const read = await load(offerId, now);
      return read;
    });
  };

  describe('ids are read one way (F5)', () => {
    it('an id written in capitals is the same person and offer: the second plan is a duplicate', async () => {
      const s = await h.sendable(NOON);
      await h.planned(s, NOON);

      await expect(
        h.engine.plan(
          {
            type: 'favorite_back',
            userId: s.userId.toUpperCase(),
            offerId: s.offerId.toUpperCase(),
            dueAt: NOON,
          },
          NOON,
        ),
      ).resolves.toEqual({ planned: false, reason: 'duplicate' });
      expect(await h.col('notification_sends').countDocuments({})).toBe(1);
    });

    it.each([
      ['userId', 'not-an-id'],
      ['userId', 'twelve-bytes'],
      ['offerId', ''],
      ['episodeId', 'nope'],
    ])('refuses a %s of %j, typed, and writes nothing', async (field, bad) => {
      const s = await h.sendable(NOON);

      await expect(
        h.engine.plan(
          {
            type: 'favorite_back',
            userId: s.userId,
            offerId: s.offerId,
            dueAt: NOON,
            [field]: bad,
          },
          NOON,
        ),
      ).resolves.toEqual({ planned: false, reason: 'invalid_id' });
      expect(await h.col('notification_sends').countDocuments({})).toBe(0);
      expect(h.queue.add).not.toHaveBeenCalled();
    });
  });

  describe('dispatch sends to what the engine chose (F12, F27)', () => {
    it('a device registered between the checks and the dispatch gets nothing from that dispatch', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      aroundNextReserve(async take => {
        await h
          .col('notification_preferences')
          .updateOne({ userId: oid(s.userId) }, { $set: { deviceTokens: ['tok-a', 'tok-new'] } });
        const took = await take();
        return took;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });

      expect(tokensSent()).toEqual(['tok-a']);
    });

    it('eleven devices, the ten newest refused by the OS: skipped os_denied, the oldest is not one of the ten', async () => {
      const tokens = Array.from(
        { length: NOTIFICATION_DEVICE_TOKENS_MAX + 1 },
        (_, i) => `t${String(i).padStart(2, '0')}`,
      );
      const s = await h.sendable(NOON, { tokens, denied: tokens.slice(1) });
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'os_denied',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('the cap place belongs to the send (F13, F20)', () => {
    it('a worker that lost the row during the checks takes no place', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      takenOverDuringChecks(id);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(mockFcmSend).not.toHaveBeenCalled();
      expect(await h.promotional(s.userId)).toEqual({ day: undefined, count: undefined });
    });

    it('the owner is not blocked by a place a worker that lost the row still holds for it', async () => {
      const s = await h.sendable(NOON, { preference: dayWith(2) });
      const id = await h.planned(s, NOON);
      let owner: ProcessOutcome | undefined;
      aroundNextReserve(async take => {
        const took = await take();
        // This worker's lease runs out here: the next one claims the row and gets to its own reservation.
        owner = await h.engine.process(id, plus(NOON, MINUTE));
        return took;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(owner).toEqual({ status: 'sent' });
      expect(tokensSent()).toEqual(['tok-a']);
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 3 });
    });

    it('a worker that dies after taking the place: the next claim sends on that place, never a second', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      aroundNextReserve(async take => {
        await take();
        throw new Error('worker died');
      });

      await expect(h.engine.process(id, NOON)).rejects.toThrow('worker died');
      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({ status: 'sent' });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 1 });
    });

    it('a worker that dies after taking the place, then the offer sells out: the place is given back', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      aroundNextReserve(async take => {
        await take();
        throw new Error('worker died');
      });
      await expect(h.engine.process(id, NOON)).rejects.toThrow('worker died');
      await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });

      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({
        status: 'skipped',
        reason: 'not_orderable',
      });

      expect(await h.row(id)).toMatchObject({ holdsKey: false });
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 0 });
    });

    it('a cap skip leaves the full day full: it gives back no place it did not take, and says it held none', async () => {
      const s = await h.sendable(NOON, { preference: dayWith(3) });
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap_reached',
      });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 3 });
      expect(await h.row(id)).not.toHaveProperty('capDay');
    });

    it('a worker that takes the place after the next worker ended the row and gave it back: gives it back too (N1)', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      let next: ProcessOutcome | undefined;
      aroundNextReserve(async take => {
        // This worker stalls here past its lease: the next one claims the row, finds the offer sold out and ends it.
        await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });
        next = await h.engine.process(id, plus(NOON, MINUTE));
        const took = await take();
        return took;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(next).toEqual({ status: 'skipped', reason: 'not_orderable' });
      expect(mockFcmSend).not.toHaveBeenCalled();
      expect(await h.row(id)).toMatchObject({ status: 'skipped', holdsKey: false });
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 0 });
    });

    it('a worker that takes the place after the next worker sent on it: the one place stays (N1)', async () => {
      const s = await h.sendable(NOON, { preference: dayWith(1) });
      const id = await h.planned(s, NOON);
      let next: ProcessOutcome | undefined;
      aroundNextReserve(async take => {
        next = await h.engine.process(id, plus(NOON, MINUTE));
        const took = await take();
        return took;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(next).toEqual({ status: 'sent' });
      expect(tokensSent()).toEqual(['tok-a']);
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 2 });
    });

    /** "Not now" from the only device: the row waits to retry, holding one place. */
    const waitingToRetry = async () => {
      const s = await h.sendable(NOON);
      mockFcmSend.mockImplementation(
        fcmAnswers({ 'tok-a': fcmError('messaging/server-unavailable') }),
      );
      const id = await h.planned(s, NOON);
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'retry_wait',
        at: plus(NOON, MINUTE),
      });
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 1 });
      return { s, id };
    };

    it('a retry whose worker loses the row keeps the place the row holds', async () => {
      const { s, id } = await waitingToRetry();
      takenOverDuringChecks(id);

      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({
        status: 'lease_lost',
      });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 1 });
    });

    it('a row holding a place, nothing shown, given up after crashed claims: the place is given back', async () => {
      const { s, id } = await waitingToRetry();
      await h
        .col('notification_sends')
        .updateOne({ _id: oid(id) }, { $set: { attempt: MAX_CLAIMS } });

      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({
        status: 'failed',
        reason: 'claims_exhausted',
      });

      const row = await h.row(id);
      expect(row).toMatchObject({ holdsKey: false });
      expect(row).not.toHaveProperty('capDay');
      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 0 });
    });
  });

  describe('the place is taken on the Tunis day the push goes (N2)', () => {
    /** 21:59 in Tunis: the first dispatch's "not now" retries at 22:00, inside the quiet hours. */
    const LATE = new Date('2026-10-29T20:59:00.000Z');
    /** 08:00 in Tunis the next morning, when the quiet hours end. */
    const MORNING = new Date('2026-10-30T07:00:00.000Z');
    const NEXT_DAY = '2026-10-30';

    /** "Not now" at 21:59, then held through the night: the row holds a place of the 29th. */
    const heldIntoTheNextDay = async (nextDay: object = {}) => {
      const s = await h.sendable(LATE, {
        offer: { availableUntil: plus(MORNING, 3 * 60 * MINUTE) },
      });
      mockFcmSend.mockImplementationOnce(
        fcmAnswers({ 'tok-a': fcmError('messaging/server-unavailable') }),
      );
      const id = await h.planned(s, LATE);
      await expect(h.engine.process(id, LATE)).resolves.toEqual({
        status: 'retry_wait',
        at: plus(LATE, MINUTE),
      });
      await expect(h.engine.process(id, plus(LATE, MINUTE))).resolves.toEqual({
        status: 'held',
        until: MORNING,
      });
      expect(await h.row(id)).toMatchObject({ capDay: DAY });
      await h
        .col('notification_preferences')
        .updateOne({ userId: oid(s.userId) }, { $set: nextDay });
      return { s, id };
    };

    it('the next day already at the cap: skipped cap_reached, not sent over the cap', async () => {
      const { s, id } = await heldIntoTheNextDay({
        promotionalDay: NEXT_DAY,
        promotionalSends: Array.from({ length: 3 }, () => new Types.ObjectId()),
      });

      await expect(h.engine.process(id, MORNING)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap_reached',
      });

      expect(mockFcmSend).toHaveBeenCalledTimes(1);
      expect(await h.promotional(s.userId)).toEqual({ day: NEXT_DAY, count: 3 });
      expect(await h.row(id)).toMatchObject({ holdsKey: false });
    });

    it('the next day with room: sent on a place of that day, and the row says so', async () => {
      const { s, id } = await heldIntoTheNextDay();

      await expect(h.engine.process(id, MORNING)).resolves.toEqual({ status: 'sent' });

      expect(await h.promotional(s.userId)).toEqual({ day: NEXT_DAY, count: 1 });
      expect(await h.row(id)).toMatchObject({ status: 'sent', capDay: NEXT_DAY });
    });

    it('a retry the same day sends on the place it holds: no second place', async () => {
      const s = await h.sendable(NOON, { preference: dayWith(2) });
      mockFcmSend.mockImplementationOnce(
        fcmAnswers({ 'tok-a': fcmError('messaging/server-unavailable') }),
      );
      const id = await h.planned(s, NOON);
      await h.engine.process(id, NOON);

      await expect(h.engine.process(id, plus(NOON, MINUTE))).resolves.toEqual({ status: 'sent' });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 3 });
    });
  });

  describe('capDay means the send held a place that day (C4)', () => {
    it('a send that gave its place back keeps no capDay', async () => {
      const s = await h.sendable(NOON);
      mockFcmSend.mockImplementation(
        fcmAnswers({ 'tok-a': fcmError('messaging/registration-token-not-registered') }),
      );
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'failed',
        reason: 'rejected',
      });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 0 });
      expect(await h.row(id)).not.toHaveProperty('capDay');
    });

    it('a send that may have shown keeps its place and its capDay', async () => {
      const s = await h.sendable(NOON);
      mockFcmSend.mockImplementation(fcmAnswers({ 'tok-a': fcmError() }));
      const id = await h.planned(s, NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'unknown',
        reason: 'ambiguous',
      });

      expect(await h.promotional(s.userId)).toEqual({ day: DAY, count: 1 });
      expect(await h.row(id)).toMatchObject({ capDay: DAY });
    });
  });

  describe('slow checks (C3)', () => {
    it('checks that ran five minutes: the dispatch lease counts from the dispatch, so the sweep leaves the live dispatch alone', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      const realNow = Date.now.bind(Date);
      let skew = 0;
      jest.spyOn(Date, 'now').mockImplementation(() => realNow() + skew);
      const load = h.factsLoader.load.bind(h.factsLoader);
      jest.spyOn(h.factsLoader, 'load').mockImplementationOnce(async (offerId, now) => {
        skew = 5 * MINUTE;
        const read = await load(offerId, now);
        return read;
      });
      const swept: unknown[] = [];
      mockFcmSend.mockImplementation(async message => {
        // A sweep tick a minute into the dispatch.
        swept.push(await h.engine.sweep(plus(NOON, 6 * MINUTE)));
        const sent = await fcmAnswers({})(message);
        return sent;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });

      expect(swept).toEqual([{ unknown: 0, queued: 0 }]);
      expect(await h.row(id)).toMatchObject({ status: 'sent' });
    });
  });

  describe('a worker that lost the row writes nothing (F21)', () => {
    it('cannot end the row the next worker claimed', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      // Its stale read finds the offer sold out: it would end the row skipped.
      takenOverDuringChecks(id, async () => {
        await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'lease_lost' });

      expect(await h.row(id)).toMatchObject({
        status: 'processing',
        leaseOwner: 'worker-b',
        holdsKey: true,
      });
    });

    it('cannot hold the row the next worker claimed', async () => {
      const at = new Date('2026-10-29T21:30:00.000Z');
      const id = await h.planned(await h.sendable(at), at);
      takenOverDuringChecks(id);

      await expect(h.engine.process(id, at)).resolves.toEqual({ status: 'lease_lost' });

      const row = await h.row(id);
      expect(row).toMatchObject({ status: 'processing', leaseOwner: 'worker-b' });
      expect(row).not.toHaveProperty('heldUntil');
      expect(h.queue.add).toHaveBeenCalledTimes(1);
    });
  });

  describe('crashed claims (F26)', () => {
    it(`the ${MAX_CLAIMS}th claim still runs; the one after gives up`, async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h
        .col('notification_sends')
        .updateOne({ _id: oid(id) }, { $set: { attempt: MAX_CLAIMS - 1 } });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });
      expect((await h.row(id))['attempt']).toBe(MAX_CLAIMS);
    });
  });

  describe("the admin's settings reach the send (F22)", () => {
    const withSettings = async (over: object) => {
      await h.settingsVersion(1, { ...DEFAULT_ENGINE_SETTINGS, ...over });
    };

    it('moved quiet hours (20:00 - 06:00): 21:00 is held until 06:00', async () => {
      await withSettings({ quietHours: { start: '20:00', end: '06:00' } });
      const at = new Date('2026-10-29T20:00:00.000Z');
      const until = new Date('2026-10-30T05:00:00.000Z');
      const id = await h.planned(await h.sendable(at), at);

      await expect(h.engine.process(id, at)).resolves.toEqual({ status: 'held', until });
    });

    it('moved quiet hours (20:00 - 06:00): 07:00 is sent', async () => {
      await withSettings({ quietHours: { start: '20:00', end: '06:00' } });
      const at = new Date('2026-10-30T06:00:00.000Z');
      const id = await h.planned(await h.sendable(at), at);

      await expect(h.engine.process(id, at)).resolves.toEqual({ status: 'sent' });
    });

    it('a cap of one: a second push that day is skipped', async () => {
      await withSettings({ maxPromotionalPerDay: 1 });
      const s = await h.sendable(NOON, { preference: dayWith(1) });

      await expect(h.engine.process(await h.planned(s, NOON), NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'cap_reached',
      });
    });

    it('a pickup cutoff of 90 minutes: a pickup ending in an hour is skipped', async () => {
      await withSettings({ minMinutesBeforePickupEnds: 90 });
      const s = await h.sendable(NOON, { offer: { availableUntil: plus(NOON, 60 * MINUTE) } });

      await expect(h.engine.process(await h.planned(s, NOON), NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'pickup_ending',
      });
    });

    it('a scarcity limit of 2: three bags left are not called scarce', async () => {
      await withSettings({ scarcityMaxLeft: 2 });
      const s = await h.sendable(NOON);

      await expect(h.engine.process(await h.planned(s, NOON), NOON)).resolves.toEqual({
        status: 'sent',
      });
      const body = mockFcmSend.mock.calls[0]?.[0].notification?.body ?? '';
      expect(body).toContain('3 bags');
      expect(body).not.toContain('Only 3 left');
    });
  });

  describe('the checks run in their order (F23)', () => {
    /** 23:00 in Tunis: inside the quiet hours. */
    const LATE = new Date('2026-10-29T22:00:00.000Z');

    it('a gone offer at 23:00 ends at once, not held until morning', async () => {
      const s = await h.sendable(LATE, { offer: { isDeleted: true } });

      await expect(h.engine.process(await h.planned(s, LATE), LATE)).resolves.toEqual({
        status: 'skipped',
        reason: 'offer_gone',
      });
    });

    it('no consent at 23:00 ends at once, not held until morning', async () => {
      const s = await h.sendable(LATE, {
        preference: { consents: { favoriteBack: { status: 'revoked' } } },
      });

      await expect(h.engine.process(await h.planned(s, LATE), LATE)).resolves.toEqual({
        status: 'skipped',
        reason: 'no_consent',
      });
    });
  });

  describe('a slow FCM (F14)', () => {
    it('a device FCM does not answer in time may have shown it; the result lands inside the lease', async () => {
      // FCM never answers.
      mockFcmSend.mockReturnValue(new Promise<string>(() => undefined));
      const dispatch = PushNotificationService.prototype.dispatch;
      const asked: PushDispatchOptions[] = [];
      jest.spyOn(PushNotificationService.prototype, 'dispatch').mockImplementation(async function (
        this: PushNotificationService,
        target,
        payload,
        options = {},
      ) {
        asked.push(options);
        // The engine's own timeout, shortened so the spec does not wait for it.
        const answers = await dispatch.call(this, target, payload, { ...options, timeoutMs: 20 });
        return answers;
      });
      const id = await h.planned(await h.sendable(NOON), NOON);

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'unknown',
        reason: 'ambiguous',
      });

      expect((await h.row(id))['devices']).toEqual([
        expect.objectContaining({ tokenHash: hashToken('tok-a'), result: 'ambiguous', attempt: 1 }),
      ]);
      expect(asked).toEqual([
        expect.objectContaining({
          timeoutMs: DISPATCH_TIMEOUT_MS,
          onlyTokenHashes: new Set([hashToken('tok-a')]),
        }),
      ]);
    }, 10_000);
  });

  describe('the sweep (F15, F25)', () => {
    /** Due rows written straight to the collection, oldest first: `i` minutes overdue. */
    const dueRows = async (count: number) => {
      const rows = Array.from({ length: count }, (_, i) => ({
        _id: new Types.ObjectId(),
        type: 'favorite_back',
        userId: new Types.ObjectId(),
        offerId: new Types.ObjectId(),
        sendKey: `favorite_back:sweep-${i}`,
        holdsKey: true,
        status: 'planned',
        dueAt: plus(NOON, -(count - i) * MINUTE),
        nextAttemptAt: plus(NOON, -(count - i) * MINUTE),
        attempt: 0,
        dispatchCount: 0,
      }));
      await h.col('notification_sends').insertMany(rows);
      return rows.map(row => row._id.toHexString());
    };
    const queuedIds = () =>
      h.queue.add.mock.calls.map(([, data]) => (data as { sendId: string }).sendId);

    it('re-queues every due row in one tick, more than one batch of them', async () => {
      const ids = await dueRows(2 * SWEEP_BATCH + 1);

      await expect(h.engine.sweep(NOON)).resolves.toEqual({
        unknown: 0,
        queued: 2 * SWEEP_BATCH + 1,
      });

      expect([...queuedIds()].sort()).toEqual([...ids].sort());
    });

    it("pages on the index that gives the sweep's order (send_due)", async () => {
      const indexes = await h.col('notification_sends').indexes();

      expect(indexes.find(index => index.name === 'send_due')?.key).toEqual({
        nextAttemptAt: 1,
        _id: 1,
      });
    });

    it('rows due at the same instant across a page edge are each queued once', async () => {
      const at = plus(NOON, -MINUTE);
      const rows = Array.from({ length: SWEEP_BATCH + 5 }, (_, i) => ({
        _id: new Types.ObjectId(),
        type: 'favorite_back',
        userId: new Types.ObjectId(),
        offerId: new Types.ObjectId(),
        sendKey: `favorite_back:wave-${i}`,
        holdsKey: true,
        status: 'planned',
        dueAt: at,
        nextAttemptAt: at,
        attempt: 0,
        dispatchCount: 0,
      }));
      await h.col('notification_sends').insertMany(rows);

      await expect(h.engine.sweep(NOON)).resolves.toEqual({
        unknown: 0,
        queued: SWEEP_BATCH + 5,
      });

      expect(new Set(queuedIds()).size).toBe(SWEEP_BATCH + 5);
    });

    it('a tick whose time is spent stops after the page in hand, the oldest first; the next tick goes on', async () => {
      const ids = await dueRows(SWEEP_BATCH + 3);

      await expect(h.engine.sweep(NOON, 0)).resolves.toEqual({ unknown: 0, queued: SWEEP_BATCH });
      expect([...queuedIds()].sort()).toEqual(ids.slice(0, SWEEP_BATCH).sort());
    });
  });
});
