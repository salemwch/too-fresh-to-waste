/**
 * The discount every offer and every Surprise Bag must give: from 40 to 90 %
 * of the original price, both ends included, judged on the rounded percent
 * (`discountPercentOf`). One rule: the backend refuses a price outside it
 * (`validatedOfferPricing`) and stores the percent computed here, and a
 * client that checks a price before sending it reads the same numbers.
 */
export const OFFER_DISCOUNT_PERCENT = Object.freeze({ min: 40, max: 90 } as const);

/**
 * The discount from `originalPrice` to `discountedPrice`, in whole percent,
 * rounded half up (`Math.round`): 39.5 % is 40, 90.49 % is 90. The caller
 * passes an original price above zero.
 */
export function discountPercentOf(originalPrice: number, discountedPrice: number): number {
  return Math.round(((originalPrice - discountedPrice) / originalPrice) * 100);
}

/** Whether a discount in whole percent (`discountPercentOf`) is one an offer may give. */
export function isOfferDiscountAllowed(percent: number): boolean {
  return percent >= OFFER_DISCOUNT_PERCENT.min && percent <= OFFER_DISCOUNT_PERCENT.max;
}
