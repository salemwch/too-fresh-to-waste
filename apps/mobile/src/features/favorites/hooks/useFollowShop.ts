/**
 * "Follow shop": a favourite of type ESTABLISHMENT. Following a shop is what
 * makes someone receive its "Price reduced" notice (backend
 * `price-reduced-notice.service.ts`, shop favourites only). Owner decision
 * 2026-12-07, `.claude/work/dynamic-pricing.md`.
 *
 * Read: `GET /favorites/check/establishment/:id`, one shop at a time (the id
 * set behind the heart, `GET /favorites/ids`, holds offers only). The answer is
 * kept under `favoriteKeys.check`, under `favoriteKeys.all`, so every
 * favourite write that settles refreshes it, as the queue does when it drains.
 * As for the heart, a write still running or still queued is the user's latest
 * word and wins over a server answer fetched before it landed.
 *
 * Write: `useFavoriteWrite`, the heart's rules (optimistic, offline queue,
 * signed out, gone, the consent sheet's signal on a follow), with its own copy
 * and no "Added to Favorites" toast: the control's own label says it.
 */

import { type QueryClient, useQuery } from '@tanstack/react-query';

import { type FocusReturn } from '@/features/notifications/services/favoriteBackPrompt';
import { NEARBY_OFFERS_QUERY_ROOT } from '@/features/offers/hooks/offerQueryRoots';
import { useAppSelector } from '@/hooks/redux';
import { Freshness } from '@/lib/react-query/freshness';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { isAuthReadyForApiCalls } from '@/utils/tokenValidator';

import { favoritesService } from '../services';
import { type CheckFavoriteResponse, FavoriteType } from '../types';

import { favoriteKeys } from './favoriteKeys';
import { withFavoritesBeingSet, withQueuedFavorites } from './queuedFavorites';
import { type FavoriteKind, useFavoriteWrite } from './useFavoriteWrite';

const NOT_FOLLOWED: CheckFavoriteResponse = Object.freeze({ isFavorite: false });
const NONE: readonly string[] = Object.freeze([]);

const shopKey = (shopId: string) => favoriteKeys.check(FavoriteType.ESTABLISHMENT, shopId);

/**
 * Show one shop as followed or not. Before its answer has loaded the patch is
 * all the cache holds, so it is marked stale and the next reader fetches it.
 * An unfollow drops the favourite's id and alerts, which belong to a favourite.
 */
function showFollowed(queryClient: QueryClient, shopId: string, isFollowed: boolean): void {
  const key = shopKey(shopId);
  const loaded = queryClient.getQueryData(key) !== undefined;
  queryClient.setQueryData<CheckFavoriteResponse>(key, current =>
    isFollowed ? { ...(current ?? NOT_FOLLOWED), isFavorite: true } : NOT_FOLLOWED,
  );
  if (!loaded) void queryClient.invalidateQueries({ queryKey: key, refetchType: 'none' });
}

/** A shop's favourite: "Follow shop". */
export const SHOP_FOLLOW: FavoriteKind = Object.freeze({
  type: FavoriteType.ESTABLISHMENT,
  queryKey: shopKey,
  show: showFollowed,
  // A shop that is gone may still be a pin on the map.
  listsShowingIt: Object.freeze([NEARBY_OFFERS_QUERY_ROOT]),
  copy: Object.freeze({
    failed: 'favorites.followShop.failed',
    gone: 'favorites.followShop.gone',
    goneHint: 'favorites.followShop.goneHint',
    queuedOn: 'favorites.followShop.followed',
    queuedOff: 'favorites.followShop.unfollowed',
  }),
  announcesSave: false,
});

/** The server's answer, with a write still running or queued for this shop applied over it. */
async function readFollowed(shopId: string, signal: AbortSignal): Promise<CheckFavoriteResponse> {
  const check = await favoritesService.getFavoriteCheck(FavoriteType.ESTABLISHMENT, shopId, signal);
  const beingSet = withFavoritesBeingSet(
    check.isFavorite ? [shopId] : NONE,
    favoritesService.favoritesBeingSet(FavoriteType.ESTABLISHMENT),
  );
  const shown = withQueuedFavorites(
    beingSet,
    offlineWriteQueue.pending('FAVORITE_TOGGLE'),
    FavoriteType.ESTABLISHMENT,
  ).includes(shopId);
  if (shown === check.isFavorite) return check;
  return shown ? { ...check, isFavorite: true } : NOT_FOLLOWED;
}

const isFollowedIn = (check: CheckFavoriteResponse): boolean => check.isFavorite;

/**
 * Whether this shop is followed. Gated on auth readiness, as the heart's ids
 * are: signed out, or mid-refresh, nothing is asked and the control shows
 * "Follow shop".
 */
export function useIsShopFollowed(shopId: string): boolean {
  const authState = useAppSelector(state => state.auth);
  const { isReady } = isAuthReadyForApiCalls(authState);

  const { data } = useQuery({
    queryKey: shopKey(shopId),
    queryFn: ({ signal }) => readFollowed(shopId, signal),
    select: isFollowedIn,
    enabled: isReady && shopId.length > 0,
    // Changes only through this device's own taps, which patch the cache.
    staleTime: Freshness.LONG,
  });
  return data === true;
}

/**
 * @param returnFocus the control that was tapped: the consent sheet sends a
 *   screen reader's focus back to it on close.
 */
export const useFollowShop = (
  shopId: string,
  shopName?: string,
  shopImage?: string,
  returnFocus?: FocusReturn,
) => {
  const isFollowing = useIsShopFollowed(shopId);
  const { toggle, isLoading } = useFavoriteWrite(SHOP_FOLLOW, shopId, isFollowing, {
    itemName: shopName,
    itemImage: shopImage,
    returnFocus,
  });

  return { isFollowing, toggle, isLoading };
};
