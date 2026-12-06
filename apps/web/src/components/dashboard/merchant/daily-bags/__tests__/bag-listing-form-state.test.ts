import type { BagListing, BagSuggestionListing } from '@/services/availability.service';

import { DYNAMIC_PRICING } from '@foodwaste/shared';

import {
  WEEKDAYS,
  bodyOf,
  dynamicLevelsOf,
  formError,
  formOf,
  formOfSuggestion,
  isUniformWeek,
  sameQuantityOf,
  weekTotal,
  withDayEnabled,
  withDiscount,
  withOriginalPrice,
  withSameQuantity,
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
  dynamicPricing: { enabled: false, deepestDiscount: 70 },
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

/**
 * Window F (owner, 2026-12-06): the price is an original value and a discount
 * chip, and the week one stepper for every selling day. The API still stores
 * the pair of prices, so a saved pair must come back as the chip it was made
 * with, or, when it matches none, exactly as stored.
 */
describe('the price: an original value and a discount chip', () => {
  const priced = (originalPrice: number, discountedPrice: number): BagListing => ({
    ...LISTING,
    pricing: { originalPrice, discountedPrice, discountPercentage: 0, currency: 'TND' },
    valuePromise: { originalPrice, acceptedAt: 'x' },
  });

  it.each([
    [20, 8, 60],
    [12, 4.8, 60],
    [10, 6, 40],
    [10, 1, 90],
  ])('a saved %d -> %d opens on the -%i% chip', (original, discounted, chip) => {
    expect(formOf(priced(original, discounted)).discountPercent).toBe(chip);
  });

  it('a saved pair that matches no chip opens with no chip and its price exactly as stored', () => {
    const form = formOf(priced(20, 7.5));
    expect(form.discountPercent).toBeNull();
    expect(form.discountedPrice).toBe('7.5');
    expect(bodyOf(form).pricing).toEqual({ originalPrice: 20, discountedPrice: 7.5 });
  });

  it('a saved pair sent back unchanged is the same pair, to the millime', () => {
    for (const [original, discounted] of [
      [20, 8],
      [12, 4.8],
      [7.777, 2.333],
      [20, 7.5],
    ] as const) {
      expect(bodyOf(formOf(priced(original, discounted))).pricing).toEqual({
        originalPrice: original,
        discountedPrice: discounted,
      });
    }
  });

  it('a new bag has no price and no chip until the merchant picks one', () => {
    const form = formOf(null);
    expect(form.discountPercent).toBeNull();
    expect([form.originalPrice, form.discountedPrice]).toEqual(['', '']);
    expect(
      formError(
        { ...valid(), originalPrice: '', discountedPrice: '', discountPercent: null },
        LISTING,
      ),
    ).toBe('prices');
  });

  it('a suggested offer opens on the chip its prices were made with', () => {
    const form = formOfSuggestion({
      name: 'Panier viennoiserie',
      description: 'Croissants et pains au chocolat du jour.',
      categories: [],
      pricing: { originalPrice: 30, discountedPrice: 12 },
      pickupWindow: { start: '17:00', end: '19:00' },
      quantity: 6,
    });
    expect(form.discountPercent).toBe(60);
  });

  it('picking a chip sets what the customer pays, to the millime', () => {
    const form = withDiscount(valid({ originalPrice: '12' }), 70);
    expect(form.discountPercent).toBe(70);
    expect(form.discountedPrice).toBe('3.600');
    expect(bodyOf(form).pricing).toEqual({ originalPrice: 12, discountedPrice: 3.6 });
  });

  it('picking a chip with no original value yet leaves the customer price empty', () => {
    const form = withDiscount(valid({ originalPrice: '' }), 50);
    expect(form.discountPercent).toBe(50);
    expect(form.discountedPrice).toBe('');
    expect(formError(form, LISTING)).toBe('prices');
  });

  it('a new original value keeps the chip and recomputes the customer price', () => {
    const form = withOriginalPrice(formOf(priced(20, 8)), '25,5');
    expect(form.discountPercent).toBe(60);
    expect(form.originalPrice).toBe('25,5');
    expect(form.discountedPrice).toBe('10.200');
  });

  it('the chip survives an original value cleared while it is retyped', () => {
    const cleared = withOriginalPrice(formOf(priced(20, 8)), '');
    expect(cleared.discountPercent).toBe(60);
    expect(cleared.discountedPrice).toBe('');
    expect(withOriginalPrice(cleared, '30').discountedPrice).toBe('12.000');
  });

  it('with no chip, a new original value keeps the stored customer price until a chip is picked', () => {
    const kept = withOriginalPrice(formOf(priced(20, 7.5)), '22');
    expect(kept.discountPercent).toBeNull();
    expect(kept.discountedPrice).toBe('7.5');
    expect(withDiscount(kept, 50).discountedPrice).toBe('11.000');
  });

  it('every chip gives a discount the form accepts, at any original value', () => {
    for (const chip of [40, 50, 60, 70, 80, 90]) {
      for (const original of ['0.5', '1', '7.777', '12', '99.999']) {
        const form = withDiscount(valid({ originalPrice: original }), chip);
        expect(formError(form, null)).not.toBe('discount');
      }
    }
  });
});

type Day = (typeof WEEKDAYS)[number];

describe('the week: one stepper for every selling day, or a number per day', () => {
  const weekOf = (days: Partial<Record<Day, [boolean, string]>> = {}) => {
    const form = formOf(null);
    for (const [day, [enabled, quantity]] of Object.entries(days) as [Day, [boolean, string]][]) {
      form.weekly[day] = { enabled, quantity };
    }
    return form.weekly;
  };
  const allDays = (pick: (day: Day) => [boolean, string]) =>
    weekOf(Object.fromEntries(WEEKDAYS.map(day => [day, pick(day)])));

  it("the stepper shows the first selling day's number", () => {
    expect(sameQuantityOf(weekOf({ monday: [false, '9'], tuesday: [true, '7'] }))).toBe('7');
  });

  it("with no selling day, the stepper shows Monday's number", () => {
    expect(sameQuantityOf(allDays(day => [false, day === 'monday' ? '4' : '2']))).toBe('4');
  });

  it('the same number goes to the selling days only; a day switched off keeps its own', () => {
    const weekly = withSameQuantity(weekOf({ sunday: [false, '3'], saturday: [true, '9'] }), '12');
    for (const day of WEEKDAYS) {
      expect(weekly[day].quantity).toBe(day === 'sunday' ? '3' : '12');
    }
    expect(weekly.sunday.enabled).toBe(false);
  });

  it('a day switched on while every day sells the same number takes that number', () => {
    const weekly = withDayEnabled(
      withSameQuantity(weekOf({ sunday: [false, '3'] }), '8'),
      'sunday',
      true,
      'same',
    );
    expect(weekly.sunday).toEqual({ enabled: true, quantity: '8' });
  });

  it('a day switched on in the per-day mode keeps its own number', () => {
    const weekly = withDayEnabled(weekOf({ sunday: [false, '3'] }), 'sunday', true, 'perDay');
    expect(weekly.sunday).toEqual({ enabled: true, quantity: '3' });
  });

  it('the first day switched on when none sells keeps its own number', () => {
    const none = allDays(day => [false, day === 'friday' ? '6' : '2']);
    expect(withDayEnabled(none, 'friday', true, 'same').friday).toEqual({
      enabled: true,
      quantity: '6',
    });
  });

  it('a day switched off keeps its number, to come back with it', () => {
    const weekly = withDayEnabled(weekOf({ friday: [true, '11'] }), 'friday', false, 'same');
    expect(weekly.friday).toEqual({ enabled: false, quantity: '11' });
  });

  it('a week is uniform when every selling day has one number; days switched off do not count', () => {
    expect(isUniformWeek(weekOf())).toBe(true);
    expect(isUniformWeek(weekOf({ sunday: [false, '1'] }))).toBe(true);
    expect(isUniformWeek(weekOf({ friday: [true, '8'] }))).toBe(false);
    expect(isUniformWeek(allDays(() => [false, '1']))).toBe(true);
  });

  it('counts the bags a week on the selling days, skipping numbers the form refuses', () => {
    expect(weekTotal(weekOf())).toBe(35);
    expect(weekTotal(weekOf({ sunday: [false, '9'], friday: [true, '8'] }))).toBe(33);
    expect(weekTotal(weekOf({ friday: [true, ''], saturday: [true, '1001'] }))).toBe(25);
  });

  it('nothing is changed in place: the week before a change stays as it was', () => {
    const before = weekOf();
    withSameQuantity(before, '9');
    withDayEnabled(before, 'monday', false, 'same');
    expect(before.monday).toEqual({ enabled: true, quantity: '5' });
  });
});

describe('dynamic pricing (owner, 2026-12-06)', () => {
  const OFF = { enabled: false, deepestDiscount: DYNAMIC_PRICING.defaultDeepestDiscount };

  it('a new bag, and one from a suggestion, start with it off at the suggested 70 %', () => {
    expect(formOf(null).dynamicPricing).toEqual(OFF);
    expect(DYNAMIC_PRICING.defaultDeepestDiscount).toBe(70);
    const suggested: BagSuggestionListing = {
      name: 'Panier du soir',
      description: 'Pains, viennoiseries et gâteaux du jour.',
      pricing: { originalPrice: 20, discountedPrice: 8 },
      pickupWindow: { start: '19:00', end: '21:00' },
      quantity: 4,
      categories: [],
    };
    expect(formOfSuggestion(suggested).dynamicPricing).toEqual(OFF);
  });

  it('a bag opens with its stored setting', () => {
    const listing = { ...LISTING, dynamicPricing: { enabled: true, deepestDiscount: 80 } };
    expect(formOf(listing).dynamicPricing).toEqual({ enabled: true, deepestDiscount: 80 });
  });

  it('the setting is sent on every save, on or off', () => {
    expect(bodyOf(valid()).dynamicPricing).toEqual(OFF);
    const on = valid({ dynamicPricing: { enabled: true, deepestDiscount: 90 } });
    expect(bodyOf(on).dynamicPricing).toEqual({ enabled: true, deepestDiscount: 90 });
  });

  it('the preview is the five levels the shared rule gives for the typed prices', () => {
    const result = dynamicLevelsOf(
      valid({ dynamicPricing: { enabled: true, deepestDiscount: 80 } }),
    );
    expect(result.ok && result.levels.map(level => [level.price, level.discountPercent])).toEqual([
      [8, 60],
      [7, 65],
      [6, 70],
      [5, 75],
      [4, 80],
    ]);
  });

  it('no price typed yet: the preview waits for one', () => {
    expect(dynamicLevelsOf(valid({ originalPrice: '' }))).toEqual({
      ok: false,
      reason: 'invalid_price',
    });
  });

  it('a deepest discount no deeper than the bag own is refused while on, kept while off', () => {
    const notDeeper = { deepestDiscount: 60 };
    expect(formError(valid({ dynamicPricing: { enabled: true, ...notDeeper } }), LISTING)).toBe(
      'dynamicPricing',
    );
    expect(formError(valid({ dynamicPricing: { enabled: false, ...notDeeper } }), LISTING)).toBe(
      null,
    );
    expect(dynamicLevelsOf(valid({ dynamicPricing: { enabled: true, ...notDeeper } }))).toEqual({
      ok: false,
      reason: 'deepest_not_deeper',
    });
  });

  it('a price the form refuses is said first, before the dynamic pricing', () => {
    const on = { dynamicPricing: { enabled: true, deepestDiscount: 60 } };
    expect(formError(valid({ ...on, originalPrice: '' }), LISTING)).toBe('prices');
  });
});
