import { isBelowDayStart, OfferStatus } from '@foodwaste/shared';

/**
 * What every card pipeline projects beside `pricing` so a card can say
 * "Price reduced" (`isPriceReduced`). `price-reduced-projection.spec.ts` fails
 * on a `$project` that keeps `pricing: 1` without it.
 */
export const PRICE_REDUCED_PROJECTION = Object.freeze({
  status: 1,
  'dynamicPricing.startPrice': 1,
  'dynamicPricing.stoppedAt': 1,
} as const);

/** The fields `isPriceReduced` reads; a lean card row may lack any of them. */
export interface PriceReducedInput {
  status?: string | undefined;
  pricing?: { discountedPrice?: number } | null | undefined;
  dynamicPricing?: { startPrice?: number; stoppedAt?: Date | null } | null | undefined;
}

/**
 * Whether a card shows "Price reduced" (owner, 2026-12-06): only an offer on
 * sale whose dynamic pricing lowered its price below the price its day started
 * at. Not once the shop set a price by hand (`stoppedAt`: the sweep did not
 * lower it), nor on an offer no longer on sale (sold out, ended, paused).
 * Never a permanent "Dynamic price" label, and the card keeps its two prices.
 */
export function isPriceReduced(offer: PriceReducedInput): boolean {
  const now = offer.pricing?.discountedPrice;
  return (
    offer.status === OfferStatus.ACTIVE &&
    !(offer.dynamicPricing?.stoppedAt instanceof Date) &&
    typeof now === 'number' &&
    isBelowDayStart(now, offer.dynamicPricing?.startPrice)
  );
}
