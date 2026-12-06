import { OFFER_CATEGORY_IDS, OfferStatus } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import { HH_MM } from '../../common/constants/time-of-day.constant';
import { validatedOfferPricing, type OfferPricing } from '../../offers/utils/offer-pricing.util';
import { pickupMinutes } from '../../offers/utils/pickup-time.util';

/** An offer the shop made by hand, as the most-used read returns it; anything may be missing. */
export interface HandMadeOffer {
  title?: unknown;
  description?: unknown;
  pricing?: { originalPrice?: unknown; discountedPrice?: unknown } | null;
  pickupTimeSlots?: Array<{ startTime?: unknown; endTime?: unknown }> | null;
  categories?: unknown;
}

/**
 * What the default bag starts with: the parts of the shop's most-used offer
 * that fit a bag listing. Never the value promise (the merchant gives it),
 * the sale time or the schedule, so the bag stays `setup_needed`.
 */
export interface DefaultBagFields {
  name?: string;
  description?: string;
  categories: string[];
  pricing?: OfferPricing;
  pickupWindow?: { start: string; end: string };
}

/** The same bounds as a listing's form (`CreateBagListingDto`). */
const NAME_LENGTH = { min: 5, max: 100 } as const;
const DESCRIPTION_LENGTH = { min: 20, max: 1000 } as const;

const CANONICAL_CATEGORIES: ReadonlySet<string> = new Set(OFFER_CATEGORY_IDS);

/**
 * The default bag's starting fields from `offer`, the shop's most-used offer
 * made by hand (`mostUsedHandMadeOfferPipeline`), or the plain defaults
 * (nothing but no categories) when it has none. Each part is copied only
 * when it would pass the listing's own rules, so a merchant finishing the
 * bag is never shown a value the form would refuse: a name or description
 * out of bounds, a price outside 40-90 %, a pickup that ends before it
 * starts, a category outside the canonical list.
 */
export function defaultBagFrom(offer: HandMadeOffer | null | undefined): DefaultBagFields {
  if (!offer) {
    return { categories: [] };
  }
  const name = textWithin(offer.title, NAME_LENGTH);
  const description = textWithin(offer.description, DESCRIPTION_LENGTH);
  const pricing = pricingOf(offer.pricing);
  const pickupWindow = pickupWindowOf(offer.pickupTimeSlots);
  return {
    ...(name !== undefined && { name }),
    ...(description !== undefined && { description }),
    categories: categoriesOf(offer.categories),
    ...(pricing && { pricing }),
    ...(pickupWindow && { pickupWindow }),
  };
}

/**
 * The shop's most-used offer made by hand: offers with no listing
 * (`listingId`), not deleted, that went past a draft, grouped by title; the
 * title used most often wins, a tie going to the one used last, and the
 * newest offer of that title gives the values. One document or none.
 */
export function mostUsedHandMadeOfferPipeline(
  establishmentId: mongo.ObjectId,
): Array<Record<string, unknown>> {
  return [
    {
      $match: {
        establishmentId,
        listingId: null,
        isDeleted: { $ne: true },
        status: { $ne: OfferStatus.DRAFT },
      },
    },
    {
      $project: {
        title: 1,
        description: 1,
        pricing: 1,
        pickupTimeSlots: 1,
        categories: 1,
        createdAt: 1,
      },
    },
    { $sort: { createdAt: -1, _id: -1 } },
    { $group: { _id: '$title', uses: { $sum: 1 }, offer: { $first: '$$ROOT' } } },
    { $sort: { uses: -1, 'offer.createdAt': -1, 'offer._id': -1 } },
    { $limit: 1 },
    { $replaceRoot: { newRoot: '$offer' } },
  ];
}

function textWithin(value: unknown, bounds: { min: number; max: number }): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const text = value.trim();
  return text.length >= bounds.min && text.length <= bounds.max ? text : undefined;
}

function pricingOf(pricing: HandMadeOffer['pricing']): OfferPricing | undefined {
  const originalPrice = pricing?.originalPrice;
  const discountedPrice = pricing?.discountedPrice;
  if (typeof originalPrice !== 'number' || typeof discountedPrice !== 'number') {
    return undefined;
  }
  try {
    return validatedOfferPricing({ originalPrice, discountedPrice });
  } catch {
    // A price the rule now refuses (an older offer): the merchant sets one.
    return undefined;
  }
}

/** The first pickup slot, as `HH:mm` (stored slots may say `8:00`), when it ends after it starts. */
function pickupWindowOf(
  slots: HandMadeOffer['pickupTimeSlots'],
): { start: string; end: string } | undefined {
  const slot = slots?.[0];
  const start = timeOf(slot?.startTime);
  const end = timeOf(slot?.endTime);
  if (start === undefined || end === undefined) {
    return undefined;
  }
  const minutes = pickupMinutes(start, end);
  return minutes.start < minutes.end ? { start, end } : undefined;
}

function timeOf(value: unknown): string | undefined {
  if (typeof value !== 'string') {
    return undefined;
  }
  const padded = /^\d:/.test(value) ? `0${value}` : value;
  return HH_MM.test(padded) ? padded : undefined;
}

function categoriesOf(value: unknown): string[] {
  if (!Array.isArray(value)) {
    return [];
  }
  // Only the canonical strings are in the set, so anything else (a number,
  // an object) is never found: the guard narrows without a `typeof`.
  const canonical = value.filter((category): category is string =>
    CANONICAL_CATEGORIES.has(category as string),
  );
  return [...new Set(canonical)];
}
