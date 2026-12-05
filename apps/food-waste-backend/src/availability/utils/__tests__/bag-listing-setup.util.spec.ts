import {
  BAG_LISTING_SETUP_PARTS,
  WEEKDAYS,
  missingSetup,
  saleBeforePickupEnds,
  type BagListingSetup,
} from '../bag-listing-setup.util';

const WEEK = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: true, quantity: 8 }]));

const COMPLETE: BagListingSetup = {
  name: 'Panier du soir',
  description: 'Viennoiseries et pains invendus de la journee.',
  pricing: { originalPrice: 20 },
  valuePromise: { originalPrice: 20 },
  pickupWindow: { start: '19:00', end: '21:00' },
  saleTime: '18:30',
  weekly: WEEK,
};

describe('missingSetup', () => {
  it('a complete listing misses nothing', () => {
    expect(missingSetup(COMPLETE)).toEqual([]);
  });

  it('an empty listing misses every part, in form order', () => {
    expect(missingSetup({})).toEqual([...BAG_LISTING_SETUP_PARTS]);
  });

  it.each<[string, BagListingSetup, string[]]>([
    ['a blank name', { name: '   ' }, ['name']],
    ['a name that is not text', { name: 42 }, ['name']],
    ['no description', { description: undefined }, ['description']],
    ['a price stored as text', { pricing: { originalPrice: '20' } }, ['pricing', 'valuePromise']],
    ['a null pricing', { pricing: null }, ['pricing', 'valuePromise']],
    ['a promise for another price', { valuePromise: { originalPrice: 15 } }, ['valuePromise']],
    ['no promise', { valuePromise: null }, ['valuePromise']],
    ['a pickup with no end', { pickupWindow: { start: '19:00' } }, ['pickupWindow']],
    ['no sale time', { saleTime: '' }, ['saleTime']],
    ['a week with a day missing', { weekly: { ...WEEK, sunday: undefined } }, ['weekly']],
    ['a week with a null day', { weekly: { ...WEEK, monday: null } }, ['weekly']],
    ['no week', { weekly: null }, ['weekly']],
  ])('%s', (_label, change, missing) => {
    expect(missingSetup({ ...COMPLETE, ...change })).toEqual(missing);
  });

  it('a week with every day switched off is complete: off is an answer', () => {
    const off = Object.fromEntries(WEEKDAYS.map(day => [day, { enabled: false, quantity: 1 }]));

    expect(missingSetup({ ...COMPLETE, weekly: off })).toEqual([]);
  });
});

describe('saleBeforePickupEnds', () => {
  it.each<[string, { start: string; end: string }, boolean]>([
    ['18:30', { start: '19:00', end: '21:00' }, true],
    ['20:59', { start: '19:00', end: '21:00' }, true],
    ['21:00', { start: '19:00', end: '21:00' }, false],
    ['21:01', { start: '19:00', end: '21:00' }, false],
    ['23:59', { start: '22:00', end: '00:00' }, true],
    ['00:00', { start: '22:00', end: '00:00' }, true],
    ['00:00', { start: '00:00', end: '00:30' }, true],
  ])('a sale at %s with pickup %o: %s', (sale, window, before) => {
    expect(saleBeforePickupEnds(sale, window)).toBe(before);
  });
});
