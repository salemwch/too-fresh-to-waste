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
 * prices given, the discounted one lower, a discount of 40 to 90 %. The
 * percentage is computed here, never taken from the client, and the currency
 * is always TND.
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

  const discountPercentage = Math.round(
    ((pricing.originalPrice - pricing.discountedPrice) / pricing.originalPrice) * 100,
  );

  if (discountPercentage < 40 || discountPercentage > 90) {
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
