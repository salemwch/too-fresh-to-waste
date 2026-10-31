/**
 * The offer details decisions (DESIGN.md §19-E43): which footer the offer
 * gets, the saving and the distance - every case each can meet, not only the
 * happy one. The pickup day moved to utils/pickupDay (its own suite), shared
 * with the offer card and checkout.
 */

import { makeOffer } from '../../../../test-utils/fixtures/offer';
import { Currency } from '@foodwaste/shared';

import { OfferStatus } from '../../types/offer.types';
import { distanceKm, isSoldOutByStock, reserveState, savePercent } from '../offerDetails';

import type { Offer } from '../../types/offer.types';

// 10:00 in Tunis (UTC+1), so "tomorrow" is unambiguous.
const NOW = new Date('2026-10-28T09:00:00.000Z');
const at = (minutes: number): string => new Date(NOW.getTime() + minutes * 60_000).toISOString();

const offer = (overrides: Partial<Offer> = {}): Offer =>
  makeOffer({
    status: OfferStatus.ACTIVE,
    isActive: true,
    isExpired: false,
    isSoldOut: false,
    availableQuantity: 3,
    availableFrom: at(-60),
    availableUntil: at(240),
    ...overrides,
  });

describe('reserveState', () => {
  beforeAll(() => {
    jest.useFakeTimers({ now: NOW });
  });
  afterAll(() => {
    jest.useRealTimers();
  });

  it('offers reserving, bounded by the bags left, while the offer is live', () => {
    expect(reserveState(offer({ availableQuantity: 3 }), NOW)).toEqual({
      kind: 'reserve',
      maxQuantity: 3,
    });
  });

  it.each([
    ['no bags left', { availableQuantity: 0 }],
    ['no bag count at all', { availableQuantity: undefined }],
    ['flagged sold out', { isSoldOut: true }],
    ['flagged expired', { isExpired: true }],
    ['paused by the shop', { isActive: false }],
    ['past its window', { availableFrom: at(-300), availableUntil: at(-10) }],
    ['sold out by status', { status: OfferStatus.SOLD_OUT }],
    ['suspended', { status: OfferStatus.SUSPENDED }],
    ['cancelled', { status: OfferStatus.CANCELLED }],
    ['a draft', { status: OfferStatus.DRAFT }],
  ] as const)('reads as sold out when %s', (_case, overrides) => {
    expect(reserveState(offer(overrides as Partial<Offer>), NOW)).toEqual({ kind: 'soldOut' });
  });

  it('shows the Tunis opening time for an offer that has not started', () => {
    // 11:30 UTC is 12:30 in Tunis.
    const later = offer({ availableFrom: '2026-10-28T11:30:00.000Z', availableUntil: at(600) });

    expect(reserveState(later, NOW)).toEqual({ kind: 'opensAt', time: '12:30' });
  });

  it('does not promise an opening for a future offer that is sold out or paused', () => {
    const future = { availableFrom: at(60), availableUntil: at(600) };

    expect(reserveState(offer({ ...future, isSoldOut: true }), NOW).kind).toBe('soldOut');
    expect(reserveState(offer({ ...future, isActive: false }), NOW).kind).toBe('soldOut');
  });

  it('falls back to sold out when the runtime cannot format the Tunis time', () => {
    const format = jest.spyOn(Date.prototype, 'toLocaleTimeString').mockImplementation(() => {
      throw new RangeError('Unsupported time zone');
    });
    try {
      const later = offer({ availableFrom: at(90), availableUntil: at(600) });

      expect(reserveState(later, NOW)).toEqual({ kind: 'soldOut' });
    } finally {
      format.mockRestore();
    }
  });

  it('writes a midnight opening as 00:30, not 24:30', () => {
    const night = offer({ availableFrom: '2026-10-28T23:30:00.000Z', availableUntil: at(1440) });

    expect(reserveState(night, NOW)).toEqual({ kind: 'opensAt', time: '00:30' });
  });

  it('reads an unreadable start as sold out, never "Opens at NaN"', () => {
    expect(reserveState(offer({ availableFrom: 'not a date' }), NOW)).toEqual({ kind: 'soldOut' });
  });
});

