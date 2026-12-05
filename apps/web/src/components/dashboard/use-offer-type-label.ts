'use client';

import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { OfferType } from '@foodwaste/shared';

import { isOfferType } from '@/lib/offer-enums';

/**
 * Each offer type's name under `dashboard.offerTypes`. A `Record` over the
 * shared enum, so a type added to it fails to compile here until it has one.
 */
const OFFER_TYPE_KEY: Readonly<Record<OfferType, OfferType>> = Object.freeze({
  [OfferType.SURPRISE_BAG]: OfferType.SURPRISE_BAG,
  [OfferType.SPECIFIC_ITEMS]: OfferType.SPECIFIC_ITEMS,
  [OfferType.MEAL_DEAL]: OfferType.MEAL_DEAL,
  [OfferType.PARCELS_BAG]: OfferType.PARCELS_BAG,
});

/**
 * An offer type's name in the page language, for the merchant's offer card
 * and the admin's offer sheet alike; '' for a value that is no offer type.
 */
export function useOfferTypeLabel(): (type: string) => string {
  const t = useTranslations('dashboard.offerTypes');
  return useCallback((type: string) => (isOfferType(type) ? t(OFFER_TYPE_KEY[type]) : ''), [t]);
}
