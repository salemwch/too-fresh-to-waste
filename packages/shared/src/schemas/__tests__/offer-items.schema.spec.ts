import {
  MAX_OFFER_ITEMS,
  OFFER_CATEGORY_IDS,
  OFFER_ITEM_IDS,
  categoriesOfItems,
  duplicateOfferItem,
  offerCategoriesOf,
} from '../../constants/offer.constants';
import {
  CreateOfferSchema,
  OfferItemSchema,
  OfferItemsSchema,
  UpdateOfferSchema,
} from '../offer.schemas';

describe('the items an offer holds', () => {
  it('are the canonical categories and "other", never a second list', () => {
    expect(OFFER_ITEM_IDS).toEqual([...OFFER_CATEGORY_IDS, 'other']);
  });

  it.each(OFFER_CATEGORY_IDS)('accepts the category item %s without a name', id => {
    expect(OfferItemSchema.safeParse({ id }).success).toBe(true);
  });

  it.each([
    [{ id: 'other' }, 'other without a name'],
    [{ id: 'other', name: ' a ' }, 'other with a name under 2 characters once trimmed'],
    [{ id: 'other', name: 'x'.repeat(61) }, 'other with a name over 60 characters'],
    [{ id: 'bakery', name: 'Croissants' }, 'a category item with a name'],
    [{ id: 'croissant' }, 'an id outside the list'],
    [{ id: 'Bakery' }, 'an id in another case'],
  ] as const)('refuses %j (%s)', (item, _why) => {
    expect(OfferItemSchema.safeParse(item).success).toBe(false);
  });

  it('keeps an other item name, trimmed', () => {
    expect(OfferItemSchema.parse({ id: 'other', name: '  Makroudh  ' })).toEqual({
      id: 'other',
      name: 'Makroudh',
    });
  });

  it('sets the categories from the items: each once, in order, never "other"', () => {
    expect(
      categoriesOfItems([
        { id: 'dessert' },
        { id: 'other' },
        { id: 'bakery' },
        { id: 'dessert' },
        { id: 'unknown' },
      ]),
    ).toEqual(['dessert', 'bakery']);
    expect(categoriesOfItems([])).toEqual([]);
    expect(categoriesOfItems([{ id: 'other' }])).toEqual([]);
  });

  it('saves the categories the items give, otherwise the ones sent, never an empty list over them', () => {
    expect(offerCategoriesOf([{ id: 'pizza' }], ['bakery'])).toEqual(['pizza']);
    expect(offerCategoriesOf([{ id: 'other' }], ['bakery'])).toEqual(['bakery']);
    expect(offerCategoriesOf(undefined, ['bakery'])).toEqual(['bakery']);
    expect(offerCategoriesOf([{ id: 'other' }], undefined)).toBeUndefined();
    expect(offerCategoriesOf(undefined, undefined)).toBeUndefined();
  });
});

describe('no item twice', () => {
  it.each([
    [[{ id: 'bakery' }, { id: 'bakery' }], 1, 'the same category'],
    [
      [{ id: 'pizza' }, { id: 'other', name: 'Makroudh' }, { id: 'other', name: ' makroudh ' }],
      2,
      'two other items with one name, trimmed, in any case',
    ],
    [[{ id: 'dessert' }, { id: 'pizza' }, { id: 'dessert' }], 2, 'a category again later'],
  ])('finds the repeat in %j (%s)', (items, index, _why) => {
    expect(duplicateOfferItem(items)).toBe(index);
    expect(OfferItemsSchema.safeParse(items).success).toBe(false);
  });

  it.each([
    [[{ id: 'bakery' }, { id: 'pizza' }]],
    [
      [
        { id: 'other', name: 'Makroudh' },
        { id: 'other', name: 'Bsissa' },
      ],
    ],
    // `other` with a name that spells a category is not that category.
    [[{ id: 'bakery' }, { id: 'other', name: 'bakery' }]],
  ])('accepts %j', items => {
    expect(duplicateOfferItem(items)).toBe(-1);
    expect(OfferItemsSchema.safeParse(items).success).toBe(true);
  });

  it('refuses a repeat in an offer body and in an update', () => {
    const twice = { items: [{ id: 'bakery' }, { id: 'bakery' }] };
    expect(UpdateOfferSchema.safeParse(twice).success).toBe(false);
    expect(UpdateOfferSchema.safeParse({ items: [{ id: 'bakery' }] }).success).toBe(true);
  });
});

describe('an offer body', () => {
  const body = {
    title: 'Panier du soir',
    description: 'Viennoiseries et pains du jour, a recuperer ce soir.',
    establishmentId: '507f1f77bcf86cd799439011',
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8 },
    totalQuantity: 5,
    availableFrom: '2026-12-03T17:00:00.000Z',
    availableUntil: '2026-12-03T19:00:00.000Z',
    pickupTimeSlots: [{ startTime: '18:00', endTime: '20:00' }],
  };

  it('needs no items, as before', () => {
    expect(CreateOfferSchema.safeParse(body).success).toBe(true);
  });

  it(`takes 1 to ${MAX_OFFER_ITEMS} items`, () => {
    // Each one different: `other` items with their own names.
    const many = Array.from({ length: MAX_OFFER_ITEMS + 1 }, (_, i) => ({
      id: 'other',
      name: `Item ${i}`,
    }));
    expect(CreateOfferSchema.safeParse({ ...body, items: [] }).success).toBe(false);
    expect(CreateOfferSchema.safeParse({ ...body, items: many.slice(1) }).success).toBe(true);
    expect(CreateOfferSchema.safeParse({ ...body, items: many }).success).toBe(false);
  });

  it('takes only canonical categories', () => {
    expect(CreateOfferSchema.safeParse({ ...body, categories: ['bakery'] }).success).toBe(true);
    expect(CreateOfferSchema.safeParse({ ...body, categories: ['viennoiserie'] }).success).toBe(
      false,
    );
  });

  it('is validated the same way on an update', () => {
    expect(UpdateOfferSchema.safeParse({ items: [{ id: 'other' }] }).success).toBe(false);
    expect(UpdateOfferSchema.safeParse({ categories: ['viennoiserie'] }).success).toBe(false);
    expect(UpdateOfferSchema.safeParse({ items: [{ id: 'pizza' }] }).success).toBe(true);
  });
});
