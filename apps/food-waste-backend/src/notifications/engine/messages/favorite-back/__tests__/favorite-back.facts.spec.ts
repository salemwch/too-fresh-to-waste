import { OfferStatus, EstablishmentStatus, OrderStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { FULFILLED_STATUSES } from '../../../../../orders/constants/fulfilled-statuses.constant';
import { OPEN_ORDER_STATUSES } from '../../../../../orders/constants/open-order-statuses.constant';
import { favoriteBackFactsOf, sanitizeShopName, type FactsSource } from '../favorite-back.facts';

const NOW = new Date('2026-10-29T10:00:00.000Z');
const OWNER = new Types.ObjectId();
const MERCHANT = new Types.ObjectId();
const OFFER_ID = new Types.ObjectId();

const source = (
  offer: Record<string, unknown> = {},
  shop: Record<string, unknown> = {},
): FactsSource => ({
  offer: {
    _id: OFFER_ID,
    merchantId: MERCHANT,
    status: OfferStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    totalQuantity: 5,
    reservedQuantity: 1,
    soldQuantity: 1,
    availableFrom: new Date('2026-10-29T09:00:00.000Z'),
    availableUntil: new Date('2026-10-29T18:00:00.000Z'),
    pickupTimeSlots: [{ maxOrders: null, currentOrders: 0 }],
    pricing: { originalPrice: 20, discountedPrice: 7, currency: 'TND' },
    ...offer,
  },
  establishment: {
    name: '  Chez   Ali ',
    type: 'bakery',
    ownerId: OWNER,
    status: EstablishmentStatus.ACTIVE,
    isActive: true,
    isDeleted: false,
    ...shop,
  },
});

describe('favoriteBackFactsOf', () => {
  it('reads what the push may say, re-read now', () => {
    expect(favoriteBackFactsOf(source(), NOW)).toEqual({
      ok: true,
      facts: {
        offerId: OFFER_ID.toHexString(),
        shopName: 'Chez Ali',
        establishmentType: 'bakery',
        newPrice: 7,
        oldPrice: 20,
        currency: 'TND',
        bagsLeft: 3,
        pickupFrom: new Date('2026-10-29T09:00:00.000Z'),
        pickupUntil: new Date('2026-10-29T18:00:00.000Z'),
        ownerIds: [OWNER.toHexString(), MERCHANT.toHexString()],
      },
    });
  });

  it.each([
    ['the offer is missing', { offer: null, establishment: source().establishment }, 'offer_gone'],
    ['the offer is deleted', source({ isDeleted: true }), 'offer_gone'],
    ['the shop is missing', { offer: source().offer, establishment: null }, 'shop_inactive'],
    [
      'the shop is suspended',
      source({}, { status: EstablishmentStatus.SUSPENDED }),
      'shop_inactive',
    ],
    ['the shop is pending', source({}, { status: EstablishmentStatus.PENDING }), 'shop_inactive'],
    ['the shop is switched off', source({}, { isActive: false }), 'shop_inactive'],
    ['the shop is deleted', source({}, { isDeleted: true }), 'shop_inactive'],
    [
      'the shop name is only spaces and controls',
      source({}, { name: ' \u200B\u202E ' }),
      'invalid_facts',
    ],
    [
      'the price is zero',
      source({ pricing: { originalPrice: 20, discountedPrice: 0, currency: 'TND' } }),
      'invalid_facts',
    ],
    [
      'the price is not a number',
      source({ pricing: { originalPrice: 20, discountedPrice: '7', currency: 'TND' } }),
      'invalid_facts',
    ],
    [
      'the old price is below the new',
      source({ pricing: { originalPrice: 5, discountedPrice: 7, currency: 'TND' } }),
      'invalid_facts',
    ],
    [
      'the currency is not a code',
      source({ pricing: { originalPrice: 20, discountedPrice: 7, currency: 'dinars' } }),
      'invalid_facts',
    ],
    ['the window is unreadable', source({ availableFrom: 'soon' }), 'invalid_facts'],
    [
      'the window ends before it starts',
      source({ availableUntil: new Date('2026-10-29T08:00:00.000Z') }),
      'invalid_facts',
    ],
    ['it sold out again', source({ soldQuantity: 4 }), 'not_orderable'],
    ['it is paused', source({ status: OfferStatus.SOLD_OUT }), 'not_orderable'],
    [
      'its window closed',
      source({
        availableUntil: new Date('2026-10-29T09:59:59.000Z'),
        availableFrom: new Date('2026-10-29T08:00:00.000Z'),
      }),
      'not_orderable',
    ],
    [
      'every slot is full',
      source({ pickupTimeSlots: [{ maxOrders: 2, currentOrders: 2 }] }),
      'not_orderable',
    ],
  ])('%s: %s', (_label, input, reason) => {
    expect(favoriteBackFactsOf(input, NOW)).toEqual({ ok: false, reason });
  });

  it('a missing old price, or one equal to the new, prints no old price', () => {
    for (const originalPrice of [undefined, 7, 7.001]) {
      const result = favoriteBackFactsOf(
        source({ pricing: { originalPrice, discountedPrice: 7, currency: 'TND' } }),
        NOW,
      );
      expect(result.ok && result.facts.oldPrice).toBeNull();
    }
  });

  it('defaults a missing currency to TND, as the schema does', () => {
    const result = favoriteBackFactsOf(
      source({ pricing: { originalPrice: 20, discountedPrice: 7 } }),
      NOW,
    );
    expect(result.ok && result.facts.currency).toBe('TND');
  });

  it('lists the owner once when the merchant is the owner', () => {
    const result = favoriteBackFactsOf(source({ merchantId: OWNER }), NOW);
    expect(result.ok && result.facts.ownerIds).toEqual([OWNER.toHexString()]);
  });
});

describe('sanitizeShopName', () => {
  it.each([
    ['Chez\u202E Ali', 'Chez Ali'],
    ['Chez\u200B\u200BAli', 'ChezAli'],
    ['Chez\nAli\t', 'Chez Ali'],
    ['م\u200Cن', 'م\u200Cن'],
    ['Café \u{1F950}', 'Café \u{1F950}'],
  ])('%j becomes %j', (raw, clean) => {
    expect(sanitizeShopName(raw)).toBe(clean);
  });

  it.each([undefined, null, 42, {}])('reads %p as no name', raw => {
    expect(sanitizeShopName(raw)).toBe('');
  });
});

describe('OPEN_ORDER_STATUSES', () => {
  it('is every status except the fulfilled and the ended ones', () => {
    const ended = [OrderStatus.CANCELLED, OrderStatus.EXPIRED, OrderStatus.REFUNDED];
    expect([...OPEN_ORDER_STATUSES].sort()).toEqual(
      Object.values(OrderStatus)
        .filter(s => !FULFILLED_STATUSES.includes(s) && !ended.includes(s))
        .sort(),
    );
  });

  it.each([
    OrderStatus.PENDING,
    OrderStatus.PENDING_PAYMENT,
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ])('%s is open: the person already has this bag coming', status => {
    expect(OPEN_ORDER_STATUSES).toContain(status);
  });
});

describe('bagsLeft that cannot be printed', () => {
  it.each([
    ['an unreadable total', { totalQuantity: 'many' }],
    ['a fractional count', { totalQuantity: 5.5 }],
  ])('%s is invalid facts, never a push', (_label, over) => {
    expect(favoriteBackFactsOf(source(over), NOW)).toEqual({ ok: false, reason: 'invalid_facts' });
  });
});
