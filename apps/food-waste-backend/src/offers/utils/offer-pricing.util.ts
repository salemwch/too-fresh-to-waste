import { discountPercentOf, isOfferDiscountAllowed } from '@foodwaste/shared';
import { BadRequestException } from '@nestjs/common';

import { appError } from '../../common/errors';
import { Currency } from '../schemas/offer.schema';

/** An offer's price as stored: the discount is computed here, the currency is fixed. */
export interface OfferPricing {
  originalPrice: number;
  discountedPrice: number;
  discountPercentage: number;
  currency: Currency;
}

/**
 * The pricing rule every offer and every Surprise Bag listing obeys: both
 * prices given, the discounted one lower, a discount of 40 to 90 % rounded
 * to the whole percent (`discountPercentOf` and `OFFER_DISCOUNT_PERCENT` in
 * @foodwaste/shared, the rule a client checks a price by). The percentage is
 * computed here, never taken from the client, and the currency is always TND.
 *
 * @throws BadRequestException OFFER_PRICES_REQUIRED, OFFER_PRICE_ORDER,
 *         OFFER_DISCOUNT_OUT_OF_RANGE
 */
export function validatedOfferPricing(pricing: Partial<OfferPricing>): OfferPricing {
  if (!pricing.originalPrice || !pricing.discountedPrice) {
    throw new BadRequestException(appError('OFFER_PRICES_REQUIRED'));
  }

  if (pricing.discountedPrice >= pricing.originalPrice) {
    throw new BadRequestException(appError('OFFER_PRICE_ORDER'));
  }

  const discountPercentage = discountPercentOf(pricing.originalPrice, pricing.discountedPrice);

  if (!isOfferDiscountAllowed(discountPercentage)) {
    throw new BadRequestException(
      appError('OFFER_DISCOUNT_OUT_OF_RANGE', { discount: discountPercentage }),
    );
  }

  return {
    originalPrice: pricing.originalPrice,
    discountedPrice: pricing.discountedPrice,
    discountPercentage,
    currency: Currency.TND,
  };
}
