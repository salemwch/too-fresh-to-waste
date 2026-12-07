/**
 * The "price reduced" notice on a real replica set: the planner the
 * dynamic-pricing sweep calls (`PriceReducedNoticeService.planForOffer`) and
 * the engine's dispatch of what it planned, through the real
 * `PushNotificationService` to a stubbed FCM. Both sides read the same rules,
 * so each refusal is driven through both from one table: the planner leaves
 * the person out, and a send planned for them anyway ends skipped with the
 * reason dispatch gives.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/price-reduced/__tests__/price-reduced
 */
import { OfferStatus, OrderStatus, UserRole, UserStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  I,
  oid,
  type SendableOptions,
} from '../../../../../../test/helpers/notification-engine-harness';
import { FavoriteType } from '../../../../../favorites/schemas/favorite.schema';
import { tunisDayOf } from '../../../ledger/send-ledger';
import { DEFAULT_ENGINE_SETTINGS } from '../../../settings/engine-settings';
import { PRICE_REDUCED_PAGE } from '../price-reduced-notice.service';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

/** 12:00 in Tunis: outside quiet hours. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const DAY = 24 * 3_600_000;

/** A bag on dynamic pricing: started at 7.000, now 5.250. */
const REDUCED = {
  pricing: { originalPrice: 14, discountedPrice: 5.25, discountPercentage: 62, currency: 'TND' },
  dynamicPricing: {
    startPrice: 7,
    deepestDiscount: 70,
    levels: [7, 6.3, 5.25, 4.9, 4.2],
    level: 2,
  },
};

type Json = Record<string, unknown>;

/** The pickup ends one minute inside the engine's send cutoff. */
const ENDING_SOON = new Date(
  NOON.getTime() + (DEFAULT_ENGINE_SETTINGS.minMinutesBeforePickupEnds - 1) * 60_000,
);

/** Every place of today's promotional cap taken by other sends. */
const CAP_FULL: Json = {
  promotionalDay: tunisDayOf(NOON),
  promotionalSends: Array.from(
    { length: DEFAULT_ENGINE_SETTINGS.maxPromotionalPerDay },
    () => new Types.ObjectId(),
  ),
};

