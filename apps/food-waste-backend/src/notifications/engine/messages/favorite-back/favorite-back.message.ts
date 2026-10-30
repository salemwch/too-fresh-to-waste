import { NotificationTriggerName } from '@foodwaste/shared';

import type { MessageDefinition } from '../message-definition';

import type { FavoriteBackFacts } from './favorite-back.facts';

export const favoriteBackMessage: MessageDefinition<FavoriteBackFacts> = {
  type: NotificationTriggerName.FAVORITE_BACK,
  category: 'promotional',
  consent: 'favoriteBack',
  deliveryGuarantee: 'at-most-once',
  deepLink(facts) {
    return { trigger: NotificationTriggerName.FAVORITE_BACK, params: { offerId: facts.offerId } };
  },
};
