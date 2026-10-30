import { favoriteBackMessage } from './favorite-back/favorite-back.message';
import type { MessageDefinition } from './message-definition';

/**
 * Every message type, for the specs that check each one has a registered route
 * and the params its screen reads. The engine does not read this list today:
 * it imports `favoriteBackMessage` and its loader, check, consent and
 * composer directly, so a second type needs engine wiring as well as an entry
 * here and its own folder.
 */
export const MESSAGE_CATALOGUE: readonly MessageDefinition<never>[] = [favoriteBackMessage];
