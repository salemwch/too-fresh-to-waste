/**
 * What a sent favourite-back push led to (plan 1C, Task 3), on a real replica
 * set: the open, the purchase within 3 hours (after an open or without one),
 * the opt-outs within 24 hours, the OS revoke and the favourite removal, each
 * written once onto the send row, and the listener that hands each event to
 * the recorder. Real: the engine harness (the engine sends each row, FCM
 * stubbed), OutcomeRecorder, OutcomeListener.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/favorite-back-outcomes
 */
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  fcmError,
  oid,
  type Sendable,
} from '../../../test/helpers/notification-engine-harness';
import { OrderPurchasedEvent } from '../../common/events/order.events';
import { FavoriteRemovedEvent } from '../../common/events/favorite.events';
import type { SentryService } from '../../common/services/sentry.service';
import { OutcomeListener } from '../outcomes/outcome.listener';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const plus = (base: Date, ms: number) => new Date(base.getTime() + ms);

type Json = Record<string, unknown>;

describe('favourite-back outcomes (real MongoDB)', () => {
  let h: EngineHarness;
  let listener: OutcomeListener;

  beforeAll(async () => {
    h = await engineHarness(`favorite_back_outcomes_${Date.now()}`);
    listener = new OutcomeListener(h.recorder, h.sentry as unknown as SentryService);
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

  /** The push planned and sent at `at`; its row id. */
  const sent = async (s: Sendable, at: Date = NOON): Promise<string> => {
    const id = await h.planned(s, at);
    await expect(h.engine.process(id, at)).resolves.toEqual({ status: 'sent' });
    return id;
  };
  /** Another offer of the same shop that the same person saved. */
  const anotherOffer = async (s: Sendable): Promise<Sendable> => {
    const offer = await h.col('offers').findOne({ _id: oid(s.offerId) });
    const offerId = new Types.ObjectId();
    await h.col('offers').insertOne({ ...offer, _id: offerId });
    await h.col('favorites').insertOne({
      userId: oid(s.userId),
      type: 'offer',
      itemId: offerId,
      isActive: true,
      preferences: { pushNotifications: true },
    });
    return { ...s, offerId: offerId.toHexString() };
  };
  const order = (
    s: Sendable,
    createdAt: Date,
    offerIds = [s.offerId],
    orderId = new Types.ObjectId(),
  ) => new OrderPurchasedEvent(orderId.toHexString(), s.userId, offerIds, createdAt);
  const outcomeOf = async (id: string): Promise<Json> => {
    const row = await h.row(id);
    const fields = [
      'openedAt',
      'purchasedAt',
      'purchaseKind',
      'orderId',
      'optOutAt',
      'optOutKind',
      'osPermissionRevokedAt',
      'favoriteRemovedAt',
    ];
    return Object.fromEntries(fields.filter(f => row[f] !== undefined).map(f => [f, row[f]]));
  };

  describe('the open', () => {
    it('the first open sets openedAt; a second tap changes nothing and answers the first', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await expect(h.recorder.open(s.userId, id, plus(NOON, MINUTE))).resolves.toEqual({
        openedAt: plus(NOON, MINUTE),
      });
      await expect(h.recorder.open(s.userId, id, plus(NOON, 2 * MINUTE))).resolves.toEqual({
        openedAt: plus(NOON, MINUTE),
      });

      expect(await outcomeOf(id)).toEqual({ openedAt: plus(NOON, MINUTE) });
    });

    it("another person's push, one that was never sent, and an unknown id: null, nothing written", async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const quiet = await h.sendable(NOON, { preference: { consents: {} } });
      const skippedId = await h.planned(quiet, NOON);
      await h.engine.process(skippedId, NOON);
      expect((await h.row(skippedId))['status']).toBe('skipped');

      await expect(
        h.recorder.open(new Types.ObjectId().toHexString(), id, NOON),
      ).resolves.toBeNull();
      await expect(h.recorder.open(quiet.userId, skippedId, NOON)).resolves.toBeNull();
      await expect(
        h.recorder.open(s.userId, new Types.ObjectId().toHexString(), NOON),
      ).resolves.toBeNull();
      await expect(h.recorder.open(s.userId, 'not-an-id', NOON)).resolves.toBeNull();

      expect(await outcomeOf(id)).toEqual({});
      expect(await outcomeOf(skippedId)).toEqual({});
    });
  });

  describe('an open before the engine wrote sent (lens 1 #10)', () => {
    const openedOn = async (day: string): Promise<number> =>
      (await h.stats.read(day, day)).total.counts.opened;

    it('a tap while FCM is still answering is kept, and counted once when the push ends sent', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      mockFcmSend.mockImplementation(async message => {
        expect((await h.row(id))['status']).toBe('dispatching');
        await h.recorder.open(s.userId, id, plus(NOON, 1000));
        return `msg-${message.token}`;
      });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });
      await h.recorder.open(s.userId, id, plus(NOON, MINUTE));

      expect(await outcomeOf(id)).toEqual({ openedAt: plus(NOON, 1000) });
      expect(await openedOn('2026-10-29')).toBe(1);
    });

    it('a tap on a push that then ends unknown is kept and never counted', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      mockFcmSend.mockImplementation(async () => {
        await h.recorder.open(s.userId, id, plus(NOON, 1000));
        throw fcmError();
      });

      await h.engine.process(id, NOON);

      expect((await h.row(id))['status']).toBe('unknown');
      expect(await outcomeOf(id)).toEqual({ openedAt: plus(NOON, 1000) });
      expect(await openedOn('2026-10-29')).toBe(0);
    });
  });

  describe('the purchase (3 hours)', () => {
    it.each([
      ['2 h 59 after the push: counted', 2 * HOUR + 59 * MINUTE, true],
      ['exactly 3 h after: counted', 3 * HOUR, true],
      ['3 h 01 after: not counted', 3 * HOUR + MINUTE, false],
      ['before the push: not counted', -MINUTE, false],
    ])('%s', async (_label, after, counted) => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await h.recorder.purchase(order(s, plus(NOON, after)));

      expect((await outcomeOf(id))['purchasedAt']).toEqual(counted ? plus(NOON, after) : undefined);
    });

    it('opened before the order: after_open, with the order', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      await h.recorder.open(s.userId, id, plus(NOON, 10 * MINUTE));
      const orderId = new Types.ObjectId();

      await expect(
        h.recorder.purchase(order(s, plus(NOON, HOUR), [s.offerId], orderId)),
      ).resolves.toBe(1);

      expect(await outcomeOf(id)).toEqual({
        openedAt: plus(NOON, 10 * MINUTE),
        purchasedAt: plus(NOON, HOUR),
        purchaseKind: 'after_open',
        orderId,
      });
    });

    it.each([
      ['never opened', null],
      ['opened only after the order', 2 * HOUR],
    ])('%s: without_open', async (_label, openedAfter) => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      if (openedAfter !== null) {
        await h.recorder.open(s.userId, id, plus(NOON, openedAfter));
      }

      await h.recorder.purchase(order(s, plus(NOON, HOUR)));

      expect((await outcomeOf(id))['purchaseKind']).toBe('without_open');
    });

    it('opened at the very instant of the order: after_open', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      await h.recorder.open(s.userId, id, plus(NOON, HOUR));

      await h.recorder.purchase(order(s, plus(NOON, HOUR)));

      expect((await outcomeOf(id))['purchaseKind']).toBe('after_open');
    });

    it('the same event replayed counts once', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const event = order(s, plus(NOON, HOUR));

      await expect(h.recorder.purchase(event)).resolves.toBe(1);
      await expect(h.recorder.purchase(event)).resolves.toBe(0);

      expect((await outcomeOf(id))['orderId']).toEqual(oid(event.orderId));
    });

    it('a second order of the same offer neither credits the push again nor an older push', async () => {
      const s = await h.sendable(NOON);
      const older = await sent(s);
      // A later push of the same offer, as a second comeback after a released key would leave.
      const row = await h.row(older);
      const latest = new Types.ObjectId();
      await h.col('notification_sends').insertOne({
        ...row,
        _id: latest,
        sendKey: `later:${latest.toHexString()}`,
        holdsKey: false,
        sentAt: plus(NOON, 30 * MINUTE),
      });
      const first = order(s, plus(NOON, HOUR));

      await h.recorder.purchase(first);
      await h.recorder.purchase(order(s, plus(NOON, 2 * HOUR)));

      expect((await outcomeOf(latest.toHexString()))['orderId']).toEqual(oid(first.orderId));
      expect(await outcomeOf(older)).toEqual({});
    });

    it('an order with two offers is attributed to each push', async () => {
      const s = await h.sendable(NOON);
      const other = await anotherOffer(s);
      const [a, b] = [await sent(s), await sent(other)];

      await expect(
        h.recorder.purchase(order(s, plus(NOON, HOUR), [s.offerId, other.offerId])),
      ).resolves.toBe(2);

      expect((await outcomeOf(a))['purchasedAt']).toEqual(plus(NOON, HOUR));
      expect((await outcomeOf(b))['purchasedAt']).toEqual(plus(NOON, HOUR));
    });

    it('an order of an offer the person was not told about, or by someone else: nothing', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const elsewhere = await h.sendable(NOON);

      await expect(
        h.recorder.purchase(order(s, plus(NOON, HOUR), [elsewhere.offerId])),
      ).resolves.toBe(0);
      await expect(
        h.recorder.purchase(order(elsewhere, plus(NOON, HOUR), [s.offerId])),
      ).resolves.toBe(0);

      expect(await outcomeOf(id)).toEqual({});
    });
  });

  describe('opt-outs (24 hours)', () => {
    it.each([
      ['a consent revoke at 23 h: counted', 'consent_revoked', 23 * HOUR, true],
      ['a consent revoke at 25 h: not counted', 'consent_revoked', 25 * HOUR, false],
      ['the push switch off at 24 h: counted', 'push_disabled', 24 * HOUR, true],
      ['the push switch off at 24 h 01: not counted', 'push_disabled', 24 * HOUR + MINUTE, false],
    ] as const)('%s', async (_label, kind, after, counted) => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await h.recorder.optOut(s.userId, kind, plus(NOON, after));

      expect(await outcomeOf(id)).toEqual(
        counted ? { optOutAt: plus(NOON, after), optOutKind: kind } : {},
      );
    });

    it('a second opt-out keeps the first, and a replay changes nothing', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await expect(h.recorder.optOut(s.userId, 'consent_revoked', plus(NOON, HOUR))).resolves.toBe(
        1,
      );
      await expect(h.recorder.optOut(s.userId, 'consent_revoked', plus(NOON, HOUR))).resolves.toBe(
        0,
      );
      await expect(
        h.recorder.optOut(s.userId, 'push_disabled', plus(NOON, 2 * HOUR)),
      ).resolves.toBe(0);

      expect(await outcomeOf(id)).toEqual({
        optOutAt: plus(NOON, HOUR),
        optOutKind: 'consent_revoked',
      });
    });

    it("only the person's own sent pushes: not someone else's, not one skipped", async () => {
      const s = await h.sendable(NOON);
      const other = await h.sendable(NOON);
      const otherId = await sent(other);
      const skippedId = await h.planned(s, NOON);
      await h
        .col('notification_preferences')
        .updateOne({ userId: oid(s.userId) }, { $set: { globalPushEnabled: false } });
      await h.engine.process(skippedId, NOON);

      await h.recorder.optOut(s.userId, 'push_disabled', plus(NOON, HOUR));

      expect(await outcomeOf(otherId)).toEqual({});
      expect(await outcomeOf(skippedId)).toEqual({});
    });

    it('an OS revoke is recorded on its own field, never as an opt-out, once', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await expect(h.recorder.osPermissionRevoked(s.userId, plus(NOON, HOUR))).resolves.toBe(1);
      await expect(h.recorder.osPermissionRevoked(s.userId, plus(NOON, 2 * HOUR))).resolves.toBe(0);

      expect(await outcomeOf(id)).toEqual({ osPermissionRevokedAt: plus(NOON, HOUR) });
    });

    it("a favourite removal is recorded on that offer's push only, and is never an opt-out", async () => {
      const s = await h.sendable(NOON);
      const other = await anotherOffer(s);
      const [mine, untouched] = [await sent(s), await sent(other)];

      await expect(h.recorder.favoriteRemoved(s.userId, s.offerId, plus(NOON, HOUR))).resolves.toBe(
        1,
      );
      await expect(
        h.recorder.favoriteRemoved(s.userId, s.offerId, plus(NOON, 2 * HOUR)),
      ).resolves.toBe(0);

      expect(await outcomeOf(mine)).toEqual({ favoriteRemovedAt: plus(NOON, HOUR) });
      expect(await outcomeOf(untouched)).toEqual({});
    });
  });

  describe('the listener', () => {
    it('hands each event to the recorder', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const at = plus(NOON, HOUR);

      await listener.onOrderPurchased(order(s, at));
      await listener.onConsentRevoked({ userId: s.userId, at });
      await listener.onOsDenied({ userId: s.userId, at });
      await listener.onFavoriteRemoved(
        new FavoriteRemovedEvent(
          new Types.ObjectId().toHexString(),
          s.userId,
          'offer',
          s.offerId,
          at,
        ),
      );

      expect(await outcomeOf(id)).toMatchObject({
        purchasedAt: at,
        optOutAt: at,
        optOutKind: 'consent_revoked',
        osPermissionRevokedAt: at,
        favoriteRemovedAt: at,
      });
    });

    it('the push switch going off is a push_disabled opt-out', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await listener.onPushDisabled({ userId: s.userId, at: plus(NOON, HOUR) });

      expect((await outcomeOf(id))['optOutKind']).toBe('push_disabled');
    });

    it("a shop or category favourite removed: nothing, even with the offer's id", async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await listener.onFavoriteRemoved(
        new FavoriteRemovedEvent('f', s.userId, 'establishment', s.offerId, plus(NOON, HOUR)),
      );

      expect(await outcomeOf(id)).toEqual({});
    });

    it('a recorder failure is reported to Sentry, never thrown into the emitter', async () => {
      jest.spyOn(h.recorder, 'optOut').mockRejectedValueOnce(new Error('mongo down'));

      await expect(
        listener.onConsentRevoked({ userId: new Types.ObjectId().toHexString(), at: NOON }),
      ).resolves.toBeUndefined();

      expect(h.sentry.captureException).toHaveBeenCalledWith(expect.any(Error), {
        notificationOutcome: { event: 'notification.consent.revoked' },
      });
    });
  });
});
