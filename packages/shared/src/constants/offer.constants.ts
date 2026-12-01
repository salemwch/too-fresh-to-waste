/**
 * Every code `POST /admin/offers/bulk-action` puts in `failedReasons`: for an
 * offer the action left as it was, the code its single-offer route refuses it
 * with, or BULK_ACTION_INTERRUPTED for one the action did not finish (it
 * stopped on an unexpected error at that offer, or before reaching it).
 *
 * One list, read by both sides. The backend's
 * `offer-counts-integrity.integration.spec.ts` fails when the bulk action
 * answers a code missing here, and `shared-error-codes.spec.ts` until each is
 * in the en / fr / ar catalogs. The web admin maps each one through a
 * `Record<BulkOfferRefusalCode, ...>`, so a code added here does not compile
 * until it has its copy.
 */
export const BULK_OFFER_REFUSAL_CODES = Object.freeze([
  'OFFER_HAS_RESERVATIONS',
  'OFFER_CANNOT_TOGGLE',
  'OFFER_NOT_FOUND',
  'OFFER_CHANGED',
  'BULK_ACTION_INTERRUPTED',
] as const);

export type BulkOfferRefusalCode = (typeof BULK_OFFER_REFUSAL_CODES)[number];

/**
 * The food categories customers filter offers by (the app's search chips),
 * as stored in an offer's `categories` and matched exactly by the offer list
 * (`categories: { $in }`). One list: the backend accepts only these, and the
 * apps build their chips from it. An id never changes; its label is
 * translated where it is shown.
 */
export const OFFER_CATEGORY_IDS = Object.freeze([
  'pizza',
  'bakery',
  'pasta',
  'dessert',
  'breakfast',
  'lunch',
  'dinner',
  'sandwich',
  'salad',
  'soup',
  'sushi',
  'burger',
] as const);

export type OfferCategoryId = (typeof OFFER_CATEGORY_IDS)[number];
