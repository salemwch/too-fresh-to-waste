import { OfferStatus, OfferType } from '@foodwaste/shared';

/** Every offer status, from the shared enum the API validates against. */
export const OFFER_STATUSES: readonly OfferStatus[] = Object.freeze(Object.values(OfferStatus));

const OFFER_TYPES: readonly OfferType[] = Object.freeze(Object.values(OfferType));

/**
 * Whether `value` is an offer status. Offer types on the web keep `status` as
 * a plain string, so a page narrows it here before looking it up in a
 * `Record<OfferStatus, ...>`; a value the API added later is not one.
 */
export function isOfferStatus(value: unknown): value is OfferStatus {
  return OFFER_STATUSES.some(status => status === value);
}

/** Whether `value` is an offer type, for the same reason as `isOfferStatus`. */
export function isOfferType(value: unknown): value is OfferType {
  return OFFER_TYPES.some(type => type === value);
}
