/**
 * A favourite's offer as the card's list item. The API sends its own card
 * (`OfferCardDto`) for an offer that still exists; an older or raw document is
 * mapped here, carrying the shop's photo and type so the card can show the
 * shop photo or the automatic cover (DESIGN.md §13.18) as it does for the
 * API's card.
 */

import { firstImageOf, toEstablishmentType } from '@foodwaste/shared';

import { CtaState, OfferStatus } from '@/features/offers/types';

import type { Offer, OfferListItem } from '@/features/offers/types';

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object';

export const isOfferListItem = (value: unknown): value is OfferListItem =>
  isRecord(value) &&
  typeof value['id'] === 'string' &&
  isRecord(value['pricing']) &&
  isRecord(value['establishment']) &&
  typeof value['establishment']['name'] === 'string';

export const toOfferListItem = (
  offer: Offer | OfferListItem,
  establishmentFallback: string,
): OfferListItem => {
  if (isOfferListItem(offer)) {
    return offer;
  }

  const availableQuantity =
    offer.availableQuantity ??
    Math.max(0, offer.totalQuantity - offer.reservedQuantity - offer.soldQuantity);
  const establishment =
    typeof offer.establishmentId === 'object' ? offer.establishmentId : undefined;
  const merchant = typeof offer.merchantId === 'object' ? offer.merchantId : undefined;
  const shopPhoto = firstImageOf(establishment?.images);
  const now = new Date();
  const hasNotStarted = new Date(offer.availableFrom) > now;

  let ctaState = CtaState.AVAILABLE;
  if (
    offer.status === OfferStatus.EXPIRED ||
    offer.status === OfferStatus.SOLD_OUT ||
    availableQuantity <= 0
  ) {
    ctaState = CtaState.SOLD_OUT;
  } else if (hasNotStarted) {
    ctaState = CtaState.NOT_STARTED;
  } else if (availableQuantity < 5) {
    ctaState = CtaState.LOW_STOCK;
  }

  return {
    id: offer.id,
    ...(offer._id !== undefined && { _id: offer._id }),
    title: offer.title,
    type: offer.type,
    image: firstImageOf(offer.images),
    pricing: offer.pricing,
    availableQuantity,
    availableFrom: offer.availableFrom,
    availableUntil: offer.availableUntil,
    pickupTimeSlots: offer.pickupTimeSlots?.map(slot => ({
      startTime: slot.startTime,
      endTime: slot.endTime,
    })),
    establishment: {
      name: establishment?.name ?? establishmentFallback,
      // The shop's photo and type: the card's second choice and its cover
      // (DESIGN.md §13.18), read by `offerVisual` like the API's own card.
      ...(shopPhoto !== undefined && { image: shopPhoto }),
      ...(establishment?.type !== undefined && { type: toEstablishmentType(establishment.type) }),
      ...(establishment?.averageRating !== undefined && {
        averageRating: establishment.averageRating,
      }),
      ...(establishment?.totalReviews !== undefined && {
        totalReviews: establishment.totalReviews,
      }),
      ...(merchant?.profileImage !== undefined &&
        merchant.profileImage !== null &&
        merchant.profileImage !== '' && {
          profileImage: merchant.profileImage,
        }),
    },
    categories: offer.categories,
    status: offer.status,
    ctaState,
  };
};
