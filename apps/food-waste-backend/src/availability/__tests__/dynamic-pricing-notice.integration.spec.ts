/**
 * The "Price reduced" notice the dynamic-pricing sweep plans
 * (`.claude/work/dynamic-pricing.md`, owner 2026-12-06: at most once per offer
 * per day), on a real replica set: the real sweep and guarded write
 * (`DynamicPricingService`, `OffersService.writeDynamicPricingStep`) beside
 * the real planner and engine of the send specs (`engineHarness`). Only FCM,
 * the queue and the cache purge are stand-ins.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/availability/__tests__/dynamic-pricing-notice
 */
import { FeatureFlag } from '../../app-config/feature-flags';
import { FavoriteType } from '../../favorites/schemas/favorite.schema';
import { OffersService } from '../../offers/offers.service';
import { Offer, type OfferDocument } from '../../offers/schemas/offer.schema';
import { DynamicPricingService } from '../dynamic-pricing.service';
import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  oid,
  type Sendable,
} from '../../../test/helpers/notification-engine-harness';

import type { TokenMessage } from 'firebase-admin/messaging';
import type { Model } from 'mongoose';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

/** 12:00 in Tunis: outside quiet hours. The harness offer runs 11:00-15:00, fifths every 48 minutes. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const MINUTE = 60_000;
/** A bag on dynamic pricing at its day start: 7.000 of 12.000, nothing booked. */
const DYNAMIC = {
  soldQuantity: 0,
  pricing: { originalPrice: 12, discountedPrice: 7, discountPercentage: 42, currency: 'TND' },
  dynamicPricing: {
    startPrice: 7,
    deepestDiscount: 65,
    levels: [7, 6.3, 5.6, 4.9, 4.2],
    level: 0,
    checkpoint: 0,
  },
};

