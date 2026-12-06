import type { NotificationRouteTrigger } from '@foodwaste/shared';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { FavoriteBackFactsLoader } from './favorite-back/favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from './favorite-back/favorite-back-recipient.check';
import { favoriteBackHandler } from './favorite-back/favorite-back.handler';
import type { MessageHandler } from './message-handler';
import { PriceReducedFactsLoader } from './price-reduced/price-reduced-facts.loader';
import { PriceReducedRecipientCheck } from './price-reduced/price-reduced-recipient.check';
import { priceReducedHandler } from './price-reduced/price-reduced.handler';

/**
 * The engine's message types, one handler each, keyed by the row's `type`.
 * Typed over every registered route (`NOTIFICATION_ROUTES`), so a route
 * added without a handler does not compile; `MESSAGE_CATALOGUE` lists the
 * same definitions, and notification-routes.spec.ts checks that routes,
 * catalogue and handlers agree.
 */
@Injectable()
export class EngineMessageHandlers {
  readonly byType: Readonly<Record<NotificationRouteTrigger, MessageHandler>>;

  constructor(
    favoriteBackFacts: FavoriteBackFactsLoader,
    favoriteBackRecipients: FavoriteBackRecipientCheck,
    priceReducedFacts: PriceReducedFactsLoader,
    priceReducedRecipients: PriceReducedRecipientCheck,
    config: ConfigService,
  ) {
    this.byType = Object.freeze({
      favorite_back: favoriteBackHandler(favoriteBackFacts, favoriteBackRecipients, config),
      price_reduced: priceReducedHandler(priceReducedFacts, priceReducedRecipients, config),
    });
  }

  /** The handler of a stored row's type; undefined for a type no handler serves. */
  of(type: string): MessageHandler | undefined {
    return Object.prototype.hasOwnProperty.call(this.byType, type)
      ? this.byType[type as NotificationRouteTrigger]
      : undefined;
  }
}
