/**
 * Favorite toggle — optimistic, offline-aware.
 *
 * Rewritten onto React Query's mutation lifecycle. It previously dispatched
 * `addFavoriteOptimistic`/`removeFavoriteOptimistic` into a Redux slice that
 * mirrored server data, so the same favorites existed in three places (Redux,
 * the React Query cache, and MMKV via redux-persist) and could disagree.
 *
 * The optimistic contract:
 *   1. the heart flips before the request leaves      → onMutate
 *   2. it goes back if the request fails              → onError, this offer only
 *   3. a second tap on this heart waits for the first → isPending; writes from
 *      any heart or the queue to one offer run in turn (`setFavorite`)
 *   4. offline taps are queued, not sent              → queue branch below
 *
 * Every write sets the state the heart now shows, never a toggle relative to
 * the server: the server may not hold what the heart showed (changed on another
 * device, a write still queued), and a toggle would then do the opposite.
 * While an offer has a write in the offline queue, the queue stays its only
 * writer, or that older write would land after this one and undo it; while
 * storage is locked in recovery that holds for every offer, as the queue on
 * disk cannot be read. On that path a tap replaces the queued write, and a
 * failure leaves it queued for the next flush instead of going back.
 */

import { useNavigation } from '@react-navigation/native';
import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import Toast from 'react-native-toast-message';

import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { Logger } from '@/utils/logger';
import { offlineManager } from '@/utils/offlineManager';

import { favoritesService } from '../services';
import { FavoriteType } from '../types';

import { favoriteKeys } from './favoriteKeys';
import { favoriteQueueId, withFavorite } from './queuedFavorites';
import { useIsFavorite } from './useFavoriteIds';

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

export const useFavoriteToggle = (offerId: string, offerName?: string, offerImage?: string) => {
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  const { t } = useTranslation();

  const isFavorite = useIsFavorite(offerId);

  const mutation = useMutation({
    mutationFn: async (isFavoriteNext: boolean) => {
      await favoritesService.setFavorite(
        FavoriteType.OFFER,
        offerId,
        isFavoriteNext,
        offerName,
        offerImage,
      );
    },

    onMutate: async (isFavoriteNext: boolean) => {
      // Stop an in-flight refetch from landing after the patch and undoing it.
      await queryClient.cancelQueries({ queryKey: favoriteKeys.ids() });

      showFavorite(queryClient, offerId, isFavoriteNext);
    },

    onError: (error, isFavoriteNext) => {
      Logger.error('Favorite toggle failed, rolling back', { offerId }, error as Error);

      // Put back this offer only. Restoring a snapshot of the whole set would
      // also undo any other offer changed while this request ran.
      showFavorite(queryClient, offerId, !isFavoriteNext);

      Toast.show({
        type: 'error',
        text1: t('favorites.failedToUpdate'),
        text2: t('favorites.checkConnection'),
        visibilityTime: 4000,
      });
    },

    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    },
  });

  const { isPending, mutateAsync } = mutation;

  const toggle = useCallback(async () => {
    if (isPending) {
      Logger.warn('Toggle already in progress', { offerId });
      return;
    }

    const wasFavorite = isFavorite;
    const isFavoriteNext = !wasFavorite;
    const isOffline = offlineManager.isOffline();

    const showSaved = (): void => {
      Toast.show({
        type: 'success',
        text1: t('favorites.addedToFavorites'),
        text2: t('favorites.savedTapToView', { name: offerName ?? t('favorites.offerFallback') }),
        visibilityTime: 4000,
        onPress: () => {
          Toast.hide();
          navigation.dispatch({
            type: 'NAVIGATE' as const,
            payload: { name: 'MainTabs', params: { screen: 'Favorites' } },
          });
        },
      });
    };

    // Offline, or this offer has a write waiting (or may have, while storage is
    // locked in recovery): hand this one to the queue, which replaces the
    // waiting one, then patch the cache so the UI is truthful about the user's
    // intent. The mutation is deliberately not used on this path: a direct
    // request would race the queued write, or be undone by it later.
    if (isOffline || offlineWriteQueue.mustQueue(favoriteQueueId(offerId))) {
      const result = offlineWriteQueue.enqueue({
        id: favoriteQueueId(offerId),
        type: 'FAVORITE_TOGGLE',
        payload: {
          favoriteType: FavoriteType.OFFER,
          offerId,
          ...(offerName ? { offerName } : {}),
          ...(offerImage ? { offerImage } : {}),
          isFavorite: isFavoriteNext,
        },
      });

      // Not kept (the queue is full, no account, or the write failed): leave
      // the heart as it was rather than show a change that will never reach
      // the server.
      if (result === 'full') {
        Toast.show({
          type: 'error',
          text1: t('offlineQueue.full'),
          text2: t('offlineQueue.fullHint'),
          visibilityTime: 4000,
        });
        return;
      }
      if (result === 'not-saved') {
        Toast.show(
          isOffline
            ? {
                type: 'error',
                text1: t('favorites.offlineNotSaved'),
                text2: t('favorites.offlineNotSavedHint'),
                visibilityTime: 4000,
              }
            : {
                type: 'error',
                text1: t('favorites.failedToUpdate'),
                text2: t('favorites.checkConnection'),
                visibilityTime: 4000,
              },
        );
        return;
      }

      showFavorite(queryClient, offerId, isFavoriteNext);

      if (!isOffline) {
        // Online: send it now. A failure leaves it queued for the next flush.
        void offlineWriteQueue.flush();
        if (isFavoriteNext) showSaved();
        return;
      }

      Logger.info('Favorite queued for offline sync', { offerId });

      Toast.show({
        type: 'info',
        text1: wasFavorite ? t('favorites.removedFromFavorites') : t('favorites.addedToFavorites'),
        text2: t('favorites.willSyncOnline'),
        visibilityTime: 3000,
      });

      return;
    }

    try {
      await mutateAsync(isFavoriteNext);
    } catch {
      // onError has already rolled back and told the user; mutateAsync rethrows
      // by design and there is nothing further for the caller to do.
      return;
    }

    if (isFavoriteNext) showSaved();
  }, [
    isPending,
    mutateAsync,
    queryClient,
    navigation,
    offerId,
    offerName,
    offerImage,
    isFavorite,
    t,
  ]);

  return {
    isFavorite,
    toggle,
    isLoading: isPending,
  };
};
