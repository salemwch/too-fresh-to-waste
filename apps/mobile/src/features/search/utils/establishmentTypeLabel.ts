/**
 * Establishment type -> i18n key, for the type badge on the map sheet.
 *
 * The badge used to render `item.type` as is ("pastry_shop", "fast_food"), in
 * every language. There is no translation per `EstablishmentType`; there is one
 * per category, and `CATEGORY_BY_TYPE` already maps all 18 types onto the 9
 * categories the home rail shows. Reusing it means the sheet names a business
 * the way the rail that found it does.
 *
 * An unknown value - a type the backend added before this build knew about -
 * is named "Other". Only named: the rail's Other chip filters on the `other`
 * type, so no chip selects a type this build does not know.
 */

import { CATEGORY_BY_TYPE } from '@/features/offers/constants/establishmentCategories';

import type { EstablishmentCategoryId } from '@/features/offers/constants/establishmentCategories';

const OTHER: EstablishmentCategoryId = 'other';

/*
 * Widened to a string index so a value straight from the API can be looked up
 * without a cast. Own-property check first: the frozen map still inherits from
 * Object.prototype, so a bare lookup of "constructor" would find a function.
 */
const CATEGORY_BY_ANY_TYPE: Readonly<Record<string, EstablishmentCategoryId>> = CATEGORY_BY_TYPE;

const categoryOf = (type: string): EstablishmentCategoryId =>
  Object.prototype.hasOwnProperty.call(CATEGORY_BY_ANY_TYPE, type)
    ? (CATEGORY_BY_ANY_TYPE[type] ?? OTHER)
    : OTHER;

/** The `establishmentCategories.*` key that names an establishment type. */
export function establishmentTypeLabelKey(type: string): string {
  return `establishmentCategories.${categoryOf(type)}`;
}
