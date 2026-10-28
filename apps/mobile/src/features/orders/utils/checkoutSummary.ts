/**
 * What checkout says about the order before it is placed (DESIGN.md §19-E44):
 * the shop, where it is, and the pickup window. Read from the populated offer;
 * each part is null when the offer does not carry it, so the screen can drop
 * that line instead of printing an empty one.
 */

import type { Offer } from '@/features/offers/types/offer.types';

/** Arabic letters, which Fraunces does not have (DESIGN.md §3.1). */
export const ARABIC_SCRIPT = /[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]/u;

export interface CheckoutSummary {
  /** The shop's name, trimmed; null when the offer carries none. */
  storeName: string | null;
  /** Street and city, else the formatted address; null when neither exists. */
  addressLine: string | null;
  /** "18:00 - 19:30" from the first pickup slot; null when either end is blank. */
  slotTimes: string | null;
}

const filled = (value: string | undefined | null): value is string =>
  typeof value === 'string' && value.trim() !== '';

export function checkoutSummary(offer: Offer): CheckoutSummary {
  const establishment =
    typeof offer.establishmentId === 'object' && offer.establishmentId !== null
      ? offer.establishmentId
      : undefined;
  const address = establishment?.address;

  const storeName = filled(establishment?.name) ? establishment.name.trim() : null;
  const streetCity = [address?.street, address?.city]
    .filter(filled)
    .map(part => part.trim())
    .join(', ');
  const addressLine =
    streetCity || (filled(address?.formattedAddress) ? address.formattedAddress.trim() : null);

  const slot = offer.pickupTimeSlots?.[0];
  const slotTimes =
    filled(slot?.startTime) && filled(slot?.endTime)
      ? `${slot.startTime.trim()} - ${slot.endTime.trim()}`
      : null;

  return { storeName, addressLine, slotTimes };
}
