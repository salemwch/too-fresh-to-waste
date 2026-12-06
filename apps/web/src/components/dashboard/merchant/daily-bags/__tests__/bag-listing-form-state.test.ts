import type { BagListing, BagSuggestionListing } from '@/services/availability.service';

import {
  WEEKDAYS,
  bodyOf,
  formError,
  formOf,
  formOfSuggestion,
  type BagForm,
} from '../bag-listing-form-state';

/**
 * The Surprise Bag form against the limits `CreateBagListingDto` holds a bag
 * to, so the merchant hears what is missing before the API refuses it.
 */

const week = (enabled: boolean, quantity: number) =>
  Object.fromEntries(WEEKDAYS.map(day => [day, { enabled, quantity }])) as NonNullable<
    BagListing['weekly']
  >;

const LISTING: BagListing = {
  id: 'listing-1',
  establishmentId: 'shop-1',
  name: 'Panier du soir',
  description: 'Pains, viennoiseries et gâteaux du jour.',
  categories: [],
  pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
  valuePromise: { originalPrice: 20, acceptedAt: '2026-12-01T10:00:00.000Z' },
  pickupWindow: { start: '19:00', end: '21:00' },
  saleTime: '18:30',
  weekly: week(true, 6),
  autoPublish: false,
  status: 'active',
  isDefault: true,
  missing: [],
  createdAt: '2026-12-01T10:00:00.000Z',
  updatedAt: '2026-12-01T10:00:00.000Z',
};

const valid = (patch: Partial<BagForm> = {}): BagForm => ({ ...formOf(LISTING), ...patch });

describe('formOf', () => {
  it('a new bag starts with the automatic switch off and no promise given', () => {
    const form = formOf(null);
    expect(form.autoPublish).toBe(false);
    expect(form.acceptPromise).toBe(false);
    expect(WEEKDAYS.every(day => form.weekly[day].enabled)).toBe(true);
  });

  it('a bag whose promise was given for its price reads as promised', () => {
    expect(formOf(LISTING).acceptPromise).toBe(true);
  });

  it('a bag whose price changed since its promise asks for it again', () => {
    const listing = { ...LISTING, valuePromise: { originalPrice: 15, acceptedAt: 'x' } };
    expect(formOf(listing).acceptPromise).toBe(false);
  });

  it('the default bag still being set up has empty parts, not "undefined"', () => {
    const bare: BagListing = {
      ...LISTING,
      status: 'setup_needed',
      missing: ['name', 'description', 'pricing', 'valuePromise'],
    };
    delete bare.name;
    delete bare.description;
    delete bare.pricing;
    delete bare.valuePromise;
    const form = formOf(bare);
    expect([form.name, form.description, form.originalPrice, form.discountedPrice]).toEqual([
      '',
      '',
      '',
      '',
    ]);
    expect(formError(form, bare)).toBe('name');
  });
});

describe('formError', () => {
  it('a complete bag can be sent', () => {
    expect(formError(valid(), LISTING)).toBeNull();
  });

  it.each([
    ['name', { name: 'abcd' }],
    ['name', { name: '    abcd    ' }],
    ['name', { name: 'x'.repeat(101) }],
    ['description', { description: 'x'.repeat(19) }],
    ['description', { description: 'x'.repeat(1001) }],
    ['prices', { originalPrice: '' }],
    ['prices', { discountedPrice: 'abc' }],
    ['prices', { discountedPrice: '0' }],
    ['discount', { discountedPrice: '12.1' }],
    ['discount', { discountedPrice: '1.9' }],
    ['time', { saleTime: '25:00' }],
    ['time', { pickupStart: '7:00' }],
    ['pickupOrder', { pickupStart: '21:00', pickupEnd: '21:00' }],
    ['pickupOrder', { pickupStart: '21:00', pickupEnd: '20:00' }],
    ['saleBeforeEnd', { saleTime: '21:00' }],
  ] as const)('refuses %s: %j', (error, patch) => {
    expect(formError(valid(patch), LISTING)).toBe(error);
  });

  it.each([
    ['12', 40],
    ['2', 90],
  ])('accepts a customer price of %s (%i% off)', discountedPrice => {
    expect(formError(valid({ discountedPrice }), LISTING)).toBeNull();
  });

  it('a pickup ending at midnight ends after any start that day', () => {
    expect(formError(valid({ pickupStart: '22:00', pickupEnd: '00:00' }), LISTING)).toBeNull();
  });

  it('a new original price needs the promise given again', () => {
    expect(formError(valid({ originalPrice: '25', acceptPromise: false }), LISTING)).toBe(
      'promise',
    );
    expect(formError(valid({ originalPrice: '25', acceptPromise: true }), LISTING)).toBeNull();
  });

  it('a new bag needs the promise', () => {
    const form = { ...valid(), acceptPromise: false };
    expect(formError(form, null)).toBe('promise');
  });

  it.each(['0', '1001', '2.5', ''])('refuses %j bags on a day that sells', quantity => {
    const form = valid();
    form.weekly = { ...form.weekly, friday: { enabled: true, quantity } };
    expect(formError(form, LISTING)).toBe('quantity');
  });

  it('a day switched off may hold any number', () => {
    const form = valid();
    form.weekly = { ...form.weekly, friday: { enabled: false, quantity: '' } };
    expect(formError(form, LISTING)).toBeNull();
  });
});