describe('Dynamic pricing: the "Price reduced" notice (real MongoDB)', () => {
  let h: EngineHarness;
  let offerModel: Model<OfferDocument>;
  let sweep: DynamicPricingService;
  const noop = () => ({ log: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() });

  beforeAll(async () => {
    h = await engineHarness(`dynamic_pricing_notice_${process.pid}`);
    offerModel = h.connection.model(Offer.name) as unknown as Model<OfferDocument>;
    const offersService = Object.create(OffersService.prototype) as OffersService;
    Object.assign(offersService, {
      offerModel,
      cacheService: { invalidateNamespace: jest.fn().mockResolvedValue(undefined) },
      logger: noop(),
    });
    sweep = Object.create(DynamicPricingService.prototype) as DynamicPricingService;
    Object.assign(sweep, {
      offerModel,
      offersService,
      configService: { get: (key: string, fallback?: unknown) => h.env[key] ?? fallback },
      priceReducedNotice: h.priceReduced,
      logger: noop(),
    });
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    h.env[FeatureFlag.DAILY_AVAILABILITY] = 'true';
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(fcmAnswers({}));
  });

  /** A shop with a dynamic bag, and a consumer who saved the shop (consent granted, one device). */
  const fan = async (offer: Record<string, unknown> = {}): Promise<Sendable> => {
    const s = await h.sendable(NOON, { offer: { ...DYNAMIC, ...offer }, favourite: null });
    await h.col('favorites').insertOne({
      userId: oid(s.userId),
      type: FavoriteType.ESTABLISHMENT,
      itemId: oid(s.shopId),
      isActive: true,
      preferences: { pushNotifications: true },
    });
    return s;
  };

  const notices = async (s: Sendable) => {
    const rows = await h
      .col('notification_sends')
      .find({ type: 'price_reduced', offerId: oid(s.offerId) })
      .toArray();
    return rows;
  };
  const offerNow = async (s: Sendable) => {
    const offer = await offerModel.collection.findOne({ _id: oid(s.offerId) });
    return offer as unknown as {
      pricing: { discountedPrice: number };
      dynamicPricing: { level: number; noticeDate?: string };
    };
  };
  const at = (minutes: number): Date => new Date(NOON.getTime() + minutes * MINUTE);

  it('the first drop of the day plans the notice for the shop fan, and the send reads the new price', async () => {
    const s = await fan();

    await expect(sweep.run(NOON)).resolves.toEqual({ judged: 1, lowered: 1, noticed: 1 });

    expect((await offerNow(s)).pricing.discountedPrice).toBe(6.3);
    expect((await offerNow(s)).dynamicPricing.noticeDate).toBe('2026-10-29');
    const rows = await notices(s);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ userId: oid(s.userId), status: 'planned' });
    await expect(h.engine.process(String(rows[0]?._id), NOON)).resolves.toEqual({ status: 'sent' });
    const [message] = mockFcmSend.mock.calls[0] ?? [];
    expect(message?.notification?.body).toContain('6.3');
  });

  it('a second drop the same day lowers the price and plans nothing more', async () => {
    const s = await fan();
    await sweep.run(NOON);

    // 12:40 is the second fifth: one more level down.
    await expect(sweep.run(at(40))).resolves.toEqual({ judged: 1, lowered: 1, noticed: 0 });

    expect((await offerNow(s)).pricing.discountedPrice).toBe(5.6);
    expect(await notices(s)).toHaveLength(1);
  });

  it('two sweeps at once step once and plan once', async () => {
    const s = await fan();

    const runs = await Promise.all([sweep.run(NOON), sweep.run(NOON)]);

    expect(runs.reduce((n, r) => n + r.lowered, 0)).toBe(1);
    expect(runs.reduce((n, r) => n + r.noticed, 0)).toBe(1);
    expect((await offerNow(s)).dynamicPricing.level).toBe(1);
    expect(await notices(s)).toHaveLength(1);
  });

  it('a bag on pace keeps its price and nobody is told anything', async () => {
    // 5 x 1/5 = 1: one booked is on pace.
    const s = await fan({ reservedQuantity: 1 });

    await expect(sweep.run(NOON)).resolves.toEqual({ judged: 1, lowered: 0, noticed: 0 });

    expect((await offerNow(s)).pricing.discountedPrice).toBe(7);
    expect((await offerNow(s)).dynamicPricing.noticeDate).toBeUndefined();
    expect(await notices(s)).toHaveLength(0);
  });

  describe('the day turns at midnight in Tunis (UTC+1), not in UTC', () => {
    // A bag sold 22:00-02:00 in Tunis: fifths at 22:48, 23:36, 00:24 and 01:12.
    const NIGHT = {
      availableFrom: new Date('2026-10-29T21:00:00.000Z'),
      availableUntil: new Date('2026-10-30T01:00:00.000Z'),
    };
    /** 23:37 in Tunis on the 29th: UTC is on the 29th too. */
    const BEFORE_MIDNIGHT = new Date('2026-10-29T22:37:00.000Z');
    /** 00:25 in Tunis on the 30th: UTC is still on the 29th. */
    const AFTER_MIDNIGHT = new Date('2026-10-29T23:25:00.000Z');
    /** 01:13 in Tunis on the 30th: UTC has turned to the 30th too. */
    const AFTER_UTC_MIDNIGHT = new Date('2026-10-30T00:13:00.000Z');

    it('a drop after midnight in Tunis is a new day: one more notice, on the new day', async () => {
      const s = await fan(NIGHT);

      await expect(sweep.run(BEFORE_MIDNIGHT)).resolves.toEqual({
        judged: 1,
        lowered: 1,
        noticed: 1,
      });
      expect((await offerNow(s)).dynamicPricing.noticeDate).toBe('2026-10-29');

      // The same UTC day, a new Tunis day.
      await expect(sweep.run(AFTER_MIDNIGHT)).resolves.toEqual({
        judged: 1,
        lowered: 1,
        noticed: 1,
      });
      expect((await offerNow(s)).dynamicPricing.noticeDate).toBe('2026-10-30');
      const keys = (await notices(s)).map(row => String(row['sendKey'])).sort();
      expect(keys).toEqual([
        `price_reduced:${s.userId}:${s.offerId}:2026-10-29`,
        `price_reduced:${s.userId}:${s.offerId}:2026-10-30`,
      ]);
    });

    it('a second drop the same Tunis day plans nothing, though UTC turned to a new day between them', async () => {
      const s = await fan(NIGHT);
      const planForOffer = jest.spyOn(h.priceReduced, 'planForOffer');

      await expect(sweep.run(AFTER_MIDNIGHT)).resolves.toEqual({
        judged: 1,
        lowered: 1,
        noticed: 1,
      });
      await expect(sweep.run(AFTER_UTC_MIDNIGHT)).resolves.toEqual({
        judged: 1,
        lowered: 1,
        noticed: 0,
      });

      // Stopped by the offer's own day claim, not only by the engine's send key.
      expect(planForOffer).toHaveBeenCalledTimes(1);
      planForOffer.mockRestore();
      expect((await offerNow(s)).pricing.discountedPrice).toBe(5.6);
      expect((await offerNow(s)).dynamicPricing.noticeDate).toBe('2026-10-30');
      expect(await notices(s)).toHaveLength(1);
    });

    it('a night notice waits for the end of quiet hours, and is dropped when the pickup is over by then', async () => {
      const s = await fan(NIGHT);
      await sweep.run(BEFORE_MIDNIGHT);
      const [row] = await notices(s);
      const id = String(row?._id);

      // 23:37: quiet hours (22:00-08:00) hold it until 08:00 in Tunis.
      await expect(h.engine.process(id, BEFORE_MIDNIGHT)).resolves.toEqual({
        status: 'held',
        until: new Date('2026-10-30T07:00:00.000Z'),
      });
      // 08:00: the bag's pickup ended at 02:00, so nobody is told about it.
      await expect(h.engine.process(id, new Date('2026-10-30T07:00:00.000Z'))).resolves.toEqual({
        status: 'skipped',
        reason: 'not_orderable',
      });
      expect(mockFcmSend).not.toHaveBeenCalled();
    });

    it('a day claimed but not sent before midnight does not block the next day', async () => {
      const s = await fan(NIGHT);
      // Yesterday's claim left on the offer: the planning failed after it.
      await offerModel.collection.updateOne(
        { _id: oid(s.offerId) },
        { $set: { 'dynamicPricing.noticeDate': '2026-10-29' } },
      );

      await expect(sweep.run(AFTER_MIDNIGHT)).resolves.toEqual({
        judged: 1,
        lowered: 1,
        noticed: 1,
      });
      expect(await notices(s)).toHaveLength(1);
    });
  });

  it('a notice that fails to plan keeps the lower price and is not tried again that day', async () => {
    const s = await fan();
    const planForOffer = jest.spyOn(h.priceReduced, 'planForOffer');
    planForOffer.mockRejectedValueOnce(new Error('settings unreadable'));

    await expect(sweep.run(NOON)).resolves.toEqual({ judged: 1, lowered: 1, noticed: 0 });
    expect((await offerNow(s)).pricing.discountedPrice).toBe(6.3);

    // At most once: the day was claimed before planning, so the next drop does not retry it.
    await expect(sweep.run(at(40))).resolves.toEqual({ judged: 1, lowered: 1, noticed: 0 });
    expect(await notices(s)).toHaveLength(0);
    planForOffer.mockRestore();
  });
});
