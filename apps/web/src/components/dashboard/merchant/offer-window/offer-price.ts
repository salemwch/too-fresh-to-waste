import { OFFER_DISCOUNT_PERCENT } from '@foodwaste/shared';

/** Ten points between two chips: -40, -50 ... -90 %. */
const CHIP_STEP = 10;

/**
 * The discounts the price block offers, one chip each, from the lowest to the
 * highest an offer may give (`OFFER_DISCOUNT_PERCENT`, the API's rule).
 */
export const DISCOUNT_CHIPS: readonly number[] = Object.freeze(
  Array.from(
    { length: (OFFER_DISCOUNT_PERCENT.max - OFFER_DISCOUNT_PERCENT.min) / CHIP_STEP + 1 },
    (_, index) => OFFER_DISCOUNT_PERCENT.min + index * CHIP_STEP,
  ),
);

/**
 * What the customer pays for `original` at `percent` off, in TND to the
 * millime: the manual offer's arithmetic since it was written, kept as is so
 * an offer and a Surprise Bag at the same price and chip send the same number.
 */
export function customerPays(original: number, percent: number): number {
  return Number.parseFloat((original * (1 - percent / 100)).toFixed(3));
}

/**
 * The chip a stored pair of prices was made with, compared to the millime;
 * null when no chip gives `discounted` from `original` (a price typed before
 * the chips, or one the API stored another way) or the pair is not a price.
 */
export function chipOf(original: number | null, discounted: number | null): number | null {
  if (original === null || discounted === null || original <= 0 || discounted <= 0) return null;
  const stored = discounted.toFixed(3);
  return DISCOUNT_CHIPS.find(chip => customerPays(original, chip).toFixed(3) === stored) ?? null;
}
