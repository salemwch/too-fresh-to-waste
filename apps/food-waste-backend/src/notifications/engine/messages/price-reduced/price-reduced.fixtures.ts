import { APP_LOCALES } from '../../../../common/i18n/request-locale';
import { FIXTURE_NOW, FIXTURE_SHOP_NAMES, pickups } from '../favorite-back/favorite-back.fixtures';

import type { PriceReducedFacts } from './price-reduced.facts';
import type { PriceReducedChoice } from './price-reduced.render';

/** The longest price a real offer plausibly prints (favourite-back's own bound): "99999.99 TND". */
const WORST_PRICE = 99999.99;

export interface PriceReducedWorstCase {
  facts: PriceReducedFacts;
  choice: PriceReducedChoice;
}

/**
 * 3 locales x 2 shop names x 2 bag names x 3 pickup days = 36: names of 40
 * graphemes (an emoji and a combining mark inside), longer than either is cut
 * to, Latin and Arabic, at the longest price.
 */
export function priceReducedWorstCases(): PriceReducedWorstCase[] {
  const names = Object.values(FIXTURE_SHOP_NAMES);
  return APP_LOCALES.flatMap(locale =>
    names.flatMap(shopName =>
      names.flatMap(bagName =>
        pickups(locale).map(pickup => ({
          facts: {
            offerId: '000000000000000000000000',
            shopId: '000000000000000000000001',
            shopName,
            bagName,
            newPrice: WORST_PRICE,
            currency: 'TND',
            pickupFrom: pickup.from,
            pickupUntil: pickup.until,
            ownerIds: [],
          },
          choice: { locale, now: FIXTURE_NOW },
        })),
      ),
    ),
  );
}
