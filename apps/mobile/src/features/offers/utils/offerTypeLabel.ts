/**
 * Offer type -> i18n key.
 *
 * Screens used to render `offer.type.replace('_', ' ')`, which shows the enum
 * value itself ("surprise bag", "meal deal") in every language, and only
 * replaces the first underscore. Translate the key this returns instead.
 *
 * An unknown value - a type the backend added before this build knew about,
 * or a malformed payload - gets a neutral "Offer" label rather than the raw
 * value or a missing-key path.
 */

import { OfferType } from '../types/offer.types';

/** Shown for a type this build does not know. */
export const OFFER_TYPE_FALLBACK_KEY = 'offers.types.other';

const KNOWN_OFFER_TYPES: ReadonlySet<string> = new Set<string>(Object.values(OfferType));

/** The `offers.types.*` key for an offer type, or the neutral fallback. */
export function offerTypeKey(type: string | null | undefined): string {
  return type != null && KNOWN_OFFER_TYPES.has(type)
    ? `offers.types.${type}`
    : OFFER_TYPE_FALLBACK_KEY;
}
