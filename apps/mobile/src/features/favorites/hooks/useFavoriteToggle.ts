/**
 * Favorite toggle — optimistic, offline-aware.
 *
 * Rewritten onto React Query's mutation lifecycle. It previously dispatched
 * `addFavoriteOptimistic`/`removeFavoriteOptimistic` into a Redux slice that
 * mirrored server data, so the same favorites existed in three places (Redux,
 * the React Query cache, and MMKV via redux-persist) and could disagree.
 *
 * The optimistic contract is unchanged:
 *   1. the heart flips before the request leaves      → onMutate
 *   2. it rolls back if the request fails             → onError + snapshot
 *   3. a second toggle cannot race the first          → isPending
 *   4. offline toggles are queued, not sent           → offline branch below
 *
 * Every write sets the state the heart now shows, never a toggle relative to
 * the server: the server may not hold what the heart showed (changed on another
 * device, a write still queued), and a toggle would then do the opposite.
 * While an offer has a write in the offline queue, the queue stays its only
 * writer, or that older write would land after this one and undo it.
 */

import { useNavigation } from '@react-navigation/native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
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

      const previous = queryClient.getQueryData<readonly string[]>(favoriteKeys.ids());
      queryClient.setQueryData<readonly string[]>(favoriteKeys.ids(), current =>
        withFavorite(current ?? NO_IDS, offerId, isFavoriteNext),
      );

      return { previous };
    },

    onError: (error, _vars, context) => {
      Logger.error('Favorite toggle failed, rolling back', { offerId }, error as Error);

      // Restore the exact snapshot rather than re-toggling: a plain re-toggle
      // would be wrong if anything else changed the set meanwhile.
      if (context?.previous !== undefined) {
        queryClient.setQueryData(favoriteKeys.ids(), context.previous);
      }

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

    // Offline, or this offer already has a write waiting: hand this one to the
    // queue, which replaces the waiting one, then patch the cache so the UI is
    // truthful about the user's intent. The mutation is deliberately not used
    // on this path: a direct request would race the queued write.
    if (isOffline || offlineWriteQueue.isQueued(favoriteQueueId(offerId))) {
      const queued = offlineWriteQueue.enqueue({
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

      // Not saved (storage in recovery, or the write failed): leave the heart
      // as it was rather than show a change that will never reach the server.
      if (!queued) {
        Toast.show({
          type: 'error',
          text1: t('favorites.offlineNotSaved'),
          text2: t('favorites.offlineNotSavedHint'),
          visibilityTime: 4000,
        });
        return;
      }

      queryClient.setQueryData<readonly string[]>(favoriteKeys.ids(), current =>
        withFavorite(current ?? NO_IDS, offerId, isFavoriteNext),
      );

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
