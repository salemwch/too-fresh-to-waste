import { EstablishmentStatus } from '@foodwaste/shared';
import { Types } from 'mongoose';

import {
  availableBags,
  isOrderableNow,
  type OrderableOffer,
} from '../../../../offers/utils/orderable.util';
import { isRecord } from '../../../../common/utils/is-record.util';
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
  /**
   * Bags orderable now (`availableBags`): at least 1 on the send path
   * (`favoriteBackFactsOf` requires an orderable offer); the admin preview
   * reads `readFavoriteBackFacts`, where a sold-out offer gives 0 or less.
   */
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
export type FactsReason = (typeof FACTS_REASONS)[number];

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
/** Letters and symbols that render as blank space: Hangul fillers, Khmer inherent vowels, the Braille blank. */
const BLANK_CHARACTERS = /[\u115F\u1160\u17B4\u17B5\u2800\u3164\uFFA0]/gu;
/** A character that shows something. Marks, joiners and variation selectors alone show nothing. */
const VISIBLE = /[\p{L}\p{N}\p{S}\p{P}]/u;

/** At least one character a person would see: a name of joiners or fillers prints an invisible shop. */
const hasVisibleCharacter = (name: string): boolean =>
  VISIBLE.test(name.replace(BLANK_CHARACTERS, ''));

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

const asRecord = (value: unknown): Record<string, unknown> => (isRecord(value) ? value : {});
const asDate = (value: unknown): Date | null =>
  value instanceof Date && !Number.isNaN(value.getTime()) ? value : null;
const idOf = (value: unknown): string | null =>
  value instanceof Types.ObjectId ? value.toHexString() : null;

/** Whether the shop may be advertised: active, switched on and not deleted. Dispatch and wave planning both read it. */
export function isShopActive(
  establishment: Record<string, unknown> | null,
): establishment is Record<string, unknown> {
  return (
    establishment?.['status'] === EstablishmentStatus.ACTIVE &&
    establishment['isActive'] === true &&
    establishment['isDeleted'] !== true
  );
}

/** The shop's owner and the offer's merchant, once each: never told about their own offer. */
export function ownerIdsOf(
  offer: Record<string, unknown>,
  establishment: Record<string, unknown>,
): string[] {
  return [idOf(establishment['ownerId']), idOf(offer['merchantId'])].filter(
    (id, index, all): id is string => id !== null && all.indexOf(id) === index,
  );
}

/**
 * Everything the push may say, from the offer and its shop as they are now,
 * whether or not it can be ordered (the admin preview reads this). Prices are
 * compared in cents as they print, so 7 and 7.001, or 1.11 and 1.115, are the
 * same price and print no old price.
 */
export function readFavoriteBackFacts(source: FactsSource): FactsResult {
  const { offer, establishment } = source;
  if (offer === null || offer['isDeleted'] === true) {
    return { ok: false, reason: 'offer_gone' };
  }
  if (!isShopActive(establishment)) {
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
    !hasVisibleCharacter(shopName) ||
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
  const ownerIds = ownerIdsOf(offer, establishment);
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
