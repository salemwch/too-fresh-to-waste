import type { OrderItem } from '../schemas/order.schema';

/** What an order line copies from its offer beside the title and prices. */
export interface OfferCopySource {
  images?: unknown;
  estimatedWeight?: unknown;
}

/**
 * The offer's first image and estimated weight, copied onto the order line
 * when the order is placed, so an edited or reactivated offer never restates
 * a past order (`.claude/work/merchant-offer-shortcuts.md`, PR B).
 *
 * - `offerImage` only when the first image is a non-empty string: a missing
 *   copy falls back to the live offer (display only).
 * - `estimatedWeight` always, '' when the offer has none, so "copied, no
 *   weight" stays distinct from "placed before the copy" (field missing).
 *   No reader yet: the backfill in
 *   `.claude/work/historical-sustainability-integrity.md` relies on that
 *   distinction.
 */
export function offerCopiesOf(
  offer: OfferCopySource,
): Pick<OrderItem, 'offerImage'> & Required<Pick<OrderItem, 'estimatedWeight'>> {
  const first = Array.isArray(offer.images) ? (offer.images as unknown[])[0] : undefined;
  const weight = typeof offer.estimatedWeight === 'string' ? offer.estimatedWeight : '';
  return {
    ...(typeof first === 'string' && first.length > 0 ? { offerImage: first } : {}),
    estimatedWeight: weight,
  };
}
