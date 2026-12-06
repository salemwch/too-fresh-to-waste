import { isBelowDayStart } from '@foodwaste/shared';

/**
 * What every card pipeline projects beside `pricing` so a card can say
 * "Price reduced" (`isPriceReduced`). `price-reduced-projection.spec.ts` fails
 * on a `$project` that keeps `pricing: 1` without it.
 */
export const PRICE_REDUCED_PROJECTION = Object.freeze({ 'dynamicPricing.startPrice': 1 } as const);

/** The fields `isPriceReduced` reads; a lean card row may lack any of them. */
export interface PriceReducedInput {
  pricing?: { discountedPrice?: number } | null | undefined;
  dynamicPricing?: { startPrice?: number } | null | undefined;
}

/**
 * Whether a card shows "Price reduced" (owner, 2026-12-06): only an offer with
 * dynamic pricing whose current price is below the price its day started at.
 * Never a permanent "Dynamic price" label, and the card keeps its two prices.
 */
export function isPriceReduced(offer: PriceReducedInput): boolean {
  const now = offer.pricing?.discountedPrice;
  return typeof now === 'number' && isBelowDayStart(now, offer.dynamicPricing?.startPrice);
}
