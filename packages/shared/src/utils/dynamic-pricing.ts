import {
  OFFER_DISCOUNT_PERCENT,
  discountPercentOf,
  isOfferDiscountAllowed,
} from './offer-discount';

/**
 * Dynamic pricing of a daily Surprise Bag (`.claude/work/dynamic-pricing.md`):
 * five price levels from the merchant's own price down to the deepest discount
 * the merchant chose, stepped down during the sale window only while bookings
 * are behind pace. The levels the merchant preview shows are the ones each
 * day is published with (both call `dynamicPriceLevels`); the server sweep
 * steps through them with `dynamicPricingStep`.
 */
export const DYNAMIC_PRICING = Object.freeze({
  levels: 5,
  defaultDeepestDiscount: 70,
  minDeepestDiscount: OFFER_DISCOUNT_PERCENT.min,
  maxDeepestDiscount: OFFER_DISCOUNT_PERCENT.max,
  /** Levels 1-4 round up to a whole 50 millimes (owner, 2026-12-06). */
  stepMillimes: 50,
} as const);

const LAST_LEVEL = DYNAMIC_PRICING.levels - 1;

/** A price in TND as whole millimes: 4.21 is 4210, and 4.2500000001 is 4250 like 4.25. */
export const millimesOf = (tnd: number): number => Math.round(tnd * 1000);

/**
 * Whether a price is strictly below the day's starting price, in whole
 * millimes: the one comparison behind the card's "Price reduced" and the
 * notice's offer check, so the two never disagree. No start: not reduced.
 */
export function isBelowDayStart(price: number, start: number | null | undefined): boolean {
  return typeof start === 'number' && millimesOf(price) < millimesOf(start);
}

/** Up to the next whole price step (50 millimes): 4210 -> 4250, 4250 -> 4250, 4260 -> 4300. */
export function roundUpToPriceStep(millimes: number): number {
  return Math.ceil(millimes / DYNAMIC_PRICING.stepMillimes) * DYNAMIC_PRICING.stepMillimes;
}

/**
 * How a level's price was reached: `start` is the merchant's own price,
 * `up` the exact level rounded up to the step, `held` the level before kept
 * because rounding up would have put this one above it.
 */
export type DynamicLevelRounding = 'start' | 'up' | 'held';

export interface DynamicPriceLevel {
  /** TND, three decimals: `priceMillimes / 1000`. */
  price: number;
  priceMillimes: number;
  /** The discount the final price gives, in whole percent (`discountPercentOf`), as an offer stores it. */
  discountPercent: number;
  rounding: DynamicLevelRounding;
}

/** Why a setup cannot be priced: the merchant is told, nothing is clamped. */
export type DynamicPricingRefusal =
  'invalid_price' | 'deepest_out_of_range' | 'start_out_of_range' | 'deepest_not_deeper';

export type DynamicPriceLevelsResult =
  { ok: true; levels: DynamicPriceLevel[] } | { ok: false; reason: DynamicPricingRefusal };

const levelOf = (
  originalMillimes: number,
  priceMillimes: number,
  rounding: DynamicLevelRounding,
): DynamicPriceLevel => ({
  price: priceMillimes / 1000,
  priceMillimes,
  discountPercent: discountPercentOf(originalMillimes, priceMillimes),
  rounding,
});

/**
 * The five levels of a bag worth `originalPrice`, starting at `startPrice`
 * (the merchant's own price, to the millime) and spread evenly down to
 * `deepestDiscount` percent off. All in whole millimes.
 *
 * Level i's exact price is `start x (4 - i) / 4 + deepest x i / 4`, rounded up
 * to the next 50 millimes. Rounding up only ever makes a discount shallower,
 * so no level passes the deepest discount. The one conflict left is a level
 * that rounding up puts above the level before: it is held at that price
 * (`held`), never rounded down. Every level therefore sits between the start
 * discount and the deepest discount, judged on the final price.
 *
 * A setup the rule cannot honour is refused with its reason, never clamped:
 * prices that are not a positive original above a positive start
 * (`invalid_price`), a deepest discount that is not a whole 40-90
 * (`deepest_out_of_range`), a start outside the offer rule
 * (`start_out_of_range`), or a deepest discount no deeper than the start
 * (`deepest_not_deeper`).
 */
