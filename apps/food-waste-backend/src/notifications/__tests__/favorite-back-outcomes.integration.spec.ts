/**
 * What a sent favourite-back push led to (plan 1C, Task 3), on a real replica
 * set: the open, the attributed order within 3 hours (after an open or
 * without one), its successful purchase and the take-back (owner ruling R2,
 * fix wave 2 part P), the opt-outs within 24 hours, the OS revoke and the
 * favourite removal, each written once onto the send row, and the listener
 * that hands each event to the recorder. Real: the engine harness (the engine
 * sends each row, FCM stubbed), OutcomeRecorder, OutcomeListener,
 * PaidCompletionCheck. The order services that emit the order events are in
 * test/flows/push-purchase-outcome-flow.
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
import {
  OrderCompletedEvent,
  OrderCreatedEvent,
  OrderRefundedEvent,
} from '../../common/events/order.events';
import { FavoriteRemovedEvent } from '../../common/events/favorite.events';
import type { SentryService } from '../../common/services/sentry.service';
import { Order, type OrderDocument } from '../../orders/schemas/order.schema';
import { OutcomeListener } from '../outcomes/outcome.listener';
import { PaidCompletionCheck } from '../outcomes/paid-completion.check';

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
    listener = new OutcomeListener(
      h.recorder,
      h.sentry as unknown as SentryService,
      new PaidCompletionCheck(h.connection.model<OrderDocument>(Order.name)),
    );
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
  ) => new OrderCreatedEvent(orderId.toHexString(), s.userId, offerIds, createdAt);
  /** `order.completed` as the order services build it; the listener reads only the id and the time. */
  const completed = (orderId: string, at: Date) =>
    new OrderCompletedEvent(orderId, '', '', '', 0, at);
  const outcomeOf = async (id: string): Promise<Json> => {
    const row = await h.row(id);
    const fields = [
      'openedAt',
      'attributedAt',
      'attributionKind',
      'orderId',
      'purchasedAt',
      'purchaseKind',
      'purchaseReversedAt',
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

  describe('the attributed order (3 hours, P1)', () => {
    it.each([
      ['2 h 59 after the push: attributed', 2 * HOUR + 59 * MINUTE, true],
      ['exactly 3 h after: attributed', 3 * HOUR, true],
      ['3 h 01 after: not attributed', 3 * HOUR + MINUTE, false],
      ['before the push: not attributed', -MINUTE, false],
    ])('%s', async (_label, after, counted) => {
      const s = await h.sendable(NOON);
      const id = await sent(s);

      await expect(h.recorder.attribute(order(s, plus(NOON, after)))).resolves.toBe(counted);

      expect((await outcomeOf(id))['attributedAt']).toEqual(
        counted ? plus(NOON, after) : undefined,
      );
    });

    it('a "price reduced" push is attributed the same way, as the latest push of the offer', async () => {
      // A shop fan told the bag went down to 5.25 (dynamic pricing started at 7.00).
      const s = await h.sendable(NOON, {
        offer: {
          pricing: {
            originalPrice: 14,
            discountedPrice: 5.25,
            discountPercentage: 62,
            currency: 'TND',
          },
          dynamicPricing: {
            startPrice: 7,
            deepestDiscount: 70,
            levels: [7, 6.3, 5.25, 4.9, 4.2],
            level: 2,
          },
        },
        favourite: null,
      });
      await h.col('favorites').insertOne({
        userId: oid(s.userId),
        type: 'establishment',
        itemId: oid(s.shopId),
        isActive: true,
        preferences: { pushNotifications: true },
      });
      const planned = await h.engine.plan(
        { type: 'price_reduced', userId: s.userId, offerId: s.offerId, dueAt: NOON },
        NOON,
      );
      if (!planned.planned) {
        throw new Error(`not planned: ${planned.reason}`);
      }
      await expect(h.engine.process(planned.sendId, NOON)).resolves.toEqual({ status: 'sent' });
      const orderId = new Types.ObjectId();

      await expect(
        h.recorder.attribute(order(s, plus(NOON, HOUR), [s.offerId], orderId)),
      ).resolves.toBe(true);

      expect(await outcomeOf(planned.sendId)).toEqual({
        attributedAt: plus(NOON, HOUR),
        attributionKind: 'without_open',
        orderId,
      });
    });

    it('opened before the order: after_open, with the order, and no successful purchase yet', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      await h.recorder.open(s.userId, id, plus(NOON, 10 * MINUTE));
      const orderId = new Types.ObjectId();

      await expect(
        h.recorder.attribute(order(s, plus(NOON, HOUR), [s.offerId], orderId)),
      ).resolves.toBe(true);

      expect(await outcomeOf(id)).toEqual({
        openedAt: plus(NOON, 10 * MINUTE),
        attributedAt: plus(NOON, HOUR),
        attributionKind: 'after_open',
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

      await h.recorder.attribute(order(s, plus(NOON, HOUR)));

      expect((await outcomeOf(id))['attributionKind']).toBe('without_open');
    });

    it('opened at the very instant of the order: after_open', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      await h.recorder.open(s.userId, id, plus(NOON, HOUR));

      await h.recorder.attribute(order(s, plus(NOON, HOUR)));

      expect((await outcomeOf(id))['attributionKind']).toBe('after_open');
    });

    /** A later push of the same offer, as a second comeback after a released key would leave. */
    const laterPush = async (olderId: string, at: Date): Promise<string> => {
      const row = await h.row(olderId);
      const latest = new Types.ObjectId();
      await h.col('notification_sends').insertOne({
        ...row,
        _id: latest,
        sendKey: `later:${latest.toHexString()}`,
        holdsKey: false,
        sentAt: at,
      });
      return latest.toHexString();
    };

    it('the same event replayed, then twice at once: one push, the older one left alone', async () => {
      const s = await h.sendable(NOON);
      const older = await sent(s);
      const latest = await laterPush(older, plus(NOON, 30 * MINUTE));
      const event = order(s, plus(NOON, HOUR));

      await expect(h.recorder.attribute(event)).resolves.toBe(true);
      await expect(
        Promise.all([h.recorder.attribute(event), h.recorder.attribute(event)]),
      ).resolves.toEqual([false, false]);

      expect((await outcomeOf(latest))['orderId']).toEqual(oid(event.orderId));
      expect(await outcomeOf(older)).toEqual({});
      expect((await h.stats.read('2026-10-29', '2026-10-29')).total.counts).toMatchObject({
        attributedWithoutOpen: 1,
      });
    });

    it('two first announcements of one order at once: the unique order index lets one through', async () => {
      const s = await h.sendable(NOON);
      const older = await sent(s);
      const latest = await laterPush(older, plus(NOON, 30 * MINUTE));
      const event = order(s, plus(NOON, HOUR));

      const results = await Promise.all([h.recorder.attribute(event), h.recorder.attribute(event)]);

      expect(results.filter(Boolean)).toHaveLength(1);
      const credited = [await outcomeOf(older), await outcomeOf(latest)].filter(
        row => row['orderId'] !== undefined,
      );
      expect(credited).toHaveLength(1);
      expect((await h.stats.read('2026-10-29', '2026-10-29')).total.counts).toMatchObject({
        attributedWithoutOpen: 1,
      });
    });

    it('a second order of the same offer goes to the latest push not attributed yet', async () => {
      const s = await h.sendable(NOON);
      const older = await sent(s);
      const latest = await laterPush(older, plus(NOON, 30 * MINUTE));
      const first = order(s, plus(NOON, HOUR));
      const second = order(s, plus(NOON, 2 * HOUR));

      await h.recorder.attribute(first);
      await h.recorder.attribute(second);
      await expect(h.recorder.attribute(order(s, plus(NOON, 2 * HOUR)))).resolves.toBe(false);

      expect((await outcomeOf(latest))['orderId']).toEqual(oid(first.orderId));
      expect((await outcomeOf(older))['orderId']).toEqual(oid(second.orderId));
    });

    it('an order with two offers is one attributed order: the latest of their pushes', async () => {
      const s = await h.sendable(NOON);
      const other = await anotherOffer(s);
      const a = await sent(s);
      const b = await sent(other, plus(NOON, 20 * MINUTE));

      await expect(
        h.recorder.attribute(order(s, plus(NOON, HOUR), [s.offerId, other.offerId])),
      ).resolves.toBe(true);

      expect((await outcomeOf(b))['attributedAt']).toEqual(plus(NOON, HOUR));
      expect(await outcomeOf(a)).toEqual({});
    });

    it('an order of an offer the person was not told about, or by someone else: nothing', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const elsewhere = await h.sendable(NOON);

      await expect(
        h.recorder.attribute(order(s, plus(NOON, HOUR), [elsewhere.offerId])),
      ).resolves.toBe(false);
      await expect(
        h.recorder.attribute(order(elsewhere, plus(NOON, HOUR), [s.offerId])),
      ).resolves.toBe(false);
      await expect(h.recorder.attribute(order(s, plus(NOON, HOUR), []))).resolves.toBe(false);
      await expect(h.recorder.attribute(order(s, plus(NOON, HOUR), ['not-an-id']))).resolves.toBe(
        false,
      );

      expect(await outcomeOf(id)).toEqual({});
    });
  });

  describe('the successful purchase and its take-back (P2, P3)', () => {
    it('credits the attributed push once, of its kind; nothing for an order with no push', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      await h.recorder.open(s.userId, id, plus(NOON, MINUTE));
      const event = order(s, plus(NOON, HOUR));
      await h.recorder.attribute(event);

      await expect(h.recorder.awaitsPurchase(event.orderId)).resolves.toBe(true);
      await expect(h.recorder.purchaseCompleted(event.orderId, plus(NOON, 2 * HOUR))).resolves.toBe(
        true,
      );
      await expect(h.recorder.awaitsPurchase(event.orderId)).resolves.toBe(false);
      await expect(h.recorder.purchaseCompleted(event.orderId, plus(NOON, 3 * HOUR))).resolves.toBe(
        false,
      );
      const stranger = new Types.ObjectId().toHexString();
      await expect(h.recorder.awaitsPurchase(stranger)).resolves.toBe(false);
      await expect(h.recorder.purchaseCompleted(stranger, NOON)).resolves.toBe(false);
      await expect(h.recorder.purchaseCompleted('not-an-id', NOON)).resolves.toBe(false);

      expect(await outcomeOf(id)).toMatchObject({
        purchasedAt: plus(NOON, 2 * HOUR),
        purchaseKind: 'after_open',
      });
      expect((await h.stats.read('2026-10-29', '2026-10-29')).total.counts).toMatchObject({
        attributedAfterOpen: 1,
        purchasedAfterOpen: 1,
        purchasedWithoutOpen: 0,
      });
    });

    it('a reversal only of a successful purchase, once, on its own field and counter', async () => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const event = order(s, plus(NOON, HOUR));
      await h.recorder.attribute(event);

      await expect(h.recorder.purchaseReversed(event.orderId, plus(NOON, 2 * HOUR))).resolves.toBe(
        false,
      );
      await h.recorder.purchaseCompleted(event.orderId, plus(NOON, 2 * HOUR));
      await expect(h.recorder.purchaseReversed(event.orderId, plus(NOON, 3 * HOUR))).resolves.toBe(
        true,
      );
      await expect(h.recorder.purchaseReversed(event.orderId, plus(NOON, 4 * HOUR))).resolves.toBe(
        false,
      );

      expect(await outcomeOf(id)).toMatchObject({
        purchasedAt: plus(NOON, 2 * HOUR),
        purchaseReversedAt: plus(NOON, 3 * HOUR),
      });
      expect((await h.stats.read('2026-10-29', '2026-10-29')).total).toMatchObject({
        counts: { purchasedWithoutOpen: 1, purchaseReversed: 1 },
        rates: { purchase: 0, attributed: 1 },
      });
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

      const placed = order(s, at);
      await listener.onOrderCreated(placed);
      await h.col('orders').insertOne({
        _id: oid(placed.orderId),
        status: 'picked_up',
        paymentStatus: 'paid',
        deliveryMode: 'pickup',
      });
      await listener.onOrderCompleted(completed(placed.orderId, plus(at, MINUTE)));
      await listener.onOrderRefunded(
        new OrderRefundedEvent(placed.orderId, 'spoiled', plus(at, 2 * MINUTE)),
      );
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
        attributedAt: at,
        purchasedAt: plus(at, MINUTE),
        purchaseReversedAt: plus(at, 2 * MINUTE),
        optOutAt: at,
        optOutKind: 'consent_revoked',
        osPermissionRevokedAt: at,
        favoriteRemovedAt: at,
      });
    });

    it.each([
      ['not paid yet', { status: 'picked_up', paymentStatus: 'pending', deliveryMode: 'pickup' }],
      [
        'refunded already',
        { status: 'refunded', paymentStatus: 'refunded', deliveryMode: 'pickup' },
      ],
      ['gone', null],
    ])('a completion of an order %s is no successful purchase', async (_label, stored) => {
      const s = await h.sendable(NOON);
      const id = await sent(s);
      const placed = order(s, plus(NOON, HOUR));
      await listener.onOrderCreated(placed);
      if (stored !== null) {
        await h.col('orders').insertOne({ _id: oid(placed.orderId), ...stored });
      }

      await listener.onOrderCompleted(completed(placed.orderId, plus(NOON, 2 * HOUR)));

      expect((await outcomeOf(id))['purchasedAt']).toBeUndefined();
    });

    it('a completion of an order no push led to never reads the order', async () => {
      const read = jest.spyOn(PaidCompletionCheck.prototype, 'isCompletedAndPaid');

      await listener.onOrderCompleted(completed(new Types.ObjectId().toHexString(), NOON));

      expect(read).not.toHaveBeenCalled();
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
