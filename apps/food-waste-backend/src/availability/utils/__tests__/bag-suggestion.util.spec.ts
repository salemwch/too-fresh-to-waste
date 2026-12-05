import { DateTime } from 'luxon';

import {
  BAG_SUGGESTION_KEY,
  BAG_SUGGESTION_MIN_DAYS,
  bagSuggestionKey,
  bagSuggestionsOf,
  currentRun,
  lookbackStart,
  pickupWindowOf,
  type HandOffer,
} from '../bag-suggestion.util';

const TODAY = '2026-12-02';
const at = (hhmm: string, date = TODAY): Date =>
  DateTime.fromISO(`${date}T${hhmm}`, { zone: 'Africa/Tunis' }).toJSDate();
const daysAgo = (n: number): string =>
  DateTime.fromISO(TODAY).minus({ days: n }).toFormat('yyyy-MM-dd');
const NOW = at('15:00');

let id = 0;
const offer = (date: string, extra: Partial<HandOffer> = {}): HandOffer => ({
  _id: `offer-${(id += 1)}`,
  title: 'Panier viennoiseries',
  description: 'Croissants et pains au chocolat du jour, invendus du matin.',
  items: [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }],
  categories: ['bakery'],
  pricing: { originalPrice: 20, discountedPrice: 8 },
  totalQuantity: 6,
  pickupTimeSlots: [{ startTime: '19:00', endTime: '21:00' }],
  availableFrom: at('17:00', date),
  ...extra,
});
const run = (days: number[], extra: Partial<HandOffer> = {}): HandOffer[] =>
  days.map(n => offer(daysAgo(n), extra));
const none = { now: NOW, coveredNames: new Set<string>(), dismissed: new Set<string>() };

describe('bagSuggestionKey: what "the same offer" is', () => {
  const key = (title: string, items: HandOffer['items']) => bagSuggestionKey({ title, items });

  it('is 24 hex characters, and the key pattern holds it whole', () => {
    const k = key('Panier', []);
    expect(k).toMatch(BAG_SUGGESTION_KEY);
    expect(BAG_SUGGESTION_KEY.test(`x${k}`)).toBe(false);
    expect(BAG_SUGGESTION_KEY.test(`${k}x`)).toBe(false);
  });

  it('ignores case and spacing of the title and of an `other` item, and item order', () => {
    expect(
      key('  panier   DU soir ', [{ id: 'other', name: ' Croissants' }, { id: 'bakery' }]),
    ).toBe(key('Panier du soir', [{ id: 'bakery' }, { id: 'other', name: 'croissants' }]));
  });

  it('another title, another item, or another `other` name is another offer', () => {
    const base = key('Panier', [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }]);
    expect(key('Panier 2', [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }])).not.toBe(base);
    expect(key('Panier', [{ id: 'bakery' }])).not.toBe(base);
    expect(key('Panier', [{ id: 'bakery' }, { id: 'other', name: 'Brioches' }])).not.toBe(base);
  });

  it('an `other` item is not the category of the same name', () => {
    expect(key('Panier', [{ id: 'other', name: 'bakery' }])).not.toBe(
      key('Panier', [{ id: 'bakery' }]),
    );
  });

  it('a title split differently is another offer', () => {
    expect(key('Panier', [{ id: 'bakery' }])).not.toBe(key('Panier bakery', []));
  });

  it('spaces inside a name still separate words', () => {
    expect(key('Pa nier', [])).not.toBe(key('Panier', []));
    expect(key('Panier', [{ id: 'other', name: 'pain complet' }])).not.toBe(
      key('Panier', [{ id: 'other', name: 'paincomplet' }]),
    );
  });

  it('items stay apart: two items are not one item named like both', () => {
    expect(
      key('Panier', [
        { id: 'other', name: 'x' },
        { id: 'other', name: 'y' },
      ]),
    ).not.toBe(key('Panier', [{ id: 'other', name: 'xother:y' }]));
  });

  it('no items is a key of its own', () => {
    expect(key('Panier', undefined)).toBe(key('Panier', []));
  });
});

describe('currentRun', () => {
  it.each<[string, string[], string[]]>([
    ['ending today', [daysAgo(2), daysAgo(1), daysAgo(0)], [daysAgo(2), daysAgo(1), daysAgo(0)]],
    [
      'ending yesterday',
      [daysAgo(3), daysAgo(2), daysAgo(1)],
      [daysAgo(3), daysAgo(2), daysAgo(1)],
    ],
    ['ending the day before', [daysAgo(4), daysAgo(3), daysAgo(2)], []],
    ['broken by a missing day', [daysAgo(3), daysAgo(1), daysAgo(0)], [daysAgo(1), daysAgo(0)]],
    ['with repeats', [daysAgo(0), daysAgo(0), daysAgo(1)], [daysAgo(1), daysAgo(0)]],
    ['empty', [], []],
  ])('%s', (_what, dates, expected) => {
    expect(currentRun(dates, TODAY)).toEqual(expected);
  });
});

