/**
 * What checkout says about the shop and the pickup window (DESIGN.md §19-E44),
 * for every shape the offer payload arrives in - populated, bare id, partly
 * filled - not only the happy one.
 */

import { makeOffer } from '../../../../test-utils/fixtures/offer';
import { ARABIC_SCRIPT, checkoutSummary } from '../checkoutSummary';

import type { Offer } from '@/features/offers/types/offer.types';

type Establishment = Record<string, unknown>;

const withEstablishment = (establishment: Establishment | string | null): Offer =>
  makeOffer({ establishmentId: establishment as unknown as Offer['establishmentId'] });

describe('checkoutSummary', () => {
  it('reads the shop, its street and city, and the first pickup slot', () => {
    expect(checkoutSummary(makeOffer())).toEqual({
      storeName: 'Boulangerie du Lac',
      addressLine: '4 Avenue Habib Bourguiba, Tunis',
      slotTimes: '14:00 - 16:00',
    });
  });

  it.each([
    ['an unpopulated id', 'establishment-1'],
    ['no establishment at all', null],
  ])('knows nothing about the shop with %s', (_case, establishment) => {
    const summary = checkoutSummary(withEstablishment(establishment));

    expect(summary.storeName).toBeNull();
    expect(summary.addressLine).toBeNull();
  });

  it.each([
    ['blank', '   '],
    ['missing', undefined],
  ])('has no store name when it is %s, rather than an empty heading', (_case, name) => {
    expect(checkoutSummary(withEstablishment({ name, address: {} })).storeName).toBeNull();
  });

  it('trims the store name', () => {
    expect(checkoutSummary(withEstablishment({ name: '  Pâtisserie Masmoudi ' })).storeName).toBe(
      'Pâtisserie Masmoudi',
    );
  });

  it('uses the city alone when there is no street', () => {
    const offer = withEstablishment({ name: 'X', address: { street: ' ', city: 'Sousse' } });

    expect(checkoutSummary(offer).addressLine).toBe('Sousse');
  });

  it('falls back to the formatted address when there is neither street nor city', () => {
    const offer = withEstablishment({
      name: 'X',
      address: { formattedAddress: ' Rue de Marseille, Tunis ' },
    });

    expect(checkoutSummary(offer).addressLine).toBe('Rue de Marseille, Tunis');
  });

  it('prefers street and city over the formatted address', () => {
    const offer = withEstablishment({
      name: 'X',
      address: { street: '1 Rue A', city: 'Tunis', formattedAddress: 'Somewhere else' },
    });

    expect(checkoutSummary(offer).addressLine).toBe('1 Rue A, Tunis');
  });

  it('has no address line when the address is empty', () => {
    expect(checkoutSummary(withEstablishment({ name: 'X', address: {} })).addressLine).toBeNull();
  });

  it.each([
    ['no slots', []],
    ['no slot list', undefined],
    ['a blank start', [{ startTime: ' ', endTime: '16:00' }]],
    ['a missing end', [{ startTime: '14:00' }]],
  ])('has no slot line with %s', (_case, pickupTimeSlots) => {
    const offer = makeOffer({ pickupTimeSlots: pickupTimeSlots as Offer['pickupTimeSlots'] });

    expect(checkoutSummary(offer).slotTimes).toBeNull();
  });

  it('reads only the first slot', () => {
    const offer = makeOffer({
      pickupTimeSlots: [
        { startTime: '18:00', endTime: '19:30' },
        { startTime: '20:00', endTime: '21:00' },
      ] as Offer['pickupTimeSlots'],
    });

    expect(checkoutSummary(offer).slotTimes).toBe('18:00 - 19:30');
  });
});

describe('ARABIC_SCRIPT', () => {
  it.each([
    ['مخبزة البحيرة', true],
    ['Boulangerie du Lac', false],
    ['Café 21', false],
  ])('%s -> %s', (name, expected) => {
    expect(ARABIC_SCRIPT.test(name)).toBe(expected);
  });
});
