/**
 * Favourite writes, for every kind of favourite the app writes: an offer (the
 * heart) and a shop ("Follow shop"). One copy of the write rules; what differs
 * by kind (the cache the control reads, the copy, the "saved" toast) comes in
 * as a `FavoriteKind`.
 *
 * The optimistic contract:
 *   1. the control flips before the request leaves  → onMutate
 *   2. it goes back if the request fails             → onError, this item only
 *   3. a second tap waits for the first              → isPending; writes from
 *      any control or the queue to one item run in turn (`setFavorite`)
 *   4. offline taps are queued, not sent             → queue branch below
 *   5. an item deleted meanwhile is said to be gone  → onError (404 with
 *      OFFER_NOT_FOUND / ESTABLISHMENT_NOT_FOUND), and its lists refetched
 *   6. a favourite saved online (never a removal) raises the first-save consent
 *      sheet's signal; the sheet decides whether to ask (once, not after an
 *      answer, not when granted: FavoriteBackConsentHost)
 *
 * `remove` sets "not a favourite" whatever the control shows: the Favorites
 * list's card for a deleted offer, whose heart the ids may not hold.
 *
 * Every write sets the state the control now shows, never a toggle relative to
 * the server: the server may not hold what the control showed (changed on
 * another device, a write still queued), and a toggle would then do the
 * opposite. While an item has a write in the offline queue, the queue stays its
 * only writer, or that older write would land after this one and undo it;
 * while storage is locked in recovery that holds for every item, as the queue
 * on disk cannot be read. On that path a tap replaces the queued write, and a
 * failure leaves it queued for the next flush instead of going back.
 *
 * Signed out, the queue keeps nothing ('not-saved'), so an offline tap is left
 * undone and said; an online one is refused by the server and rolled back.
 */

import { useNavigation } from '@react-navigation/native';
import {
  type QueryClient,
  type QueryKey,
  useMutation,
  useQueryClient,
} from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';
import Toast from 'react-native-toast-message';

import {
  favoriteBackPrompt,
  type FocusReturn,
} from '@/features/notifications/services/favoriteBackPrompt';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';
import { offlineWriteQueue } from '@/services/OfflineWriteQueue';
import { apiErrorCodeOf, httpStatusOf } from '@/utils/errorChain';
import { ERROR_TOAST_STAYS, SUCCESS_TOAST_MS } from '@/utils/toastTiming';
import { Logger } from '@/utils/logger';
import { offlineManager } from '@/utils/offlineManager';

import { favoritesService } from '../services';
import { type FavoriteType } from '../types';

import { favoriteKeys } from './favoriteKeys';
import { favoriteQueueId } from './queuedFavorites';

/** The kinds of favourite the app writes. */
export type WrittenFavoriteType = FavoriteType.OFFER | FavoriteType.ESTABLISHMENT;

/** The i18n keys a kind's messages use. */
interface FavoriteKindCopy {
  /** A write that failed (text2 is always "check your connection"). */
  readonly failed: string;
  /** The item was deleted since it was shown. */
  readonly gone: string;
  readonly goneHint: string;
  /** Queued offline, as "added" / "removed" (text2: "will sync when online"). */
  readonly queuedOn: string;
  readonly queuedOff: string;
}

/** Everything a favourite of one kind does differently: the rest is shared. */
export interface FavoriteKind {
  readonly type: WrittenFavoriteType;
  /** The cache the control reads; a refetch of it is stopped before the patch. */
  readonly queryKey: (itemId: string) => QueryKey;
  /** Show this item as a favourite or not in that cache, and nothing else. */
  readonly show: (queryClient: QueryClient, itemId: string, isFavorite: boolean) => void;
  /** The lists still showing an item that turned out to be gone. */
  readonly listsShowingIt: readonly QueryKey[];
  readonly copy: FavoriteKindCopy;
  /** "Added to Favorites, tap to view" after a save (the heart only). */
  readonly announcesSave: boolean;
}

/**
 * The backend's answer to adding a favourite of an offer (or establishment)
 * that no longer exists or was deleted (favorites.service assertCanBeFavorited).
 */
const ITEM_GONE_CODES: ReadonlySet<string> = new Set([
  'OFFER_NOT_FOUND',
  'ESTABLISHMENT_NOT_FOUND',
]);

/**
 * True when the write failed because the item is gone. Read the way the
 * offline queue reads a refusal (utils/errorChain): a 4xx reaches here as the
 * raw AxiosError, or wrapped by a service, with the code in the reply's body.
 */
const isItemGone = (error: unknown): boolean => {
  const code = apiErrorCodeOf(error);
  return httpStatusOf(error) === 404 && code !== undefined && ITEM_GONE_CODES.has(code);
};

export interface FavoriteWriteOptions {
  readonly itemName?: string | undefined;
  readonly itemImage?: string | undefined;
  /** The control that was tapped: the consent sheet sends focus back to it on close. */
  readonly returnFocus?: FocusReturn | undefined;
}

/**
 * Write one item's favourite. `isFavorite` is what the control shows now (read
 * by the caller from `kind.queryKey`'s cache), so `toggle` asks for the other.
 */