describe('lookbackStart', () => {
  it('is midnight in Tunis, 14 days before today', () => {
    expect(lookbackStart(NOW)).toEqual(at('00:00', daysAgo(14)));
  });
});

describe('pickupWindowOf', () => {
  it('spans the earliest start and the latest end, whatever the slot order', () => {
    expect(
      pickupWindowOf([
        { startTime: '20:00', endTime: '21:30' },
        { startTime: '18:30', endTime: '19:00' },
        { startTime: '19:00', endTime: '20:00' },
      ]),
    ).toEqual({ start: '18:30', end: '21:30' });
  });

  it('an end of 00:00 is midnight, after every other end', () => {
    expect(
      pickupWindowOf([
        { startTime: '22:00', endTime: '00:00' },
        { startTime: '21:00', endTime: '22:00' },
      ]),
    ).toEqual({ start: '21:00', end: '00:00' });
  });

  it('minutes count within the hour', () => {
    expect(
      pickupWindowOf([
        { startTime: '19:45', endTime: '20:10' },
        { startTime: '19:15', endTime: '20:50' },
      ]),
    ).toEqual({ start: '19:15', end: '20:50' });
  });

  it('writes H:mm as HH:mm', () => {
    expect(pickupWindowOf([{ startTime: '9:00', endTime: '9:45' }])).toEqual({
      start: '09:00',
      end: '09:45',
    });
  });

  it('refuses an offer with no slot', () => {
    expect(() => pickupWindowOf([])).toThrow(RangeError);
  });
});

describe('bagSuggestionsOf', () => {
  it(`needs ${BAG_SUGGESTION_MIN_DAYS} days in a row`, () => {
    expect(bagSuggestionsOf(run([1, 0]), none)).toEqual([]);
    expect(bagSuggestionsOf(run([2, 1, 0]), none)).toHaveLength(1);
  });

  it('a day after today does not count, nor make the latest offer', () => {
    const offers = [...run([2, 1]), offer(daysAgo(-1), { totalQuantity: 99 })];
    expect(bagSuggestionsOf(offers, none)).toEqual([]);

    const [suggestion] = bagSuggestionsOf(
      [...run([2, 1, 0]), offer(daysAgo(-1), { totalQuantity: 99 })],
      none,
    );
    expect(suggestion?.listing.quantity).toBe(6);
  });

  it('is filled from the latest offer, whatever the read order', () => {
    const latest = offer(daysAgo(0), {
      totalQuantity: 9,
      pricing: { originalPrice: 30, discountedPrice: 12 },
    });
    const [suggestion] = bagSuggestionsOf([offer(daysAgo(1)), latest, offer(daysAgo(2))], none);

    expect(suggestion?.offerId).toBe(latest._id);
    expect(suggestion?.listing.quantity).toBe(9);
    expect(suggestion?.listing.pricing).toEqual({ originalPrice: 30, discountedPrice: 12 });
  });

  it('keeps only canonical categories, and the items as the offer has them', () => {
    const [suggestion] = bagSuggestionsOf(
      run([2, 1, 0], {
        categories: ['bakery', 'retired'],
        items: [{ id: 'bakery' }, { id: 'other', name: 'Croissants' }],
      }),
      none,
    );
    expect(suggestion?.listing.categories).toEqual(['bakery']);
    expect(suggestion?.items).toEqual([{ id: 'bakery' }, { id: 'other', name: 'Croissants' }]);
  });

  it('an offer with no items or categories suggests none of either', () => {
    const [suggestion] = bagSuggestionsOf(
      run([2, 1, 0], { items: undefined, categories: undefined }),
      none,
    );
    expect(suggestion?.items).toEqual([]);
    expect(suggestion?.listing.categories).toEqual([]);
  });

  it('an active bag of the same name, or a "Not now", leaves it out', () => {
    const offers = run([2, 1, 0]);
    const key = bagSuggestionKey(offers[0] as HandOffer);
    expect(
      bagSuggestionsOf(offers, { ...none, coveredNames: new Set(['panier viennoiseries']) }),
    ).toEqual([]);
    expect(bagSuggestionsOf(offers, { ...none, dismissed: new Set([key]) })).toEqual([]);
    expect(bagSuggestionsOf(offers, { ...none, dismissed: new Set(['other']) })).toHaveLength(1);
  });

  it('several suggestions come most recent first', () => {
    const morning = run([3, 2, 1], { title: 'Panier du matin' });
    const evening = run([2, 1, 0]);
    const names = bagSuggestionsOf([...morning, ...evening], none).map(s => s.listing.name);
    expect(names).toEqual(['Panier viennoiseries', 'Panier du matin']);
    const reversed = bagSuggestionsOf([...evening, ...morning], none).map(s => s.listing.name);
    expect(reversed).toEqual(['Panier viennoiseries', 'Panier du matin']);
  });
});
