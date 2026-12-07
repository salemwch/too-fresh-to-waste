import { DYNAMIC_PRICING, dynamicPriceLevels, type DynamicPricingRefusal } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';

import { appError, type ErrorCode } from '../../common/errors';

/** A listing's dynamic pricing as stored; absent reads as off. */
export interface DynamicPricingSetting {
  enabled: boolean;
  deepestDiscount: number;
}

/** What a listing that never set it reads as: off, with the suggested deepest discount. */
export const DYNAMIC_PRICING_OFF: Readonly<DynamicPricingSetting> = Object.freeze({
  enabled: false,
  deepestDiscount: DYNAMIC_PRICING.defaultDeepestDiscount,
});

/**
 * The code each refusal is answered with. `invalid_price` and
 * `start_out_of_range` cannot be reached from a route: the bag's price passed
 * `validatedOfferPricing` first, which refuses both with these same codes.
 */
const REFUSAL_CODES: Readonly<Record<DynamicPricingRefusal, ErrorCode>> = {
  invalid_price: 'OFFER_PRICE_ORDER',
  start_out_of_range: 'OFFER_DISCOUNT_OUT_OF_RANGE',
  deepest_out_of_range: 'DYNAMIC_PRICE_DEEPEST_RANGE',
  deepest_not_deeper: 'DYNAMIC_PRICE_NOT_DEEPER',
};

interface BagPrice {
  originalPrice: number;
  discountedPrice: number;
}

/**
 * Refuses a setting the bag's price cannot honour while it is on
 * (`dynamicPriceLevels`). A setting that is off is kept as sent, whatever
 * its deepest discount, once that is in range: the shop may store its choice
 * before it switches it on.
 *
 * @throws BadRequestException DYNAMIC_PRICE_DEEPEST_RANGE, DYNAMIC_PRICE_NOT_DEEPER
 */
export function assertDynamicPricingFits(
  pricing: BagPrice | undefined,
  setting: DynamicPricingSetting,
): void {
  const { deepestDiscount } = setting;
  if (
    !Number.isInteger(deepestDiscount) ||
    deepestDiscount < DYNAMIC_PRICING.minDeepestDiscount ||
    deepestDiscount > DYNAMIC_PRICING.maxDeepestDiscount
  ) {
    throw new BadRequestException(appError('DYNAMIC_PRICE_DEEPEST_RANGE'));
  }
  if (!setting.enabled || !pricing) {
    return;
  }
  const result = dynamicPriceLevels(
    pricing.originalPrice,
    pricing.discountedPrice,
    deepestDiscount,
  );
  if (!result.ok) {
    throw new BadRequestException(appError(REFUSAL_CODES[result.reason]));
  }
}

/** A day offer's dynamic pricing, as it is copied at publication and stepped by the sweep. */
export interface OfferDynamicPricingState {
  startPrice: number;
  deepestDiscount: number;
  /** The five prices, level 0 first (`dynamicPriceLevels`). */
  levels: number[];
  level: number;
  checkpoint: number;
}

/**
 * The dynamic pricing a listing's day offer starts with, or null when the
 * listing has it off or its price cannot honour it (a stored listing is
 * judged on write, so the second is not expected; the day then sells at the
 * bag's own price, never lower than the rule allows).
 */
export function dayDynamicPricing(
  pricing: BagPrice,
  setting: DynamicPricingSetting | undefined,
): OfferDynamicPricingState | null {
  if (!setting?.enabled) {
    return null;
  }
  const result = dynamicPriceLevels(
    pricing.originalPrice,
    pricing.discountedPrice,
    setting.deepestDiscount,
  );
  if (!result.ok) {
    return null;
  }
  return {
    startPrice: pricing.discountedPrice,
    deepestDiscount: setting.deepestDiscount,
    levels: result.levels.map(level => level.price),
    level: 0,
    checkpoint: 0,
  };
}
