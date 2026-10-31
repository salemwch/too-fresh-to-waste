/**
 * The prices a "saved offer is back" push and the offer screen it opens must
 * print identically, each with the exact string expected, written out rather
 * than computed. The backend push spec and the mobile OfferDetails test both
 * iterate this one table, so a change to either printer (or to
 * `formatOfferPrice`) fails one of them instead of letting the two drift.
 *
 * Exported from the package (a few bytes) because the backend resolves
 * `@foodwaste/shared` to its build and has no other import path to it.
 */
export interface OfferPriceCase {
  readonly amount: number;
  readonly currency: string;
  readonly printed: string;
}

export const OFFER_PRICE_CASES: readonly OfferPriceCase[] = Object.freeze([
  { amount: 7, currency: 'TND', printed: '7.00 TND' },
  { amount: 7.5, currency: 'TND', printed: '7.50 TND' },
  { amount: 12.25, currency: 'TND', printed: '12.25 TND' },
  { amount: 0.9, currency: 'TND', printed: '0.90 TND' },
  { amount: 125.5, currency: 'TND', printed: '125.50 TND' },
]);
