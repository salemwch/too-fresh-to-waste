import type { ConfigService } from '@nestjs/config';

import { FeatureFlag, isFeatureEnabled } from '../../../../app-config/feature-flags';
import type { EngineSettings } from '../../settings/engine-settings';
import { pickupEndsTooSoon } from '../favorite-back/favorite-back.offer-check';
import type { HandlerOfferCheck, MessageHandler } from '../message-handler';

import type { PriceReducedFactsLoader } from './price-reduced-facts.loader';
import type { PriceReducedRecipientCheck } from './price-reduced-recipient.check';
import type { PriceReducedFacts } from './price-reduced.facts';
import { priceReducedMessage } from './price-reduced.message';
import { composePriceReduced } from './price-reduced.render';

/**
 * Whether a price-reduced push about this offer may go now, before anything
 * about the person. In order: the deploy's engine switch
 * (FEATURE_FAVORITE_BACK: it also gates the consent prompt this notice relies
 * on) and the admin's `types.price_reduced` switch, before any read; the
 * facts (orderable now, active shop, a price below the day's start); the
 * pickup cutoff every promotional push obeys. The one copy of these rules:
 * dispatch and the planner (`PriceReducedNoticeService`) both call it.
 */
export async function checkPriceReducedOffer(
  facts: PriceReducedFactsLoader,
  config: ConfigService,
  offerId: string,
  settings: EngineSettings,
  now: Date,
): Promise<HandlerOfferCheck<PriceReducedFacts>> {
  if (
    !isFeatureEnabled(config, FeatureFlag.FAVORITE_BACK) ||
    !settings.types.price_reduced.enabled
  ) {
    return { ok: false, reason: 'type_disabled' };
  }
  const read = await facts.load(offerId, now);
  if (!read.ok) {
    return read;
  }
  if (pickupEndsTooSoon(read.facts.pickupUntil, now, settings)) {
    return { ok: false, reason: 'pickup_ending' };
  }
  return read;
}

/** Price-reduced as the engine runs it. */
export function priceReducedHandler(
  facts: PriceReducedFactsLoader,
  recipients: PriceReducedRecipientCheck,
  config: ConfigService,
): MessageHandler<PriceReducedFacts> {
  return {
    message: priceReducedMessage,
    async checkOffer(offerId, settings, now) {
      const checked = await checkPriceReducedOffer(facts, config, offerId, settings, now);
      return checked;
    },
    async checkRecipient(userId, read) {
      const verdict = await recipients.check(userId, read);
      return verdict;
    },
    compose(read, { locale, now }) {
      return composePriceReduced(read, { locale, now });
    },
  };
}
