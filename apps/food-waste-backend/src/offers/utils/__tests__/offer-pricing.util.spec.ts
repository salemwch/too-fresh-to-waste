import { Currency } from '../../schemas/offer.schema';
import { validatedOfferPricing, type OfferPricing } from '../offer-pricing.util';

/** The code a refused pricing threw, with its params. */
function refusal(pricing: Partial<OfferPricing>): unknown {
  try {
    validatedOfferPricing(pricing);
  } catch (error) {
    const e = error as { getStatus: () => number; getResponse: () => Record<string, unknown> };
    const params = (e.getResponse()['params'] ?? {}) as Record<string, unknown>;
    return { status: e.getStatus(), code: e.getResponse()['code'], ...params };
  }
  throw new Error('the pricing was accepted');
}

describe('validatedOfferPricing: the rule every offer and Surprise Bag obeys', () => {
  it.each([
    [100, 60, 40],
    [100, 10, 90],
    [20, 8, 60],
    // The rounded percent is judged: 39.5 % is 40, 90.49 % is 90.
    [100, 60.5, 40],
    [1000, 95.1, 90],
  ])('%d before, %d after: a %d %% discount is accepted', (originalPrice, discountedPrice, pct) => {
    expect(validatedOfferPricing({ originalPrice, discountedPrice })).toEqual({
      originalPrice,
      discountedPrice,
      discountPercentage: pct,
      currency: Currency.TND,
    });
  });

  it.each([
    [100, 61, 39],
    [100, 9, 91],
    // 39.49 % is 39, 90.5 % is 91.
    [10000, 6051, 39],
    [10000, 950, 91],
  ])(
    '%d before, %d after: a %d %% discount is refused, naming it',
    (originalPrice, discountedPrice, discount) => {
      expect(refusal({ originalPrice, discountedPrice })).toEqual({
        status: 400,
        code: 'OFFER_DISCOUNT_OUT_OF_RANGE',
        discount,
      });
    },
  );

  it.each([
    ['equal prices', 10, 10],
    ['a discounted price above the original', 10, 12],
  ])('%s are refused', (_label, originalPrice, discountedPrice) => {
    expect(refusal({ originalPrice, discountedPrice })).toEqual({
      status: 400,
      code: 'OFFER_PRICE_ORDER',
    });
  });

  it.each([
    ['no original price', { discountedPrice: 5 }],
    ['no discounted price', { originalPrice: 10 }],
    ['a zero original price', { originalPrice: 0, discountedPrice: 5 }],
    ['nothing', {}],
  ])('%s is refused', (_label, pricing) => {
    expect(refusal(pricing)).toEqual({ status: 400, code: 'OFFER_PRICES_REQUIRED' });
  });

  it('computes the discount and fixes the currency whatever the client sent', () => {
    const sent = {
      originalPrice: 20,
      discountedPrice: 8,
      discountPercentage: 5,
      currency: 'EUR' as Currency,
    };

    expect(validatedOfferPricing(sent)).toMatchObject({
      discountPercentage: 60,
      currency: Currency.TND,
    });
  });
});
