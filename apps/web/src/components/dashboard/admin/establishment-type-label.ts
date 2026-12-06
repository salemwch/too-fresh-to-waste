import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { EstablishmentType } from '@foodwaste/shared';

/**
 * Every establishment type. A `Record` over the shared enum: a type added
 * there fails `type-check` here until it is listed, and
 * `establishment-type-label.test.tsx` then fails until en, fr and ar label it
 * under `dashboard.adminShared.establishmentTypes`.
 */
const LISTED: Record<EstablishmentType, true> = {
  [EstablishmentType.RESTAURANT]: true,
  [EstablishmentType.BAKERY]: true,
  [EstablishmentType.PASTRY_SHOP]: true,
  [EstablishmentType.CAFE]: true,
  [EstablishmentType.FAST_FOOD]: true,
  [EstablishmentType.BUFFET_RESTAURANT]: true,
  [EstablishmentType.SUSHI_RESTAURANT]: true,
  [EstablishmentType.TAKEAWAY]: true,
  [EstablishmentType.SUPERMARKET]: true,
  [EstablishmentType.WHOLESALER]: true,
  [EstablishmentType.FRUIT_VEGETABLES]: true,
  [EstablishmentType.BUTCHER_SHOP]: true,
  [EstablishmentType.BEVERAGE_SHOP]: true,
  [EstablishmentType.PET_STORE]: true,
  [EstablishmentType.FLOWER_PLANT]: true,
  [EstablishmentType.HOTEL]: true,
  [EstablishmentType.OTHER]: true,
  [EstablishmentType.GROCERY_STORE]: true,
};

// Safe: the keys of a complete `Record<EstablishmentType, true>` literal are exactly the types.
export const ESTABLISHMENT_TYPES = Object.keys(LISTED) as EstablishmentType[];

/** Whether `value` is a type the shared enum (and so the API) accepts. */
export function isEstablishmentType(value: string): value is EstablishmentType {
  return Object.prototype.hasOwnProperty.call(LISTED, value);
}

/**
 * The label of an establishment type in the page's language. A value the enum
 * does not list (a document older than it) reads as its words rather than a
 * missing-message path.
 */
export function useEstablishmentTypeLabel(): (type: string) => string {
  const t = useTranslations('dashboard.adminShared.establishmentTypes');
  return useCallback(
    (type: string) => (isEstablishmentType(type) ? t(type) : type.replace(/_/g, ' ')),
    [t],
  );
}
