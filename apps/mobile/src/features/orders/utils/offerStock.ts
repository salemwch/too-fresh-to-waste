/**
 * Whether the offer as fetched now allows an order for `quantity` bags, and if
 * not, what the user can do about it. Checkout words each case and blocks
 * confirm on all of them; the server still decides (its reservation is one
 * atomic update that refuses more than is left), this only keeps a button
 * from leading to a refusal the app could see coming.
 */

import { OfferStatus } from '@/features/offers/types/offer.types';

import type { Offer } from '@/features/offers/types/offer.types';

export type OfferStock =
  | { kind: 'ok' }
  /** Bags remain, fewer than chosen: the user can take what is left. */
  | { kind: 'fewer'; left: number }
  | { kind: 'soldOut' }
  | { kind: 'expired' }
  /** Taken down or paused: the API still returns it, no order can be placed. */
  | { kind: 'unavailable' };

const OK: OfferStock = Object.freeze({ kind: 'ok' });

const NOT_ORDERABLE: ReadonlySet<string> = new Set([
  OfferStatus.DRAFT,
  OfferStatus.CANCELLED,
  OfferStatus.SUSPENDED,
  OfferStatus.PAUSED,
]);

export function offerStock(
  offer: Pick<Offer, 'status' | 'isActive' | 'isExpired' | 'isSoldOut' | 'availableQuantity'>,
  quantity: number,
): OfferStock {
  if (offer.status === OfferStatus.SOLD_OUT) return { kind: 'soldOut' };
  if (offer.status === OfferStatus.EXPIRED || offer.isExpired === true) return { kind: 'expired' };
  // Hidden by the shop: the same flags `isOfferActive` reads for the offer page.
  if (NOT_ORDERABLE.has(offer.status) || offer.isActive === false) return { kind: 'unavailable' };

  const left = offer.availableQuantity;
  if (offer.isSoldOut === true) return { kind: 'soldOut' };
  // Unknown bags left is the server's to judge; no number to offer instead.
  if (left === undefined || !Number.isFinite(left)) return OK;
  const whole = Math.floor(left);
  if (whole <= 0) return { kind: 'soldOut' };
  if (quantity > whole) return { kind: 'fewer', left: whole };
  return OK;
}
