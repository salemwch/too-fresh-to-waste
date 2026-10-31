/**
 * The REACT table's R (relevance) and T (urgency) rows end to end, with the
 * price rows that are re-read at dispatch (spec "Copy and REACT"):
 * every fact is read again when the push goes, nothing from planning time.
 * Same harness as the state-machine spec.
 *
 * Not here: "late expiry release -> no stamp, no send" is the comeback stamp's
 * (plan 1A, orders/__tests__/offer-comeback-stamp.integration.spec.ts); no
 * stamp means plan 1C plans no row.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/__tests__/favorite-back-react
 */
import { OrderStatus, UserRole, UserStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  type EngineHarness,
  engineHarness,
  fcmAnswers,
  I,
  oid,
} from '../../../test/helpers/notification-engine-harness';

import type { TokenMessage } from 'firebase-admin/messaging';

const mockFcmSend = jest.fn<Promise<string>, [TokenMessage]>();
jest.mock('firebase-admin/messaging', () => ({ getMessaging: () => ({ send: mockFcmSend }) }));

const MINUTE = 60_000;
/** 12:00 in Tunis. */
const NOON = new Date('2026-10-29T11:00:00.000Z');
const body = () => mockFcmSend.mock.calls[0]?.[0].notification?.body ?? '';