export function dynamicPriceLevels(
  originalPrice: number,
  startPrice: number,
  deepestDiscount: number,
): DynamicPriceLevelsResult {
  if (!Number.isFinite(originalPrice) || !Number.isFinite(startPrice)) {
    return { ok: false, reason: 'invalid_price' };
  }
  const original = millimesOf(originalPrice);
  const start = millimesOf(startPrice);
  if (original <= 0 || start <= 0 || start >= original) {
    return { ok: false, reason: 'invalid_price' };
  }
  if (
    !Number.isInteger(deepestDiscount) ||
    deepestDiscount < DYNAMIC_PRICING.minDeepestDiscount ||
    deepestDiscount > DYNAMIC_PRICING.maxDeepestDiscount
  ) {
    return { ok: false, reason: 'deepest_out_of_range' };
  }
  if (!isOfferDiscountAllowed(discountPercentOf(original, start))) {
    return { ok: false, reason: 'start_out_of_range' };
  }
  // The deepest price is `original x (100 - deepest) / 100`; compared times 100, exactly.
  const deepestTimes100 = original * (100 - deepestDiscount);
  if (deepestTimes100 >= start * 100) {
    return { ok: false, reason: 'deepest_not_deeper' };
  }
  const levels: DynamicPriceLevel[] = [levelOf(original, start, 'start')];
  let before = start;
  for (let i = 1; i <= LAST_LEVEL; i += 1) {
    // The exact level times 4 x 100, an integer: no float decides a rounding.
    const exactTimes400 = 100 * start * (LAST_LEVEL - i) + deepestTimes100 * i;
    const roundedUp =
      Math.ceil(exactTimes400 / (400 * DYNAMIC_PRICING.stepMillimes)) *
      DYNAMIC_PRICING.stepMillimes;
    const level =
      roundedUp <= before ? levelOf(original, roundedUp, 'up') : levelOf(original, before, 'held');
    levels.push(level);
    before = level.priceMillimes;
  }
  return { ok: true, levels };
}

export interface DynamicPricingStepInput {
  /** The level the offer is at, 0-4. */
  level: number;
  /** The last fifth of the window already judged, 0 when none. */
  checkpoint: number;
  /** The sale window: when the bags went on sale, and when the pickup ends. */
  from: Date;
  until: Date;
  now: Date;
  /** Bags on sale today, and bags reserved or sold. */
  total: number;
  booked: number;
}

/**
 * What the sweep does to an offer now: null when nothing is due (before the
 * first fifth of the window, a fifth already judged, the window over or not
 * running forward); otherwise the fifth judged and the level after it. A fifth
 * steps one level down, never past the last, and only when bookings are behind
 * pace (`booked < total x fifths / 5`); a sweep that missed fifths still steps
 * one level. Never up.
 */
export function dynamicPricingStep(
  input: DynamicPricingStepInput,
): { checkpoint: number; level: number } | null {
  const { level, checkpoint, from, until, now, total, booked } = input;
  const span = until.getTime() - from.getTime();
  const elapsed = now.getTime() - from.getTime();
  if (!(span > 0) || !(elapsed >= 0) || elapsed >= span) {
    return null;
  }
  const fifth = Math.min(LAST_LEVEL, Math.floor((elapsed / span) * DYNAMIC_PRICING.levels));
  if (fifth < 1 || fifth <= checkpoint) {
    return null;
  }
  const behind = booked * DYNAMIC_PRICING.levels < total * fifth;
  return { checkpoint: fifth, level: behind ? Math.min(LAST_LEVEL, level + 1) : level };
}
