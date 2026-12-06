/**
 * Search → OfferListItem mapping.
 *
 * These three transforms were written out three times: in SearchScreen, in
 * PlaceOffersBottomSheet and in EstablishmentBottomSheet. The copies had already
 * drifted — PlaceOffersBottomSheet dropped `establishmentLogo`, so the same offer
 * rendered with a logo on the search list and without one in the place sheet.
 *
 * Centralised so a change to pricing, CTA rules or distance units lands in one
 * place. Pure functions, no React, no I/O.
 */

import { Currency, toEstablishmentType } from '@foodwaste/shared';

import { CtaState, OfferStatus, OfferType } from '@/features/offers/types/offer.types';

import type { OfferCardItem } from '@/design-system/components/organisms/OfferCard/OfferCard.types';
import type {
  MapEstablishment,
  MapOfferSummary,
  NearbyOffer,
  ProximitySearchResult,
} from '@/features/offers/hooks';
import type { DistanceInfo } from '@foodwaste/shared';

const METERS_PER_KILOMETER = 1000;
const METERS_PER_MILE = 1609.34;

/**
 * Normalise a distance to meters. The backend may answer in any of the three
 * units; OfferListItem.distance is always meters.
 */
export const distanceToMeters = (distance: DistanceInfo): number => {
  switch (distance.unit) {
    case 'kilometers':
      return distance.value * METERS_PER_KILOMETER;
    case 'miles':
      return distance.value * METERS_PER_MILE;
    default:
      return distance.value;
  }
};

/**
 * CTA shown on the offer card.
 *
 * Order matters: an offer that has not opened yet reads NOT_STARTED even when it
 * has no stock, because "starts at 18:00" is more useful than "sold out" for
 * something that was never on sale.
 */
export const deriveCtaState = (availableFrom: string, availableQuantity: number): CtaState => {
  if (new Date() < new Date(availableFrom)) return CtaState.NOT_STARTED;
  return availableQuantity > 0 ? CtaState.AVAILABLE : CtaState.SOLD_OUT;
};

interface OfferCore {
  _id: string;
  title: string;
  images?: string[];
  pricing: NearbyOffer['pricing'];
  availableFrom: string;
  availableUntil: string;
  availableQuantity: number;
  /**
   * "Price reduced" (dynamic pricing), sent by the server on every proximity
   * hit and map offer. The shared `NearbyOffer` / `MapOfferSummary` types do
   * not declare it yet, so it is read here, where the card is built.
   */
  priceReduced?: boolean | undefined;
}

/**
 * The shop fields a card reads: its name, the owner's logo, and the shop's own
 * photo and type, which the card falls back to when the offer has no photo
 * (`offerVisual`, DESIGN.md §13.18).
 */
export interface CardShop {
  name: string;
  logo: string | null | undefined;
  image?: string | undefined;
  type?: string | undefined;
}

/** Shared body of both mappers below. */
const toListItem = (offer: OfferCore, shop: CardShop, distanceMeters: number): OfferCardItem => ({
  id: offer._id,
  title: offer.title,
  type: OfferType.SURPRISE_BAG,
  image: offer.images?.[0] ?? undefined,
  pricing: {
    originalPrice: offer.pricing.originalPrice,
    discountedPrice: offer.pricing.discountedPrice,
    discountPercentage: offer.pricing.discountPercentage,
    currency: (offer.pricing.currency as Currency | null | undefined) ?? Currency.TND,
  },
  availableQuantity: offer.availableQuantity,
  availableFrom: offer.availableFrom,
  availableUntil: offer.availableUntil,
  establishment: {
    name: shop.name,
    // Conditional spread: exactOptionalPropertyTypes rejects `profileImage: undefined`.
    ...(shop.logo != null ? { profileImage: shop.logo } : {}),
    ...(shop.image !== undefined ? { image: shop.image } : {}),
    ...(shop.type !== undefined ? { type: toEstablishmentType(shop.type) } : {}),
  },
  distance: distanceMeters,
  ctaState: deriveCtaState(offer.availableFrom, offer.availableQuantity),
  status: OfferStatus.ACTIVE,
  // Conditional spread: a hit cached before the field existed carries none.
  ...(offer.priceReduced !== undefined ? { priceReduced: offer.priceReduced } : {}),
});

/** Proximity search hit (carries its own establishment fields) → list item. */
export const nearbyOfferToListItem = (
  result: ProximitySearchResult<NearbyOffer>,
): OfferCardItem => {
  const { item, distance } = result;
  return toListItem(
    item,
    {
      name: item.establishmentName,
      logo: item.establishmentLogo,
      image: item.establishmentImage,
      type: item.establishmentType,
    },
    distanceToMeters(distance),
  );
};

/**
 * Offer nested inside a MapEstablishment → list item. The establishment fields
 * and distance belong to the parent, so they are passed in.
 */
export const mapOfferSummaryToListItem = (
  offer: MapOfferSummary,
  establishment: Pick<MapEstablishment, 'name' | 'profileImage' | 'image' | 'type'>,
  distanceMeters: number,
): OfferCardItem =>
  toListItem(
    offer,
    {
      name: establishment.name,
      logo: establishment.profileImage,
      image: establishment.image,
      type: establishment.type,
    },
    distanceMeters,
  );