describe('bodyOf', () => {
  it('sends every part, trimmed, with each day of the week', () => {
    const body = bodyOf(valid({ name: '  Panier du soir  ', discountedPrice: '8,5' }));
    expect(body.name).toBe('Panier du soir');
    expect(body.pricing).toEqual({ originalPrice: 20, discountedPrice: 8.5 });
    expect(Object.keys(body.weekly ?? {})).toEqual([...WEEKDAYS]);
    expect(body.autoPublish).toBe(false);
  });

  it('gives the promise only when the merchant accepted it', () => {
    expect(bodyOf(valid({ acceptPromise: true })).acceptValuePromise).toBe(true);
    expect('acceptValuePromise' in bodyOf(valid({ acceptPromise: false }))).toBe(false);
  });

  it('a day switched off with no number is sent as one bag, off', () => {
    const form = valid();
    form.weekly = { ...form.weekly, sunday: { enabled: false, quantity: '' } };
    expect(bodyOf(form).weekly?.sunday).toEqual({ enabled: false, quantity: 1 });
  });
});

describe('a bag filled from a suggested offer', () => {
  const SUGGESTED: BagSuggestionListing = {
    name: 'Panier viennoiserie',
    description: 'Croissants et pains au chocolat du jour.',
    categories: ['bakery'],
    pricing: { originalPrice: 30, discountedPrice: 12 },
    pickupWindow: { start: '17:00', end: '19:00' },
    quantity: 6,
  };

  it("takes the offer's name, text, prices, pickup and number on every day", () => {
    const form = formOfSuggestion(SUGGESTED);
    expect(form).toMatchObject({
      name: 'Panier viennoiserie',
      description: 'Croissants et pains au chocolat du jour.',
      originalPrice: '30',
      discountedPrice: '12',
      pickupStart: '17:00',
      pickupEnd: '19:00',
      autoPublish: false,
    });
    for (const day of WEEKDAYS) expect(form.weekly[day]).toEqual({ enabled: true, quantity: '6' });
  });

  it('asks the merchant for the promise, then the sale time, before it can be sent', () => {
    const form = formOfSuggestion(SUGGESTED);
    expect(form.acceptPromise).toBe(false);
    expect(form.saleTime).toBe('');
    expect(formError(form, null)).toBe('promise');
    expect(formError({ ...form, acceptPromise: true }, null)).toBe('time');
    expect(formError({ ...form, acceptPromise: true, saleTime: '16:00' }, null)).toBeNull();
  });

  it('an offer text shorter than a bag needs is asked to be completed', () => {
    const form = formOfSuggestion({ ...SUGGESTED, description: 'Viennoiseries.' });
    expect(formError({ ...form, acceptPromise: true, saleTime: '16:00' }, null)).toBe(
      'description',
    );
  });

  it('days are separate: switching one off leaves the others', () => {
    const form = formOfSuggestion(SUGGESTED);
    form.weekly.monday.enabled = false;
    expect(form.weekly.tuesday.enabled).toBe(true);
  });
});
