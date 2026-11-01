/**
 * Deterministic offer list items for the perf tests.
 *
 * Fixed dates far from "now" so no card changes branch (starting soon, ending
 * soon, sold out) with the day the run happens on: a render count must not
 * depend on the clock.
 */

import { CtaState, Currency, OfferStatus, OfferType } from '@foodwaste/shared';

import type { OfferListItem } from '@/features/offers/types/offer.types';

export const makeOfferListItem = (index: number): OfferListItem => ({
  id: `offer-${index}`,
  title: `Panier surprise ${index}`,
  type: OfferType.SURPRISE_BAG,
  image: `https://example.test/offer-${index}.jpg`,
  pricing: {
    originalPrice: 15,
    discountedPrice: 4.5,
    discountPercentage: 70,
    currency: Currency.TND,
  },
  availableQuantity: 5,
  availableFrom: '2020-01-01T08:00:00.000Z',
  availableUntil: '2099-01-01T23:00:00.000Z',
  pickupTimeSlots: [{ startTime: '18:00', endTime: '20:00' }],
  establishment: { name: `Boulangerie ${index}`, averageRating: 4.5, totalReviews: 12 },
  distance: 1200 + index * 100,
  ctaState: CtaState.AVAILABLE,
  status: OfferStatus.ACTIVE,
});

/** `count` distinct offers, built once per call. */
export const makeOfferListItems = (count: number): OfferListItem[] =>
  Array.from({ length: count }, (_, index) => makeOfferListItem(index));
