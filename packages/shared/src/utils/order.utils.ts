/**
 * Order domain utilities — shared across backend, mobile, and web.
 *
 * Handles the `string | PopulatedEstablishment` union on `order.establishmentId`
 * and the `string | PopulatedOffer` union on `order.items[].offerId`.
 */

import { isActiveOrderStatus, isHistoryOrderStatus } from '../types/order.types';

import { firstImageOf } from './offer-visual';

import type { Order } from '../types/order.types';

/** Extract the establishment display name from an order */
export function getEstablishmentName(order: Order): string {
  if (typeof order.establishmentId === 'object' && order.establishmentId?.name) {
    return order.establishmentId.name;
  }
  return 'Restaurant';
}

/**
 * The establishment's first image URL from an order (or undefined): the same
 * "first photo, when it is a usable URL" rule as the offer card
 * (`firstImageOf`). A bare id, a null populate (the shop was deleted) or an
 * empty first entry has none.
 */
export function getEstablishmentImage(order: Order): string | undefined {
  const establishment: unknown = order.establishmentId;
  if (typeof establishment !== 'object' || establishment === null) return undefined;
  return firstImageOf((establishment as { images?: unknown }).images);
}

/**
 * The first order item's offer image (or undefined): the copy taken when the
 * order was placed (`items[].offerImage`) when it is a non-empty string, so a
 * later edit of the offer never changes a past order's card; otherwise the
 * live populated offer, for orders placed before the copy.
 */
export function getOfferImage(order: Order): string | undefined {
  const firstItem = order.items?.[0];
  if (!firstItem) return undefined;
  if (typeof firstItem.offerImage === 'string' && firstItem.offerImage.length > 0) {
    return firstItem.offerImage;
  }
  const offerId: unknown = firstItem.offerId;
  if (typeof offerId !== 'object' || offerId === null) return undefined;
  return firstImageOf((offerId as { images?: unknown }).images);
}

/** Returns true if the order is considered active (in-progress) */
export function isActiveOrder(order: Order): boolean {
  return isActiveOrderStatus(order.status);
}

/** Returns true if the order belongs to history (terminal state) */
export function isHistoryOrder(order: Order): boolean {
  return isHistoryOrderStatus(order.status);
}
