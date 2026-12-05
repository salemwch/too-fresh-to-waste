import {
  OFFER_DISCOUNT_PERCENT,
  discountPercentOf,
  isOfferDiscountAllowed,
} from '../offer-discount';

describe('the offer discount rule', () => {
  it('is 40 to 90 %, both ends included', () => {
    expect(OFFER_DISCOUNT_PERCENT).toEqual({ min: 40, max: 90 });
  });

  it.each([
    [100, 60, 40],
    [100, 10, 90],
    [20, 8, 60],
    // Rounded half up: 39.5 % is 40, 90.49 % is 90, 90.5 % is 91, 39.49 % is 39.
    [100, 60.5, 40],
    [1000, 95.1, 90],
    [10000, 950, 91],
    [10000, 6051, 39],
  ])('%d before, %d after: %d %%', (original, discounted, percent) => {
    expect(discountPercentOf(original, discounted)).toBe(percent);
  });

  it.each([
    [39, false],
    [40, true],
    [65, true],
    [90, true],
    [91, false],
  ])('%d %% allowed: %s', (percent, allowed) => {
    expect(isOfferDiscountAllowed(percent)).toBe(allowed);
  });
});
