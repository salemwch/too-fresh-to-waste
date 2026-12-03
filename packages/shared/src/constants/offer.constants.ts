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
 * Why the platform keeps a shop from trading, whatever the shop decides: not
 * approved (its establishment status), or its trial or paid period ended. The
 * publish gate's first refusals (`PUBLISH_GATE_ERROR_CODES` adds the shop's
 * own pause and an administrator's stop for the day), and the `block` of the
 * shop's orders state on `GET /establishments/my-establishment`
 * (`ShopOrdersStateDto`). A suspension of the store answers
 * ESTABLISHMENT_SUSPENDED, an ended trial or paid period TRIAL_EXPIRED.
 */
export const SHOP_TRADING_BLOCK_CODES = Object.freeze([
  'ESTABLISHMENT_PENDING_APPROVAL',
  'ESTABLISHMENT_SUSPENDED',
  'ESTABLISHMENT_REJECTED',
  'ESTABLISHMENT_INACTIVE',
  'TRIAL_EXPIRED',
] as const);

export type ShopTradingBlockCode = (typeof SHOP_TRADING_BLOCK_CODES)[number];

/**
 * Every code the publish gate refuses a publication with
 * (`apps/food-waste-backend/src/offers/utils/publish-gate.util.ts`): the shop
 * not approved, not trading, paused by its staff, or stopped for the day by an
 * administrator. A Surprise Bag day that could not go on sale keeps the code
 * on its `failure` (`DAY_FAILURE_CODES`), and the dashboard says why from it.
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
  ...SHOP_TRADING_BLOCK_CODES,
  'SHOP_PAUSED',
  'SHOP_PUBLISHING_STOPPED',
] as const);

export type PublishGateErrorCode = (typeof PUBLISH_GATE_ERROR_CODES)[number];

/**
 * Every code a Surprise Bag day records on its `failure` (`GET
 * /establishments/:id/bag-listings/today`, `DailyBagFailureDto.code`): a
 * publish gate refusal, the pickup over before the bags went on sale, the
 * shop's owner unable to publish for the automatic publication, or the
 * publication failing (its tries spent, or refused for a reason the shop
 * cannot act on today). Nothing else is ever recorded.
 *
 * The backend types every write of a day's failure by it (`DayFailureCode`),
 * and `daily-bags.integration.spec.ts` / `daily-bags-sweep.integration.spec.ts`
 * fail when Publish or the sweep records a refusal's code missing here;
 * `shared-error-codes.spec.ts` fails until each is in the en / fr / ar catalogs.
 */
export const DAY_FAILURE_CODES = Object.freeze([
  ...PUBLISH_GATE_ERROR_CODES,
  'DAILY_BAG_WINDOW_OVER',
  'DAILY_BAG_OWNER_INACTIVE',
  'DAILY_BAG_PUBLISH_FAILED',
] as const);

export type DayFailureCode = (typeof DAY_FAILURE_CODES)[number];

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
