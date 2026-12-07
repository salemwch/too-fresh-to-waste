import { favoriteBackMessage } from './favorite-back/favorite-back.message';
import type { MessageDefinition } from './message-definition';
import { priceReducedMessage } from './price-reduced/price-reduced.message';

/**
 * Every message type, for the specs that check each one has a registered
 * route, the params its screen reads, and a handler in the engine
 * (`EngineMessageHandlers`, which holds these same definitions and is what
 * the engine reads by a row's `type`).
 */
export const MESSAGE_CATALOGUE: readonly MessageDefinition<never>[] = [
  favoriteBackMessage,
  priceReducedMessage,
];
