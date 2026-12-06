import { Currency } from '@foodwaste/shared';

import { defaultBagFrom, type HandMadeOffer } from '../default-bag-listing.util';

const OFFER: HandMadeOffer = {
  title: 'Panier viennoiseries',
  description: 'Croissants, pains au chocolat et brioches du jour.',
  pricing: { originalPrice: 20, discountedPrice: 8 },
  pickupTimeSlots: [{ startTime: '18:00', endTime: '20:00' }],
  categories: ['bakery'],
};

const from = (changes: Partial<HandMadeOffer>) => defaultBagFrom({ ...OFFER, ...changes });

describe('defaultBagFrom: the default bag from the most-used offer', () => {
  it.each([null, undefined])('with no offer (%s), the plain defaults', offer => {
    expect(defaultBagFrom(offer)).toEqual({ categories: [] });
  });

  it('copies every part that fits a listing, and nothing else', () => {
    expect(defaultBagFrom(OFFER)).toEqual({
      name: 'Panier viennoiseries',
      description: 'Croissants, pains au chocolat et brioches du jour.',
      categories: ['bakery'],
      pricing: {
        originalPrice: 20,
        discountedPrice: 8,
        discountPercentage: 60,
        currency: Currency.TND,
      },
      pickupWindow: { start: '18:00', end: '20:00' },
    });
  });

  describe('name: 5 to 100 characters, as a listing', () => {
    it.each([
      ['4 characters', 'Abcd', undefined],
      ['5 characters', 'Abcde', 'Abcde'],
      ['100 characters', 'a'.repeat(100), 'a'.repeat(100)],
      ['101 characters', 'a'.repeat(101), undefined],
      ['5 once trimmed', '  Abcde  ', 'Abcde'],
      ['4 once trimmed', '  Abcd     ', undefined],
      ['not a string', 42, undefined],
    ])('%s', (_label, title, expected) => {
      expect(from({ title }).name).toBe(expected);
    });
  });

  describe('description: 20 to 1000 characters, as a listing', () => {
    it.each([
      ['19 characters', 'a'.repeat(19), undefined],
      ['20 characters', 'a'.repeat(20), 'a'.repeat(20)],
      ['1000 characters', 'a'.repeat(1000), 'a'.repeat(1000)],
      ['1001 characters', 'a'.repeat(1001), undefined],
      ['absent', undefined, undefined],
    ])('%s', (_label, description, expected) => {
      expect(from({ description }).description).toBe(expected);
    });
  });

  describe('pricing: the 40-90 % rule, recomputed', () => {
    it.each([
      ['40 %', { originalPrice: 10, discountedPrice: 6 }, 40],
      ['90 %', { originalPrice: 10, discountedPrice: 1 }, 90],
    ])('%s is kept', (_label, pricing, discount) => {
      expect(from({ pricing }).pricing?.discountPercentage).toBe(discount);
    });

    it.each([
      ['39 %', { originalPrice: 100, discountedPrice: 61 }],
      ['91 %', { originalPrice: 100, discountedPrice: 9 }],
      ['no discount', { originalPrice: 10, discountedPrice: 10 }],
      ['no original price', { discountedPrice: 8 }],
      ['no discounted price', { originalPrice: 20 }],
      ['a price as text', { originalPrice: '20', discountedPrice: 8 }],
      ['none', null],
    ])('%s is left for the merchant', (_label, pricing) => {
      expect(from({ pricing }).pricing).toBeUndefined();
    });
  });

  describe('pickup hours: the first slot, as HH:mm', () => {
    it.each([
      [
        'a one-digit hour, padded',
        [{ startTime: '8:30', endTime: '9:45' }],
        { start: '08:30', end: '09:45' },
      ],
      [
        'until midnight',
        [{ startTime: '22:00', endTime: '00:00' }],
        { start: '22:00', end: '00:00' },
      ],
      [
        'the first of several',
        [
          { startTime: '12:00', endTime: '14:00' },
          { startTime: '19:00', endTime: '21:00' },
        ],
        { start: '12:00', end: '14:00' },
      ],
    ])('%s', (_label, pickupTimeSlots, expected) => {
      expect(from({ pickupTimeSlots }).pickupWindow).toEqual(expected);
    });

    it.each([
      ['ending before it starts', [{ startTime: '20:00', endTime: '18:00' }]],
      ['ending as it starts', [{ startTime: '18:00', endTime: '18:00' }]],
      ['an impossible time', [{ startTime: '24:00', endTime: '25:00' }]],
      ['an unreadable time', [{ startTime: 'soon', endTime: '20:00' }]],
      ['a missing end', [{ startTime: '18:00' }]],
      ['no slot', []],
      ['no slots at all', null],
    ])('%s is left for the merchant', (_label, pickupTimeSlots) => {
      expect(from({ pickupTimeSlots }).pickupWindow).toBeUndefined();
    });
  });

  describe('categories: canonical ids only, once each', () => {
    it.each([
      ['duplicates', ['bakery', 'breakfast', 'bakery'], ['bakery', 'breakfast']],
      ['a value outside the list', ['bakery', 'viennoiserie'], ['bakery']],
      ['an entry that is not text', ['bakery', 3], ['bakery']],
      ['not a list', 'bakery', []],
      ['absent', undefined, []],
    ])('%s', (_label, categories, expected) => {
      expect(from({ categories }).categories).toEqual(expected);
    });
  });
});
