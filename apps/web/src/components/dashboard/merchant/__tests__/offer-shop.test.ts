import { myEstablishment } from '@/test-support/my-establishment-fixtures';

import { offerShop } from '../offer-shop';

/**
 * Which of the merchant's own shops an offer's image box reads (§13.18).
 * `my-offers` names the shop but sends no id, so a wrong guess would show one
 * shop's photo on another shop's offer: when nothing settles it, the box gets
 * the offer's shop name alone and draws the cover.
 */

const A = myEstablishment({ _id: 'shop-a', name: 'Boulangerie A', images: ['https://x/a.webp'] });
const B = myEstablishment({ _id: 'shop-b', name: 'Pâtisserie B', images: ['https://x/b.webp'] });
const B_TWIN = myEstablishment({ _id: 'shop-b2', name: 'Pâtisserie B' });

describe('offerShop', () => {
  it('by id when the offer sends one (the shortcuts)', () => {
    expect(offerShop({ id: 'shop-b', name: 'Pâtisserie B' }, [A, B], null)).toBe(B);
  });

  it("an id that is not one of the merchant's shops: the name alone, never another shop", () => {
    expect(offerShop({ id: 'gone', name: 'Old shop' }, [A, B], 'shop-a')).toEqual({
      name: 'Old shop',
    });
  });

  it('no id: the shop picked in the switcher, whose offers alone are listed', () => {
    expect(offerShop({ name: 'Boulangerie A' }, [A, B], 'shop-b')).toBe(B);
  });

  it('no id and nothing picked ("all"): the only shop', () => {
    expect(offerShop({ name: 'Renamed' }, [A], null)).toBe(A);
    expect(offerShop({ name: 'Renamed' }, [A], 'all')).toBe(A);
  });

  it('no id, several shops, nothing picked: the one shop of that name', () => {
    expect(offerShop({ name: 'Pâtisserie B' }, [A, B], null)).toBe(B);
    expect(offerShop({ name: 'Pâtisserie B' }, [A, B], 'all')).toBe(B);
  });

  it('two shops of one name: the name alone, so no shop lends the other its photo', () => {
    expect(offerShop({ name: 'Pâtisserie B' }, [A, B, B_TWIN], null)).toEqual({
      name: 'Pâtisserie B',
    });
  });

  it('a picked id no longer among the shops falls to the name', () => {
    expect(offerShop({ name: 'Boulangerie A' }, [A, B], 'gone')).toBe(A);
  });

  it('shops not loaded yet (none): the name alone', () => {
    expect(offerShop({ name: 'Boulangerie A' }, [], null)).toEqual({ name: 'Boulangerie A' });
  });
});
