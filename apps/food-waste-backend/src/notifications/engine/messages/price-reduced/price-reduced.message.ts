import { NotificationTriggerName } from '@foodwaste/shared';

import type { MessageDefinition } from '../message-definition';

import type { PriceReducedFacts } from './price-reduced.facts';

export const priceReducedMessage: MessageDefinition<PriceReducedFacts> = {
  type: NotificationTriggerName.PRICE_REDUCED,
  category: 'promotional',
  // One consent, widened (owner, 2026-12-06): the favourite-back consent covers it.
  consent: 'favoriteBack',
  deliveryGuarantee: 'at-most-once',
  deepLink(facts) {
    return { trigger: NotificationTriggerName.PRICE_REDUCED, params: { offerId: facts.offerId } };
  },
};
