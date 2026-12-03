import { validateSync } from 'class-validator';

import { HasDistinctOfferItems } from './has-distinct-offer-items.validator';

class Holder {
  @HasDistinctOfferItems()
  items: unknown;

  constructor(items: unknown) {
    this.items = items;
  }
}

/** The constraint the rule reported for `items`, or undefined when it let the value through. */
const refusalOf = (items: unknown): string | undefined =>
  validateSync(new Holder(items))[0]?.constraints?.['hasDistinctOfferItems'];

describe('HasDistinctOfferItems', () => {
  it.each<[string, unknown]>([
    ['the same category twice', [{ id: 'pizza' }, { id: 'pizza' }]],
    [
      'the same "other" item, in another case and with spaces',
      [
        { id: 'other', name: 'Makroudh' },
        { id: 'other', name: '  makroudh ' },
      ],
    ],
    ['a repeat after other items', [{ id: 'bakery' }, { id: 'pizza' }, { id: 'bakery' }]],
  ])('refuses %s with VALIDATION_FORMAT', (_label, items) => {
    expect(refusalOf(items)).toBe('VALIDATION_FORMAT');
  });

  it.each<[string, unknown]>([
    ['distinct categories', [{ id: 'bakery' }, { id: 'pizza' }]],
    [
      '"other" items with their own names',
      [
        { id: 'other', name: 'Makroudh' },
        { id: 'other', name: 'Bsissa' },
      ],
    ],
    ['one item', [{ id: 'other', name: 'Mlewi' }]],
    ['an empty list (left to the list size rule)', []],
  ])('accepts %s', (_label, items) => {
    expect(refusalOf(items)).toBeUndefined();
  });

  // Not a list of items: IsArray and each item's own rules answer those, so
  // this rule adds no second error, even when the ids repeat.
  it.each<[string, unknown]>([
    ['a value that is not a list', 'pizza'],
    ['a list holding something other than an object', ['pizza', 'pizza']],
    ['a list holding null', [null, null]],
    ['an item whose id is not text', [{ id: 3 }, { id: 3 }]],
    [
      'an item whose name is not text',
      [
        { id: 'other', name: 4 },
        { id: 'other', name: 4 },
      ],
    ],
    ['one bad item among repeats', [{ id: 'pizza' }, { id: 'pizza' }, 'pizza']],
  ])('leaves %s to the other rules', (_label, items) => {
    expect(refusalOf(items)).toBeUndefined();
  });

  it('a named item with no name given is still an item: its repeat is refused', () => {
    expect(refusalOf([{ id: 'other' }, { id: 'other' }])).toBe('VALIDATION_FORMAT');
  });
});
