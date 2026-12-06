import { OFFER_DISCOUNT_PERCENT } from '@foodwaste/shared';

import { DISCOUNT_CHIPS, chipOf, customerPays } from '../offer-price';

/**
 * The price block of both offer forms (window F): an original value, a
 * discount picked from the chips, and what the customer pays, to the millime
 * as the manual offer has always sent it (`toFixed(3)`).
 */

describe('the discount chips', () => {
  it('run from the lowest to the highest discount an offer may give, ten points apart', () => {
    expect(DISCOUNT_CHIPS).toEqual([40, 50, 60, 70, 80, 90]);
    expect(DISCOUNT_CHIPS[0]).toBe(OFFER_DISCOUNT_PERCENT.min);
    expect(DISCOUNT_CHIPS.at(-1)).toBe(OFFER_DISCOUNT_PERCENT.max);
  });
});

describe('customerPays', () => {
  it.each([
    [12, 60, 4.8],
    [20, 60, 8],
    [10, 50, 5],
    [12.5, 40, 7.5],
    [0.999, 90, 0.1],
    [33.333, 70, 10],
  ])('%d TND at -%i% is %d TND', (original, percent, paid) => {
    expect(customerPays(original, percent)).toBe(paid);
  });

  it('keeps three decimals, the millime, and no more', () => {
    // 7.777 x 0.3 = 2.3331: the fourth decimal is dropped.
    expect(customerPays(7.777, 70)).toBe(2.333);
    // 1.235 x 0.5 = 0.6175 in binary is 0.61749...: toFixed rounds it down, as the form always did.
    expect(customerPays(1.235, 50)).toBe(Number.parseFloat((1.235 * 0.5).toFixed(3)));
  });
});

describe('chipOf: the chip a stored pair of prices was made with', () => {
  it.each([
    [20, 8, 60],
    [12, 4.8, 60],
    [30, 12, 60],
    [10, 6, 40],
    [10, 1, 90],
    [7.777, 2.333, 70],
  ])('%d -> %d is -%i%', (original, discounted, chip) => {
    expect(chipOf(original, discounted)).toBe(chip);
  });

  it.each([
    [20, 7.5],
    [12, 4.79],
    [12, 4.801],
    [10, 6.5],
    [10, 0.5],
  ])('%d -> %d matches no chip, to the millime', (original, discounted) => {
    expect(chipOf(original, discounted)).toBeNull();
  });

  it.each([
    [null, 8],
    [20, null],
    [null, null],
    [0, 0],
    [-10, -4],
  ])('no usable pair (%j, %j) has no chip', (original, discounted) => {
    expect(chipOf(original, discounted)).toBeNull();
  });
});
