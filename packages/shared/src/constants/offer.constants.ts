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
 * Every code the publish gate refuses a publication with
 * (`apps/food-waste-backend/src/offers/utils/publish-gate.util.ts`): the shop
 * not approved, not trading, paused by its staff, or stopped for the day by an
 * administrator. A Surprise Bag day that could not go on sale keeps the code
 * on its `failure`, and the dashboard says why from it.
 *
 * One list, read by both sides. The backend's
 * `offers/__tests__/publish-gate-codes.spec.ts` drives the gate through every
 * refusal and fails when it answers a code missing here (or a code here is
 * never answered); `shared-error-codes.spec.ts` fails until each is in the
 * en / fr / ar catalogs. A client maps each one through a
 * `Record<PublishGateErrorCode, ...>`, so a code added here does not compile
 * until it has its copy.
 */
export const PUBLISH_GATE_ERROR_CODES = Object.freeze([
  'ESTABLISHMENT_PENDING_APPROVAL',
  'ESTABLISHMENT_SUSPENDED',
  'ESTABLISHMENT_REJECTED',
  'ESTABLISHMENT_INACTIVE',
  'TRIAL_EXPIRED',
  'SHOP_PAUSED',
  'SHOP_PUBLISHING_STOPPED',
] as const);

export type PublishGateErrorCode = (typeof PUBLISH_GATE_ERROR_CODES)[number];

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

/**
 * What an offer holds, chosen by the shop: a canonical category
 * (`OFFER_CATEGORY_IDS`, no second list), or `other` with the shop's own name
 * for it. An offer may hold several. Its `categories` are set from them
 * (`categoriesOfItems`), so the search chips find it by what it holds.
 */
export const OFFER_ITEM_IDS = Object.freeze([...OFFER_CATEGORY_IDS, 'other'] as const);

export type OfferItemId = (typeof OFFER_ITEM_IDS)[number];

/** The item that carries the shop's own name instead of a category's. */
export const OTHER_OFFER_ITEM: OfferItemId = 'other';

/** An `other` item's name, in characters after trimming. */
export const OFFER_ITEM_NAME_LENGTH = Object.freeze({ min: 2, max: 60 } as const);

/**
 * At most this many items on one offer. No two alike (`duplicateOfferItem`):
 * each category once, and `other` items each with their own name.
 */
export const MAX_OFFER_ITEMS = 20;

/**
 * What makes two items the same: the category's id, or for `other` its name,
 * trimmed and in any case ("Makroudh" and " makroudh " are one item).
 */
export function offerItemKey(item: { id: string; name?: string | undefined }): string {
  return item.id === OTHER_OFFER_ITEM
    ? `${OTHER_OFFER_ITEM}:${(item.name ?? '').trim().toLocaleLowerCase()}`
    : item.id;
}

/**
 * The index of the first item that repeats an earlier one (`offerItemKey`),
 * or -1 when every item is listed once. The rule the offer schema and the
 * backend's `CreateOfferDto` both refuse a list by.
 */
export function duplicateOfferItem(
  items: ReadonlyArray<{ id: string; name?: string | undefined }>,
): number {
  const seen = new Set<string>();
  return items.findIndex(item => {
    const key = offerItemKey(item);
    if (seen.has(key)) {
      return true;
    }
    seen.add(key);
    return false;
  });
}

/**
 * The canonical categories an offer's items put it in: each item's id except
 * `other`, once, in the order the shop listed them.
 */
export function categoriesOfItems(items: ReadonlyArray<{ id: string }>): OfferCategoryId[] {
  const canonical: ReadonlySet<string> = new Set(OFFER_CATEGORY_IDS);
  const categories = items
    .map(item => item.id)
    .filter((id): id is OfferCategoryId => canonical.has(id));
  return [...new Set(categories)];
}

/**
 * The categories an offer is saved with: the ones its items put it in when
 * they put it in any (`categoriesOfItems`), otherwise the ones sent. Items
 * that are all `other` never write an empty list over categories the shop
 * chose. Undefined when there are neither.
 */
export function offerCategoriesOf(
  items: ReadonlyArray<{ id: string }> | undefined,
  sent: readonly OfferCategoryId[] | undefined,
): OfferCategoryId[] | undefined {
  const derived = items ? categoriesOfItems(items) : [];
  if (derived.length > 0) {
    return derived;
  }
  return sent ? [...sent] : undefined;
}