export const useFavoriteWrite = (
  kind: FavoriteKind,
  itemId: string,
  isFavorite: boolean,
  { itemName, itemImage, returnFocus }: FavoriteWriteOptions = {},
) => {
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  const { t } = useTranslation();

  const mutation = useMutation({
    // onError says the failure itself: no second, generic toast from the app's
    // mutation cache (performance.md "Answer at once").
    meta: OWN_ERROR_UI_META,
    mutationFn: async (isFavoriteNext: boolean) => {
      await favoritesService.setFavorite(kind.type, itemId, isFavoriteNext, itemName, itemImage);
    },

    onMutate: async (isFavoriteNext: boolean) => {
      // Stop an in-flight refetch from landing after the patch and undoing it.
      await queryClient.cancelQueries({ queryKey: kind.queryKey(itemId) });

      kind.show(queryClient, itemId, isFavoriteNext);
    },

    onError: (error, isFavoriteNext) => {
      // Put back this item only. Restoring a snapshot of the whole set would
      // also undo any other item changed while this request ran.
      kind.show(queryClient, itemId, !isFavoriteNext);

      if (isItemGone(error)) {
        // Deleted since it was shown: say so, not "check your connection",
        // and refetch the lists still showing it (onSettled refetches the
        // favourites). Not an app fault, so a warning rather than an error.
        Logger.warn(`Favorite refused: the ${kind.type} is gone`, { itemId });
        for (const queryKey of kind.listsShowingIt) {
          void queryClient.invalidateQueries({ queryKey });
        }
        Toast.show({
          type: 'error',
          text1: t(kind.copy.gone),
          text2: t(kind.copy.goneHint),
          ...ERROR_TOAST_STAYS,
        });
        return;
      }

      Logger.error('Favorite toggle failed, rolling back', { itemId }, error as Error);
      Toast.show({
        type: 'error',
        text1: t(kind.copy.failed),
        text2: t('favorites.checkConnection'),
        ...ERROR_TOAST_STAYS,
      });
    },

    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: favoriteKeys.all });
    },
  });

  const { isPending, mutateAsync } = mutation;

  /** Make this item a favourite or not, as the user just asked. */
  const write = useCallback(
    async (isFavoriteNext: boolean) => {
      if (isPending) {
        Logger.warn('Toggle already in progress', { itemId });
        return;
      }

      const isOffline = offlineManager.isOffline();

      /** Saved online: the toast (the heart's), then the consent sheet's signal (it decides). */
      const saidSaved = (): void => {
        if (kind.announcesSave) {
          Toast.show({
            type: 'success',
            text1: t('favorites.addedToFavorites'),
            text2: t('favorites.savedTapToView', {
              name: itemName ?? t('favorites.offerFallback'),
            }),
            visibilityTime: SUCCESS_TOAST_MS,
            onPress: () => {
              Toast.hide();
              navigation.dispatch({
                type: 'NAVIGATE' as const,
                payload: { name: 'MainTabs', params: { screen: 'Favorites' } },
              });
            },
          });
        }
        favoriteBackPrompt.request(returnFocus);
      };

      // Offline, or this item has a write waiting (or may have, while storage is
      // locked in recovery): hand this one to the queue, which replaces the
      // waiting one, then patch the cache so the UI is truthful about the user's
      // intent. The mutation is deliberately not used on this path: a direct
      // request would race the queued write, or be undone by it later.
      if (isOffline || offlineWriteQueue.mustQueue(favoriteQueueId(itemId))) {
        const result = offlineWriteQueue.enqueue({
          id: favoriteQueueId(itemId),
          type: 'FAVORITE_TOGGLE',
          payload: {
            favoriteType: kind.type,
            offerId: itemId,
            ...(itemName ? { offerName: itemName } : {}),
            ...(itemImage ? { offerImage: itemImage } : {}),
            isFavorite: isFavoriteNext,
          },
        });

        // Not kept (the queue is full, no account, or the write failed): leave
        // the control as it was rather than show a change that will never
        // reach the server.
        if (result === 'full') {
          Toast.show({
            type: 'error',
            text1: t('offlineQueue.full'),
            text2: t('offlineQueue.fullHint'),
            ...ERROR_TOAST_STAYS,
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
                  ...ERROR_TOAST_STAYS,
                }
              : {
                  type: 'error',
                  text1: t(kind.copy.failed),
                  text2: t('favorites.checkConnection'),
                  ...ERROR_TOAST_STAYS,
                },
          );
          return;
        }

        kind.show(queryClient, itemId, isFavoriteNext);

        if (!isOffline) {
          // Online: send it now. A failure leaves it queued for the next flush.
          void offlineWriteQueue.flush();
          // The sheet may ask before the flush confirms (PLAN.md decision 1):
          // a save that then fails stays queued and is sent again.
          if (isFavoriteNext) saidSaved();
          return;
        }

        Logger.info('Favorite queued for offline sync', { itemId });

        Toast.show({
          type: 'info',
          text1: isFavoriteNext ? t(kind.copy.queuedOn) : t(kind.copy.queuedOff),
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

      if (isFavoriteNext) saidSaved();
    },
    [
      isPending,
      mutateAsync,
      queryClient,
      navigation,
      kind,
      itemId,
      itemName,
      itemImage,
      returnFocus,
      t,
    ],
  );

  const toggle = useCallback(() => write(!isFavorite), [write, isFavorite]);
  const remove = useCallback(() => write(false), [write]);

  return { toggle, remove, isLoading: isPending };
};
