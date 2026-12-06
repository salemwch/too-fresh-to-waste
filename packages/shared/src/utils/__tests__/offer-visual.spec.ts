import { EstablishmentType } from '../../enums/establishment.enum';
import { establishmentTypeIcon } from '../establishment-type-icons';
import { firstImageOf, offerVisual, toEstablishmentType } from '../offer-visual';

const OFFER_PHOTO = 'https://cdn/offer.jpg';
const SHOP_PHOTO = 'https://cdn/shop.jpg';

const shop = (fields: Record<string, unknown> = {}) => ({
  name: 'Boulangerie Amel',
  type: EstablishmentType.BAKERY,
  ...fields,
});

const cover = (type: EstablishmentType, name: string) => ({ kind: 'cover', type, name });

describe('offerVisual - the fallback order (DESIGN.md §13.18)', () => {
  // Both shapes a client holds: the card DTO (`image`) and a document (`images`).
  describe.each([
    [
      'a card (first photo as `image`)',
      (url?: string) => (url === undefined ? {} : { image: url }),
    ],
    ['a document (`images`)', (url?: string) => (url === undefined ? {} : { images: [url] })],
  ])('from %s', (_label, photo) => {
    it('shows the offer photo first, even when the shop has one', () => {
      expect(offerVisual(photo(OFFER_PHOTO), shop(photo(SHOP_PHOTO)))).toEqual({
        kind: 'photo',
        url: OFFER_PHOTO,
      });
    });

    it('shows the shop photo when the offer has none', () => {
      expect(offerVisual(photo(), shop(photo(SHOP_PHOTO)))).toEqual({
        kind: 'photo',
        url: SHOP_PHOTO,
      });
    });

    it('draws the cover from the shop type and name when neither has a photo', () => {
      expect(offerVisual(photo(), shop())).toEqual(
        cover(EstablishmentType.BAKERY, 'Boulangerie Amel'),
      );
    });

    it.each([
      ['an empty string', ''],
      ['blank spaces', '   '],
    ])('treats %s as no photo, on the offer and on the shop', (_l, empty) => {
      expect(offerVisual(photo(empty), shop(photo(empty)))).toEqual(
        cover(EstablishmentType.BAKERY, 'Boulangerie Amel'),
      );
    });
  });

  it('prefers the card `image` over `images` on the same object', () => {
    expect(offerVisual({ image: OFFER_PHOTO, images: ['https://cdn/other.jpg'] }, null)).toEqual({
      kind: 'photo',
      url: OFFER_PHOTO,
    });
  });

  it('reads `images` when the card `image` is empty', () => {
    expect(offerVisual({ image: '', images: [OFFER_PHOTO] }, null)).toEqual({
      kind: 'photo',
      url: OFFER_PHOTO,
    });
  });

  it.each([
    ['no offer', undefined],
    ['a null offer', null],
    ['an offer with null images', { images: null }],
    ['an offer whose images is not an array', { images: 'a.jpg' as unknown as string[] }],
    ['an offer whose first image is not a string', { images: [42] }],
  ])('falls to the shop with %s', (_l, offer) => {
    expect(offerVisual(offer, shop({ image: SHOP_PHOTO }))).toEqual({
      kind: 'photo',
      url: SHOP_PHOTO,
    });
  });

  it('takes the first image only: an empty first entry is not skipped for the second', () => {
    expect(offerVisual({ images: ['', OFFER_PHOTO] }, shop())).toEqual(
      cover(EstablishmentType.BAKERY, 'Boulangerie Amel'),
    );
  });

  describe('a missing or unpopulated shop', () => {
    it.each([
      ['an unpopulated id string', '64f0c0ffee0000000000abcd'],
      ['null (a populate whose shop was deleted)', null],
      ['undefined', undefined],
    ])('draws an unnamed `other` cover for %s', (_l, establishment) => {
      expect(offerVisual({}, establishment)).toEqual(cover(EstablishmentType.OTHER, ''));
    });

    it('still shows the offer photo when the shop is a bare id', () => {
      expect(offerVisual({ image: OFFER_PHOTO }, 'id-only')).toEqual({
        kind: 'photo',
        url: OFFER_PHOTO,
      });
    });
  });

  describe('the cover fields', () => {
    it('names a type this build does not know `other`', () => {
      expect(offerVisual({}, shop({ type: 'space_station' }))).toEqual(
        cover(EstablishmentType.OTHER, 'Boulangerie Amel'),
      );
    });

    it.each([
      ['no type', undefined],
      ['a null type', null],
      ['a type that is not a string', 7],
    ])('names %s `other`', (_l, type) => {
      expect(offerVisual({}, shop({ type }))).toMatchObject({ type: EstablishmentType.OTHER });
    });

    it('trims the shop name, and an absent or non-string one is empty', () => {
      expect(offerVisual({}, shop({ name: '  Café El Medina ' }))).toMatchObject({
        name: 'Café El Medina',
      });
      expect(offerVisual({}, shop({ name: undefined }))).toMatchObject({ name: '' });
      expect(offerVisual({}, shop({ name: null }))).toMatchObject({ name: '' });
    });

    it('keeps an Arabic name as written', () => {
      expect(offerVisual({}, shop({ name: 'مخبزة أمل' }))).toMatchObject({ name: 'مخبزة أمل' });
    });
  });

  describe('a photo that failed to load', () => {
    it('falls from a broken offer photo to the shop photo', () => {
      expect(
        offerVisual({ image: OFFER_PHOTO }, shop({ image: SHOP_PHOTO }), [OFFER_PHOTO]),
      ).toEqual({
        kind: 'photo',
        url: SHOP_PHOTO,
      });
    });

    it('falls to the cover when the only photo is broken', () => {
      expect(offerVisual({ image: OFFER_PHOTO }, shop(), [OFFER_PHOTO])).toEqual(
        cover(EstablishmentType.BAKERY, 'Boulangerie Amel'),
      );
    });

    it('falls to the cover when both photos are broken', () => {
      expect(
        offerVisual({ image: OFFER_PHOTO }, shop({ image: SHOP_PHOTO }), [OFFER_PHOTO, SHOP_PHOTO]),
      ).toEqual(cover(EstablishmentType.BAKERY, 'Boulangerie Amel'));
    });

    it('ignores a failure of some other URL', () => {
      expect(offerVisual({ image: OFFER_PHOTO }, shop(), ['https://cdn/elsewhere.jpg'])).toEqual({
        kind: 'photo',
        url: OFFER_PHOTO,
      });
    });
  });
});

