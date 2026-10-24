/**
 * Favourite writes not yet on the server, as the heart should show them.
 *
 * A queued or running write is the user's latest word on that offer, so it
 * wins over any server snapshot fetched before it landed: a startup refetch,
 * or one that races the flush on reconnect. Items an older build queued carry
 * no intent (a bare toggle) and are left to the server's answer.
 */

import type { QueueItem } from '@/services/OfflineWriteQueue';

type QueuedFavorite = QueueItem<'FAVORITE_TOGGLE'>;

/** The queue id of an offer's favourite write: one per offer, last intent wins. */
export const favoriteQueueId = (offerId: string): string => `FAVORITE_TOGGLE:${offerId}`;

/** `ids` with `itemId` in or out, as a new array; the same array if already so. */
export function withFavorite(
  ids: readonly string[],
  itemId: string,
  isFavorite: boolean,
): readonly string[] {
  if (ids.includes(itemId) === isFavorite) return ids;
  return isFavorite ? [...ids, itemId] : ids.filter(id => id !== itemId);
}

/** `ids` with each write still running (item id to the state it sets) applied. */
export function withFavoritesBeingSet(
  ids: readonly string[],
  beingSet: ReadonlyMap<string, boolean>,
): readonly string[] {
  let shown = ids;
  for (const [itemId, isFavorite] of beingSet) shown = withFavorite(shown, itemId, isFavorite);
  return shown;
}

/** The server's ids with every queued intent applied over them. */
export function withQueuedFavorites(
  serverIds: readonly string[],
  queued: readonly QueuedFavorite[],
): readonly string[] {
  return queued.reduce(
    (ids, item) =>
      item.payload.isFavorite === undefined
        ? ids
        : withFavorite(ids, item.payload.offerId, item.payload.isFavorite),
    serverIds,
  );
}