describe('isSoldOutByStock ("It went fast")', () => {
  const NO_BAGS = { availableQuantity: 0, isSoldOut: true } as const;

  it.each([
    ['no bags left, flagged', NO_BAGS],
    ['no bags left, not yet flagged', { availableQuantity: 0 }],
    ['a negative count (oversold)', { availableQuantity: -1 }],
    ['sold out by status', { status: OfferStatus.SOLD_OUT, availableQuantity: 0 }],
    ['flagged sold out alone', { isSoldOut: true }],
    ['at the first minute of its window', { ...NO_BAGS, availableFrom: NOW.toISOString() }],
    ['at the last minute of its window', { ...NO_BAGS, availableUntil: NOW.toISOString() }],
  ] as const)('is true when the bags ran out while open: %s', (_case, overrides) => {
    expect(isSoldOutByStock(offer(overrides as Partial<Offer>), NOW)).toBe(true);
  });

  it.each([
    ['bags left', {}],
    ['no bag count at all', { availableQuantity: undefined }],
    ['ended a minute ago', { ...NO_BAGS, availableUntil: at(-1) }],
    ['flagged expired', { ...NO_BAGS, isExpired: true }],
    ['expired by status', { ...NO_BAGS, status: OfferStatus.EXPIRED }],
    ['paused by the shop', { ...NO_BAGS, isActive: false }],
    ['suspended', { ...NO_BAGS, status: OfferStatus.SUSPENDED }],
    ['cancelled', { ...NO_BAGS, status: OfferStatus.CANCELLED }],
    ['a draft', { ...NO_BAGS, status: OfferStatus.DRAFT }],
    ['opening in a minute', { ...NO_BAGS, availableFrom: at(1) }],
    ['an unreadable start', { ...NO_BAGS, availableFrom: 'not a date' }],
    ['an unreadable end', { ...NO_BAGS, availableUntil: 'not a date' }],
  ] as const)('is false when %s', (_case, overrides) => {
    expect(isSoldOutByStock(offer(overrides as Partial<Offer>), NOW)).toBe(false);
  });
});

describe('savePercent', () => {
  // A payload without the server's figure, so the fallback computes it.
  const prices = (originalPrice: number, discountedPrice: number) =>
    ({ originalPrice, discountedPrice, currency: Currency.TND }) as unknown as Offer['pricing'];

  it("shows the server's discount, the figure the offer cards show", () => {
    const pricing = { ...prices(25, 9.9), discountPercentage: 61 };

    expect(savePercent(pricing)).toBe(61);
  });

  it.each([
    ['zero', 0],
    ['negative', -5],
    ['over 100', 140],
  ])('shows no pill for a server discount that is %s', (_case, discountPercentage) => {
    expect(savePercent({ ...prices(25, 9.9), discountPercentage })).toBeNull();
  });

  it('trusts no server figure beside prices that show no saving', () => {
    expect(savePercent({ ...prices(0, 9.9), discountPercentage: 60 })).toBeNull();
    expect(savePercent({ ...prices(9.9, 9.9), discountPercentage: 60 })).toBeNull();
  });

  // The schema validates with (original - discounted) / original; the equal
  // 1 - discounted / original rounds the other way for these prices.
  it.each([
    [2.32, 0.87, 62],
    [1.2, 0.27, 78],
  ])('computes %s -> %s as the offer schema does (%s%%)', (original, discounted, expected) => {
    expect(savePercent(prices(original, discounted))).toBe(expected);
  });

  it('computes the saving, rounded, when the payload has no discount', () => {
    expect(savePercent(prices(25, 9.9))).toBe(60);
  });

  it('computes it too when the server figure is not a number', () => {
    expect(savePercent({ ...prices(25, 9.9), discountPercentage: Number.NaN })).toBe(60);
  });

  it.each([
    ['no pricing', undefined],
    ['no original price', prices(0, 5)],
    ['the same price', prices(10, 10)],
    ['a higher price', prices(10, 12)],
    ['a saving under half a percent', prices(1000, 999)],
    ['a NaN price', prices(Number.NaN, 5)],
  ])('shows no pill for %s', (_case, pricing) => {
    expect(savePercent(pricing)).toBeNull();
  });

  it('shows 100% for a free bag', () => {
    expect(savePercent(prices(10, 0))).toBe(100);
  });
});

describe('distanceKm', () => {
  const user = { latitude: 36.8065, longitude: 10.1815 };
  // GeoJSON order: [longitude, latitude].
  const shop = [10.1817, 36.8008];

  it('measures from the chosen location to the shop', () => {
    const km = distanceKm(user, shop);

    expect(km).not.toBeNull();
    expect(km as number).toBeCloseTo(0.63, 1);
  });

  it('reads the shop point as [longitude, latitude], not the other way round', () => {
    // Swapped, the point would be in the Indian Ocean, thousands of km away.
    expect(distanceKm(user, shop) as number).toBeLessThan(5);
  });

  it.each([
    ['no chosen location', null, shop],
    ['an undefined location', undefined, shop],
    ['no shop point', user, undefined],
    ['a short shop point', user, [10.18]],
    ['a NaN coordinate', user, [Number.NaN, 36.8]],
    ['a latitude out of range', user, [10.18, 136.8]],
    ['a NaN user coordinate', { latitude: Number.NaN, longitude: 10 }, shop],
  ])('is null with %s', (_case, from, point) => {
    expect(distanceKm(from, point)).toBeNull();
  });
});
