/**
 * The offer heart: its favourite, read from the id set every card shares, and
 * written through `useFavoriteWrite`, which holds the optimistic, offline,
 * gone-offer and consent-sheet rules shared with "Follow shop".
 *
 * `remove` sets "not a favourite" whatever the heart shows: the Favorites
 * list's card for a deleted offer, whose heart the ids may not hold.
 */

import { type QueryClient } from '@tanstack/react-query';

import {
  NEARBY_OFFERS_QUERY_ROOT,
  OFFERS_QUERY_ROOT,
} from '@/features/offers/hooks/offerQueryRoots';
import { type FocusReturn } from '@/features/notifications/services/favoriteBackPrompt';

import { FavoriteType } from '../types';

import { favoriteKeys } from './favoriteKeys';
import { withFavorite } from './queuedFavorites';
import { useIsFavorite } from './useFavoriteIds';
import { type FavoriteKind, useFavoriteWrite } from './useFavoriteWrite';

const NO_IDS: readonly string[] = [];

/**
 * Show one offer in or out of the favourite ids, leaving every other offer as
 * the cache has it. Before the ids have loaded, the patch is all the cache
 * holds, so it is marked stale: the next screen to read it fetches the rest
 * instead of trusting one id for as long as the ids stay fresh.
 */
function showFavorite(queryClient: QueryClient, offerId: string, isFavorite: boolean): void {
  const loaded = queryClient.getQueryData(favoriteKeys.ids()) !== undefined;
  queryClient.setQueryData<readonly string[]>(favoriteKeys.ids(), current =>
    withFavorite(current ?? NO_IDS, offerId, isFavorite),
  );
  if (!loaded) {
    void queryClient.invalidateQueries({ queryKey: favoriteKeys.ids(), refetchType: 'none' });
  }
}

/** An offer's favourite: the heart. Read from the one id set every card shares. */
const OFFER_FAVORITE: FavoriteKind = Object.freeze({
  type: FavoriteType.OFFER,
  queryKey: () => favoriteKeys.ids(),
  show: showFavorite,
  listsShowingIt: Object.freeze([OFFERS_QUERY_ROOT, NEARBY_OFFERS_QUERY_ROOT]),
  copy: Object.freeze({
    failed: 'favorites.failedToUpdate',
    gone: 'favorites.offerGone',
    goneHint: 'favorites.offerGoneHint',
    queuedOn: 'favorites.addedToFavorites',
    queuedOff: 'favorites.removedFromFavorites',
  }),
  announcesSave: true,
});

/**
 * @param returnFocus the heart that toggles: the first-save consent sheet
 *   sends a screen reader's focus back to it on close.
 */
export const useFavoriteToggle = (
  offerId: string,
  offerName?: string,
  offerImage?: string,
  returnFocus?: FocusReturn,
) => {
  const isFavorite = useIsFavorite(offerId);
  const { toggle, remove, isLoading } = useFavoriteWrite(OFFER_FAVORITE, offerId, isFavorite, {
    itemName: offerName,
    itemImage: offerImage,
    returnFocus,
  });

  return { isFavorite, toggle, remove, isLoading };
};
