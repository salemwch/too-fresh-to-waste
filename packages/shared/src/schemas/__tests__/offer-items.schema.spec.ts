import {
  MAX_OFFER_ITEMS,
  OFFER_CATEGORY_IDS,
  OFFER_ITEM_IDS,
  categoriesOfItems,
} from '../../constants/offer.constants';
import { CreateOfferSchema, OfferItemSchema, UpdateOfferSchema } from '../offer.schemas';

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
    const many = Array.from({ length: MAX_OFFER_ITEMS + 1 }, () => ({ id: 'bakery' }));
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
