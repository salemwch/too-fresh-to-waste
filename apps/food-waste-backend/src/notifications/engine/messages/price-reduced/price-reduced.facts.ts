import { isBelowDayStart } from '@foodwaste/shared';
import { Types } from 'mongoose';

import { isRecord } from '../../../../common/utils/is-record.util';
import {
  type FactsReason,
  favoriteBackFactsOf,
  hasVisibleCharacter,
  sanitizeShopName,
} from '../favorite-back/favorite-back.facts';
import type { OfferSource } from '../offer-source';

/**
 * What a price-reduced push may say, re-read from MongoDB at dispatch
 * (price-reduced-facts.loader builds it). Nothing here comes from planning time.
 */
export interface PriceReducedFacts {
  offerId: string;
  /** The shop whose saved favourites are told. */
  shopId: string;
  /** Sanitised, not yet cut to length. */
  shopName: string;
  /** The bag's name (the offer's title), sanitised, not yet cut to length. */
  bagName: string;
  /** The current price (`pricing.discountedPrice`), below the day's starting price. */
  newPrice: number;
  currency: string;
  pickupFrom: Date;
  pickupUntil: Date;
  /** The shop's owner and the offer's merchant: never told about their own offer. */
  ownerIds: readonly string[];
}

export type PriceReducedFactsReason = FactsReason | 'price_not_reduced';

export type PriceReducedFactsResult =
  { ok: true; facts: PriceReducedFacts } | { ok: false; reason: PriceReducedFactsReason };

/**
 * The day's starting price (`dynamicPricing.startPrice`, level 0), read from
 * a lean offer that may predate the field or hold anything: null when it is
 * not a positive finite number, and null once the shop set a price by hand
 * (`stoppedAt`): dynamic pricing did not lower that price, so the card says
 * nothing (`isPriceReduced`) and neither does the push.
 */
export function startPriceOf(offer: Record<string, unknown>): number | null {
  const pricing = offer['dynamicPricing'];
  if (isRecord(pricing) && pricing['stoppedAt'] instanceof Date) {
    return null;
  }
  const start = isRecord(pricing) ? pricing['startPrice'] : undefined;
  return typeof start === 'number' && Number.isFinite(start) && start > 0 ? start : null;
}

/**
 * What a dispatch requires: an offer a customer can order now, at an active
 * shop, with facts a push could print (`favoriteBackFactsOf`, the same
 * rules), a bag name, and a current price strictly below the day's starting
 * price (`price_not_reduced` otherwise: a price raised back, a start never
 * set, or an offer without dynamic pricing).
 */
export function priceReducedFactsOf(source: OfferSource, now: Date): PriceReducedFactsResult {
  const read = favoriteBackFactsOf(source, now);
  if (!read.ok) {
    return read;
  }
  // favoriteBackFactsOf answered ok, so both reads are records.
  const offer = source.offer ?? {};
  const shopId = offer['establishmentId'];
  const bagName = sanitizeShopName(offer['title']);
  if (!(shopId instanceof Types.ObjectId) || !hasVisibleCharacter(bagName)) {
    return { ok: false, reason: 'invalid_facts' };
  }
  const { facts } = read;
  if (!isBelowDayStart(facts.newPrice, startPriceOf(offer))) {
    return { ok: false, reason: 'price_not_reduced' };
  }
  return {
    ok: true,
    facts: {
      offerId: facts.offerId,
      shopId: shopId.toHexString(),
      shopName: facts.shopName,
      bagName,
      newPrice: facts.newPrice,
      currency: facts.currency,
      pickupFrom: facts.pickupFrom,
      pickupUntil: facts.pickupUntil,
      ownerIds: facts.ownerIds,
    },
  };
}
