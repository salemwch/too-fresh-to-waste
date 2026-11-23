import { EstablishmentType } from '@foodwaste/shared';

import { ESTABLISHMENT_TYPE_OPTIONS } from '@/components/merchant-signup/establishment-types';

import type { PublicMerchantProfile } from '@/lib/public-api';

export type FundItem = PublicMerchantProfile['fund']['children'][number];

/**
 * The fund's item labels (`dashboard.merchantWins.items`, the merchant's own
 * "My wins" words), as literal keys so the key scanner checks each one.
 */
export const FUND_ITEM_KEYS = {
  TSHIRTS: 'items.TSHIRTS',
  PANTS: 'items.PANTS',
  SHOES: 'items.SHOES',
  CHILDREN_STUDIES: 'items.CHILDREN_STUDIES',
  MEDICINE: 'items.MEDICINE',
} as const satisfies Record<FundItem['category'], string>;

/** Whether this build has words for a fund category (the API may add one first). */
export function isKnownFundItem(category: string): category is FundItem['category'] {
  return Object.hasOwn(FUND_ITEM_KEYS, category);
}

/**
 * The sign-up label key of a store type (`merchantSignup.type*`), or null for
 * a type with no public label: "other", or a legacy value the picker no
 * longer offers. A label that says nothing is better left out.
 */
export function storeTypeLabelKey(type: string): string | null {
  if (type === EstablishmentType.OTHER) return null;
  return ESTABLISHMENT_TYPE_OPTIONS.find(option => option.value === type)?.labelKey ?? null;
}

/**
 * The partner month ("2026-10") as an instant mid-month, so no time zone can
 * move it into the month before; null when the API sent none.
 */
export function partnerMonthInstant(partnerSince: string): string | null {
  return /^\d{4}-(0[1-9]|1[0-2])$/.test(partnerSince) ? `${partnerSince}-15T12:00:00Z` : null;
}

/** Nothing sold yet: the page shows its empty state instead of zeros. */
export function hasSales(store: PublicMerchantProfile): boolean {
  return store.impact.bagsSaved > 0;
}