describe('firstImageOf', () => {
  it.each([
    [['https://a', 'https://b'], 'https://a'],
    [[], undefined],
    [[''], undefined],
    [[null], undefined],
    [null, undefined],
    [undefined, undefined],
    ['https://a', undefined],
  ])('%j -> %j', (images, expected) => {
    expect(firstImageOf(images)).toBe(expected);
  });
});

describe('toEstablishmentType', () => {
  it.each(Object.values(EstablishmentType))('keeps %s', type => {
    expect(toEstablishmentType(type)).toBe(type);
  });

  it.each([['constructor'], ['toString'], ['BAKERY'], [''], [undefined], [{}]])(
    'names %j other',
    value => {
      expect(toEstablishmentType(value)).toBe(EstablishmentType.OTHER);
    },
  );
});

describe('establishmentTypeIcon - one line icon per shop type', () => {
  // Every member of the enum, read at run time: a type added later fails here
  // (and fails to compile in establishment-type-icons.ts) until it is drawn.
  it.each(Object.values(EstablishmentType))('draws %s', type => {
    const paths = establishmentTypeIcon(type);
    expect(paths.length).toBeGreaterThan(0);
    for (const d of paths) {
      // Path data on the 24 x 24 viewBox: starts with a move, only path commands and numbers.
      expect(d).toMatch(/^M[\d.\s,\-MmLlHhVvCcSsQqTtAaZz]+$/);
    }
  });

  it('draws the six approved types with the preview paths (owner, 2026-12-06)', () => {
    expect(establishmentTypeIcon(EstablishmentType.RESTAURANT)).toEqual([
      'M6 3v6a2 2 0 0 0 4 0V3M8 3v18',
      'M17 21V3c-2.5 1.5-3 5-3 8h3',
    ]);
    expect(establishmentTypeIcon(EstablishmentType.BAKERY)[0]).toBe(
      'M4 13a8 5.5 0 0 1 16 0v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1z',
    );
  });

  it.each([
    [EstablishmentType.BUFFET_RESTAURANT, EstablishmentType.RESTAURANT],
    [EstablishmentType.SUSHI_RESTAURANT, EstablishmentType.RESTAURANT],
    [EstablishmentType.TAKEAWAY, EstablishmentType.RESTAURANT],
    [EstablishmentType.FAST_FOOD, EstablishmentType.RESTAURANT],
    [EstablishmentType.SUPERMARKET, EstablishmentType.GROCERY_STORE],
    [EstablishmentType.WHOLESALER, EstablishmentType.GROCERY_STORE],
  ])('draws %s like %s', (type, like) => {
    expect(establishmentTypeIcon(type)).toBe(establishmentTypeIcon(like));
  });

  it('draws the shop types that differ differently', () => {
    const distinct = [
      EstablishmentType.RESTAURANT,
      EstablishmentType.BAKERY,
      EstablishmentType.PASTRY_SHOP,
      EstablishmentType.CAFE,
      EstablishmentType.HOTEL,
      EstablishmentType.FRUIT_VEGETABLES,
      EstablishmentType.GROCERY_STORE,
      EstablishmentType.BUTCHER_SHOP,
      EstablishmentType.BEVERAGE_SHOP,
      EstablishmentType.PET_STORE,
      EstablishmentType.FLOWER_PLANT,
      EstablishmentType.OTHER,
    ].map(type => establishmentTypeIcon(type).join(' '));
    expect(new Set(distinct).size).toBe(distinct.length);
  });
});
