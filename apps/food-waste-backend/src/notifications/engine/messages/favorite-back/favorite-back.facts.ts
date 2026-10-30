import { EstablishmentStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  availableBags,
  isOrderableNow,
  type OrderableOffer,
} from '../../../../offers/utils/orderable.util';
import { centsOf } from '../../copy/copy-format';

/**
 * What a favourite-back push may say, re-read from MongoDB at dispatch
 * (favorite-back-facts.loader builds it). Nothing here comes from planning time.
 */
export interface FavoriteBackFacts {
  offerId: string;
  /** Sanitised (no control or formatting characters), not yet cut to length. */
  shopName: string;
  /** An unknown type prints the default emoji. */
  establishmentType: string;
  newPrice: number;
  /** The original price, only when it is above the new one. */
  oldPrice: number | null;
  currency: string;
  /** Bags orderable now (`availableBags`), at least 1. */
  bagsLeft: number;
  pickupFrom: Date;
  pickupUntil: Date;
  /** The shop's owner and the offer's merchant: never told about their own offer. */
  ownerIds: readonly string[];
}

export const FACTS_REASONS = [
  'offer_gone',
  'shop_inactive',
  'invalid_facts',
  'not_orderable',
] as const;
type FactsReason = (typeof FACTS_REASONS)[number];

/** The two lean reads the loader makes; anything in them may be missing or malformed. */
export interface FactsSource {
  offer: Record<string, unknown> | null;
  establishment: Record<string, unknown> | null;
}

export type FactsResult =
  { ok: true; facts: FavoriteBackFacts } | { ok: false; reason: FactsReason };

/** Control, formatting, private-use and separator characters, except the joiners emoji and Arabic need. */
const UNPRINTABLE = /(?![\u200C\u200D])[\p{Cc}\p{Cf}\p{Co}\p{Zl}\p{Zp}]/gu;
const CURRENCY = /^[A-Z]{3}$/;

/** A shop name as a push may print it: nothing invisible, whitespace collapsed. */
export function sanitizeShopName(value: unknown): string {
  if (typeof value !== 'string') {
    return '';
  }
  return value
    .replace(/[\t\n\r]/g, ' ')
    .replace(UNPRINTABLE, '')
    .replace(/\s+/g, ' ')
    .trim();
}

const asRecord = (value: unknown): Record<string, unknown> =>
  typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
const asDate = (value: unknown): Date | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
const idOf = (value: unknown): string | null =>
  value instanceof Types.ObjectId ? value.toHexString() : null;

/**
 * Everything the push may say, from the offer and its shop as they are now,
 * whether or not it can be ordered (the admin preview reads this). Prices are
 * compared in cents, so 7 and 7.001 are the same price and print no old price.
 */
export function readFavoriteBackFacts(source: FactsSource): FactsResult {
  const { offer, establishment } = source;
  if (offer === null || offer['isDeleted'] === true) {
    return { ok: false, reason: 'offer_gone' };
  }
  if (
    establishment?.['status'] !== EstablishmentStatus.ACTIVE ||
    establishment['isActive'] !== true ||
    establishment['isDeleted'] === true
  ) {
    return { ok: false, reason: 'shop_inactive' };
  }
  const pricing = asRecord(offer['pricing']);
  const newPrice = pricing['discountedPrice'];
  const original = pricing['originalPrice'];
  const currency = pricing['currency'] ?? 'TND';
  const shopName = sanitizeShopName(establishment['name']);
  const pickupFrom = asDate(offer['availableFrom']);
  const pickupUntil = asDate(offer['availableUntil']);
  const offerId = idOf(offer['_id']);
  const bagsLeft = availableBags(offer as OrderableOffer);
  if (
    offerId === null ||
    !Number.isInteger(bagsLeft) ||
    shopName === '' ||
    typeof newPrice !== 'number' ||
    !Number.isFinite(newPrice) ||
    centsOf(newPrice) <= 0 ||
    (original !== undefined && (typeof original !== 'number' || !Number.isFinite(original))) ||
    (typeof original === 'number' && centsOf(original) < centsOf(newPrice)) ||
    typeof currency !== 'string' ||
    !CURRENCY.test(currency) ||
    pickupFrom === null ||
    pickupUntil === null ||
    pickupUntil.getTime() <= pickupFrom.getTime()
  ) {
    return { ok: false, reason: 'invalid_facts' };
  }
  const ownerIds = [idOf(establishment['ownerId']), idOf(offer['merchantId'])].filter(
    (id, index, all): id is string => id !== null && all.indexOf(id) === index,
  );
  return {
    ok: true,
    facts: {
      offerId,
      shopName,
      establishmentType:
        typeof establishment['type'] === 'string' ? establishment['type'] : 'other',
      newPrice,
      oldPrice:
        typeof original === 'number' && centsOf(original) > centsOf(newPrice) ? original : null,
      currency,
      bagsLeft,
      pickupFrom,
      pickupUntil,
      ownerIds,
    },
  };
}

/** What a dispatch requires: the facts, and an offer a customer can order at `now`. */
export function favoriteBackFactsOf(source: FactsSource, now: Date): FactsResult {
  const read = readFavoriteBackFacts(source);
  if (read.ok && !isOrderableNow((source.offer ?? {}) as OrderableOffer, now)) {
    return { ok: false, reason: 'not_orderable' };
  }
  return read;
}
