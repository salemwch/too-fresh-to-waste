import { favoriteBackMessage } from './favorite-back/favorite-back.message';
import type { MessageDefinition } from './message-definition';

/** Every message the engine sends. A new type is one entry here and its own folder. */
export const MESSAGE_CATALOGUE: readonly MessageDefinition<never>[] = [favoriteBackMessage];