describe('favorite_back: relevance and urgency at dispatch (real MongoDB)', () => {
  let h: EngineHarness;

  beforeAll(async () => {
    h = await engineHarness(`favorite_back_react_${Date.now()}`);
  }, 60_000);

  afterAll(async () => {
    await h.close();
  });

  beforeEach(async () => {
    await h.reset();
    mockFcmSend.mockReset();
    mockFcmSend.mockImplementation(fcmAnswers({}));
  });

  const sendNow = async (options: Parameters<EngineHarness['sendable']>[1] = {}, now = NOON) => {
    const s = await h.sendable(now, options);
    const id = await h.planned(s, now);
    const outcome = await h.engine.process(id, now);
    return { s, id, outcome };
  };

  describe('R: exactly the people who saved this offer and said yes', () => {
    it('a favourite of the shop with the same item id is not a favourite of the offer', async () => {
      const { outcome } = await sendNow({ favourite: { type: 'establishment' } });

      expect(outcome).toEqual({ status: 'skipped', reason: 'not_favourite' });
    });

    it('a favourite removed between planning and dispatch', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h.col('favorites').updateOne({ userId: oid(s.userId) }, { $set: { isActive: false } });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'not_favourite',
      });
    });

    it('a favourite whose own push switch is off: the offer is muted, not unsaved', async () => {
      const { outcome } = await sendNow({
        favourite: { preferences: { pushNotifications: false } },
      });

      expect(outcome).toEqual({ status: 'skipped', reason: 'offer_muted' });
    });

    it.each([
      UserStatus.PENDING,
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
    ])('a %s account is not told', async status => {
      const { outcome } = await sendNow({ user: { status } });

      expect(outcome).toEqual({ status: 'skipped', reason: 'user_ineligible' });
    });

    it.each([
      UserRole.MERCHANT,
      UserRole.ADMIN,
      UserRole.MODERATOR,
      UserRole.DRIVER,
      UserRole.LOCATION_MANAGER,
    ])('a %s is not told', async role => {
      const { outcome } = await sendNow({ user: { role } });

      expect(outcome).toEqual({ status: 'skipped', reason: 'user_ineligible' });
    });

    it("the shop's owner is not told about their own offer", async () => {
      const userId = new Types.ObjectId();
      const { outcome } = await sendNow({
        userId: userId.toHexString(),
        shop: { ownerId: userId },
      });

      expect(outcome).toEqual({ status: 'skipped', reason: 'owner' });
    });

    it('someone with an open order on the offer is not told', async () => {
      const s = await h.sendable(NOON);
      await h.col('orders').insertOne({
        customerId: oid(s.userId),
        status: OrderStatus.CONFIRMED,
        items: [{ offerId: oid(s.offerId), quantity: 1 }],
      });

      await expect(h.engine.process(await h.planned(s, NOON), NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'open_order',
      });
    });

    it.each([
      ['unknown (never answered)', { consents: {} }, 'no_consent'],
      [
        'revoked',
        { consents: { favoriteBack: { status: 'revoked', source: 'settings' } } },
        'no_consent',
      ],
      [
        'legacy_off (offers pushes off before consent existed)',
        { consents: {}, channels: { offers: { push: false, email: false, sms: false } } },
        'no_consent',
      ],
      ['granted, but every push switched off', { globalPushEnabled: false }, 'push_disabled'],
      [
        'granted, but offer pushes switched off',
        { channels: { offers: { push: false, email: false, sms: false } } },
        'category_off',
      ],
    ])('consent %s: skipped %s', async (_label, preference, reason) => {
      const { outcome } = await sendNow({ preference });

      expect(outcome).toEqual({ status: 'skipped', reason });
    });

    it('consent granted, everything on: sent', async () => {
      const { outcome } = await sendNow();

      expect(outcome).toEqual({ status: 'sent' });
    });

    it('no preference document at all: no consent', async () => {
      const { outcome } = await sendNow({ preference: null });

      expect(outcome).toEqual({ status: 'skipped', reason: 'no_consent' });
    });
  });

  describe('T: what the push says is true when it goes', () => {
    it('the stock read at dispatch, not at planning', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 3 } });

      await h.engine.process(id, NOON);

      expect(body()).toContain('Only 2 left');
    });

    it('more bags than the scarcity limit: no "only"', async () => {
      await sendNow({ offer: { totalQuantity: 20 } });

      expect(body()).toContain('18 bags');
      expect(body()).not.toContain('Only');
    });

    it('stock 0 at dispatch: skipped, the key given back', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h.col('offers').updateOne({ _id: oid(s.offerId) }, { $set: { soldQuantity: 5 } });

      await expect(h.engine.process(id, NOON)).resolves.toEqual({
        status: 'skipped',
        reason: 'not_orderable',
      });
      expect(await h.row(id)).toMatchObject({ holdsKey: false });
    });

    it('a window starting tomorrow says tomorrow, with its hours in Tunis time', async () => {
      await sendNow({
        offer: {
          availableFrom: new Date('2026-10-30T16:00:00.000Z'),
          availableUntil: new Date('2026-10-30T18:00:00.000Z'),
        },
      });

      expect(body()).toContain('Pickup tomorrow 17:00-19:00');
    });

    it.each([
      [29, { status: 'skipped', reason: 'pickup_ending' }],
      [30, { status: 'sent' }],
      [31, { status: 'sent' }],
    ])('%i minutes before the window ends: %j', async (minutes, expected) => {
      const { outcome } = await sendNow({
        offer: { availableUntil: new Date(NOON.getTime() + minutes * MINUTE) },
      });

      expect(outcome).toEqual(expected);
    });
  });

  describe('A: the price read at dispatch', () => {
    it('a price changed between planning and dispatch shows the new one', async () => {
      const s = await h.sendable(NOON);
      const id = await h.planned(s, NOON);
      await h
        .col('offers')
        .updateOne({ _id: oid(s.offerId) }, { $set: { 'pricing.discountedPrice': 6 } });

      await h.engine.process(id, NOON);

      expect(body()).toContain('6.00 TND instead of 12.00 TND');
    });

    it('no real discount: no "instead of"', async () => {
      await sendNow({ offer: { pricing: { discountedPrice: 7, currency: 'TND' } } });

      expect(body()).toContain('7.00 TND');
      expect(body()).not.toContain('instead of');
    });

    it.each([
      ['fr', 'Plus que 3', '7.00 TND au lieu de 12.00 TND'],
      ['ar', `بقي ${I('3')} فقط`, `${I('7.00 TND')} بدل ${I('12.00 TND')}`],
      ['de', 'Only 3 left', '7.00 TND instead of 12.00 TND'],
    ])(
      "in the person's language (%s), an unknown one in English",
      async (language, stock, price) => {
        const { id } = await sendNow({ user: { preferences: { language } } });

        expect(body()).toContain(stock);
        expect(body()).toContain(price);
        expect((await h.row(id))['locale']).toBe(language === 'de' ? 'en' : language);
      },
    );
  });
});