describe('price reduced notice (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`price_reduced_${process.pid}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(fcmAnswers({}));
  });

  /** The favourite a shop fan holds: the shop, not the offer. */
  const shopFavourite = (shopId: string, over: Json = {}): Json => ({
    type: FavoriteType.ESTABLISHMENT,
    itemId: oid(shopId),
    ...over,
  });

  /** A shop with a reduced bag, and a consumer who saved the shop (consent granted, one device). */
  const fan = async (options: { favourite?: Json | null } & SendableOptions = {}) => {
    const { favourite, ...rest } = options;
    const s = await h.sendable(NOON, {
      ...rest,
      offer: { ...REDUCED, ...rest.offer },
      favourite: null,
    });
    if (favourite !== null) {
      await h.col('favorites').insertOne({
        userId: oid(s.userId),
        isActive: true,
        preferences: { pushNotifications: true },
        ...shopFavourite(s.shopId),
        ...favourite,
      });
    }
    return s;
  };

  const plan = async (s: { offerId: string; shopId: string }, now: Date = NOON) => {
    const result = await h.priceReduced.planForOffer(
      { offerId: oid(s.offerId), establishmentId: oid(s.shopId) },
      now,
    );
    return result;
  };

  /** Plans the send directly, as if the planner had let the person through. */
  const forced = async (s: { userId: string; offerId: string }) => {
    const result = await h.engine.plan(
      { type: 'price_reduced', userId: s.userId, offerId: s.offerId, dueAt: NOON },
      NOON,
    );
    if (!result.planned) {
      throw new Error(`not planned: ${result.reason}`);
    }
    return result.sendId;
  };

  it('reaches a shop fan with consent: planned once, sent, opening the offer', async () => {
    const s = await fan();

    await expect(plan(s)).resolves.toEqual({ planned: 1 });

    const rows = await h.col('notification_sends').find({}).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      type: 'price_reduced',
      userId: oid(s.userId),
      offerId: oid(s.offerId),
      status: 'planned',
      dueAt: NOON,
    });
    const id = String(rows[0]?._id);
    await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'sent' });
    expect(await h.row(id)).toMatchObject({
      status: 'sent',
      copySource: 'default',
      locale: 'en',
      capDay: '2026-10-29',
    });
    const [message] = mockFcmSend.mock.calls[0] ?? [];
    expect(message?.notification).toEqual({
      title: `Price reduced at ${I('Le Délice')}`,
      body: `${I('Le Délice')}: now 5.25 TND for ${I('Surprise bag')}. Pickup today until 15:00.`,
    });
    expect(message?.data).toEqual({ trigger: 'price_reduced', offerId: s.offerId, sendId: id });
    expect(message?.android?.notification).toMatchObject({ tag: id, channelId: 'tftw_offers' });
    // A promotional push: it takes its place in the day's cap.
    expect(await h.promotional(s.userId)).toEqual({ day: '2026-10-29', count: 1 });
  });

  it('speaks the fan language: Arabic, every value isolated', async () => {
    const s = await fan({ user: { preferences: { language: 'ar' } } });
    await plan(s);
    const [row] = await h.col('notification_sends').find({}).toArray();

    await expect(h.engine.process(String(row?._id), NOON)).resolves.toEqual({ status: 'sent' });

    const [message] = mockFcmSend.mock.calls[0] ?? [];
    expect(message?.notification?.title).toBe(`تم تخفيض السعر في ${I('Le Délice')}`);
    expect(message?.notification?.body).toContain(`السعر الآن ${I('5.25 TND')}`);
  });

  /**
   * Each refusal, as a fan set up so, and the reason dispatch ends a send on.
   * The planner must leave every one of them out.
   */
  const REFUSALS: [string, Parameters<typeof fan>[0], string][] = [
    [
      'no consent',
      {
        preference: {
          consents: { favoriteBack: { status: 'revoked', source: 'settings', updatedAt: NOON } },
        },
      },
      'no_consent',
    ],
    [
      'the shop favourite muted',
      { favourite: { preferences: { pushNotifications: false } } },
      'offer_muted',
    ],
    ['the shop favourite removed', { favourite: { isActive: false } }, 'not_favourite'],
    ['a merchant account', { user: { role: UserRole.MERCHANT } }, 'user_ineligible'],
    ['a suspended account', { user: { status: UserStatus.SUSPENDED } }, 'user_ineligible'],
    ['the offer paused', { offer: { status: OfferStatus.PAUSED } }, 'not_orderable'],
    ['the offer expired', { offer: { status: OfferStatus.EXPIRED } }, 'not_orderable'],
    ['every bag sold', { offer: { soldQuantity: 5 } }, 'not_orderable'],
    [
      'its window already ended',
      { offer: { availableUntil: new Date(NOON.getTime() - 60_000) } },
      'not_orderable',
    ],
    [
      'the pickup ends within the send cutoff',
      { offer: { availableUntil: ENDING_SOON } },
      'pickup_ending',
    ],
    ["today's promotional cap already full", { preference: CAP_FULL }, 'cap_reached'],
    [
      'the price back at the start',
      { offer: { pricing: { ...REDUCED.pricing, discountedPrice: 7 } } },
      'price_not_reduced',
    ],
    [
      'the price above the start',
      { offer: { pricing: { ...REDUCED.pricing, discountedPrice: 7.001 } } },
      'price_not_reduced',
    ],
    [
      'an offer without dynamic pricing',
      { offer: { dynamicPricing: undefined } },
      'price_not_reduced',
    ],
    [
      'a start that is not a number',
      { offer: { dynamicPricing: { startPrice: '7' } } },
      'price_not_reduced',
    ],
    [
      // Below the start, but the shop set it by hand: the card shows no label either.
      'a price the shop set by hand',
      { offer: { dynamicPricing: { ...REDUCED.dynamicPricing, stoppedAt: NOON } } },
      'price_not_reduced',
    ],
  ];

  describe.each(REFUSALS)('%s', (_label, options, reason) => {
    it('the planner plans no one', async () => {
      const s = await fan(options);

      await expect(plan(s)).resolves.toEqual({ planned: 0 });
      expect(await h.col('notification_sends').countDocuments()).toBe(0);
    });

    it(`a send planned anyway ends skipped: ${reason}`, async () => {
      const id = await forced(await fan(options));

      await expect(h.engine.process(id, NOON)).resolves.toEqual({ status: 'skipped', reason });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });
  });

  describe('an open order on this offer', () => {
    const withOrder = async () => {
      const s = await fan();
      await h.col('orders').insertOne({
        customerId: oid(s.userId),
        status: OrderStatus.PENDING,
        items: [{ offerId: oid(s.offerId), quantity: 1 }],
        createdAt: NOON,
      });
      return s;
    };

    it('the planner leaves the person out', async () => {
      await expect(plan(await withOrder())).resolves.toEqual({ planned: 0 });
    });

    it('dispatch skips: open_order', async () => {
      const id = await forced(await withOrder());
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'open_order',
      });
    });
  });

  describe('a person who saved only the offer, not the shop', () => {
    const offerSaver = async () => {
      const s = await fan({ favourite: null });
      await h.col('favorites').insertOne({
        userId: oid(s.userId),
        type: FavoriteType.OFFER,
        itemId: oid(s.offerId),
        isActive: true,
      });
      return s;
    };

    it('is not planned', async () => {
      await expect(plan(await offerSaver())).resolves.toEqual({ planned: 0 });
    });

    it('is skipped at dispatch: not_favourite', async () => {
      const id = await forced(await offerSaver());
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'not_favourite',
      });
    });
  });

  describe('the shop owner who saved their own shop', () => {
    const owner = async () => {
      const ownerId = new Types.ObjectId();
      const s = await fan({ userId: ownerId.toHexString(), shop: { ownerId } });
      return s;
    };

    it('is not planned', async () => {
      await expect(plan(await owner())).resolves.toEqual({ planned: 0 });
    });

    it('is skipped at dispatch: owner', async () => {
      const id = await forced(await owner());
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'owner',
      });
    });
  });

  describe('the admin switched price_reduced off', () => {
    beforeEach(async () => {
      await h.settingsVersion(1, {
        ...DEFAULT_ENGINE_SETTINGS,
        types: { favorite_back: { enabled: true }, price_reduced: { enabled: false } },
      });
    });

    it('the planner plans no one', async () => {
      await expect(plan(await fan())).resolves.toEqual({ planned: 0 });
    });

    it('a planned send ends skipped: type_disabled', async () => {
      const id = await forced(await fan());
      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'type_disabled',
      });
    });
  });

  it('favourite-back switched off does not stop price_reduced', async () => {
    await h.settingsVersion(1, {
      ...DEFAULT_ENGINE_SETTINGS,
      types: { favorite_back: { enabled: false }, price_reduced: { enabled: true } },
    });
    const s = await fan();

    await expect(plan(s)).resolves.toEqual({ planned: 1 });
  });

  it('the deploy kill switch (FEATURE_FAVORITE_BACK off) stops it before any read', async () => {
    const s = await fan();
    const id = await forced(s);
    delete h.env['FEATURE_FAVORITE_BACK'];

    await expect(plan(s)).resolves.toEqual({ planned: 0 });
    await expect(h.engine.process(id, NOON)).resolves.toEqual({
      status: 'skipped',
      reason: 'type_disabled',
    });
  });

  it('a stale shop id from the caller tells no one', async () => {
    const s = await fan();

    await expect(
      h.priceReduced.planForOffer(
        { offerId: oid(s.offerId), establishmentId: new Types.ObjectId() },
        NOON,
      ),
    ).resolves.toEqual({ planned: 0 });
  });

  it('planning twice the same Tunis day plans each person once; the next day plans again', async () => {
    const s = await fan();
    await h.saver(s.offerId, NOON, { favourite: shopFavourite(s.shopId) });

    await expect(plan(s)).resolves.toEqual({ planned: 2 });
    // A second drop the same day (an hour later): the send key refuses both, and they are not counted.
    await expect(plan(s, new Date(NOON.getTime() + 3_600_000))).resolves.toEqual({ planned: 0 });
    expect(await h.col('notification_sends').countDocuments({ type: 'price_reduced' })).toBe(2);
    // The window moves to the next day: the send key is a new day's.
    await h
      .col('offers')
      .updateOne(
        { _id: oid(s.offerId) },
        { $set: { availableUntil: new Date(NOON.getTime() + DAY + 3_600_000) } },
      );
    await expect(plan(s, new Date(NOON.getTime() + DAY))).resolves.toEqual({ planned: 2 });
  });

  it('a favourite-back send the same day does not stand in for the price notice', async () => {
    const s = await fan();
    await h.engine.plan(
      { type: 'favorite_back', userId: s.userId, offerId: s.offerId, dueAt: NOON },
      NOON,
    );

    await expect(plan(s)).resolves.toEqual({ planned: 1 });
  });

  it('pages through more fans than one page holds, and tells each once', async () => {
    const s = await fan();
    const extra = PRICE_REDUCED_PAGE;
    const ids = Array.from({ length: extra }, () => new Types.ObjectId());
    await h.col('users').insertMany(
      ids.map(_id => ({
        _id,
        email: `${_id.toHexString()}@test.tn`,
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        preferences: { language: 'en' },
      })),
    );
    await h
      .col('favorites')
      .insertMany(ids.map(userId => ({ userId, isActive: true, ...shopFavourite(s.shopId) })));
    const prefs: Json | null = await h
      .col('notification_preferences')
      .findOne({ userId: oid(s.userId) }, { projection: { _id: 0, userId: 0 } });
    await h.col('notification_preferences').insertMany(ids.map(userId => ({ ...prefs, userId })));

    await expect(plan(s)).resolves.toEqual({ planned: extra + 1 });
    const people = await h.col('notification_sends').distinct('userId', { type: 'price_reduced' });
    expect(people).toHaveLength(extra + 1);
  });
});
