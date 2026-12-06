import type { ConfigService } from '@nestjs/config';

import { FeatureFlag, isFeatureEnabled } from '../../../../app-config/feature-flags';
import type { MessageHandler } from '../message-handler';

import type { FavoriteBackFactsLoader } from './favorite-back-facts.loader';
import type { FavoriteBackRecipientCheck } from './favorite-back-recipient.check';
import type { FavoriteBackFacts } from './favorite-back.facts';
import { favoriteBackMessage } from './favorite-back.message';
import { checkFavoriteBackOffer } from './favorite-back.offer-check';
import { composeFavoriteBack } from './favorite-back.render';

/** Favourite-back as the engine runs it: the same calls the engine made before it chose by type. */
export function favoriteBackHandler(
  facts: FavoriteBackFactsLoader,
  recipients: FavoriteBackRecipientCheck,
  config: ConfigService,
): MessageHandler<FavoriteBackFacts> {
  return {
    message: favoriteBackMessage,
    async checkOffer(offerId, settings, now) {
      const checked = await checkFavoriteBackOffer({
        featureOn: isFeatureEnabled(config, FeatureFlag.FAVORITE_BACK),
        settings,
        now,
        facts: async () => {
          const read = await facts.load(offerId, now);
          return read;
        },
      });
      return checked;
    },
    async checkRecipient(userId, read) {
      const verdict = await recipients.check(userId, read);
      return verdict;
    },
    compose(read, { locale, now, settings, copy }) {
      return composeFavoriteBack(
        read,
        { locale, now, scarcityMaxLeft: settings.scarcityMaxLeft },
        copy.favorite_back,
      );
    },
  };
}
