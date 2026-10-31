/**
 * Push alerts for one saved offer ("Alerts for this offer" on OfferDetails).
 *
 * The read is `GET /favorites/check/offer/:id`, which answers the favourite's
 * id and `pushNotifications` when the offer is saved. It runs only while the
 * heart says saved, and its key sits under `favoriteKeys.all`, so a heart tap
 * (which invalidates `all` when it settles) refreshes it.
 *
 * The write changes that one preference and nothing else:
 * `PUT /favorites/:id { preferences: { pushNotifications } }` (the server
 * merges it into the stored preferences). It is optimistic; a failure puts the
 * switch back and says so.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import Toast from 'react-native-toast-message';

import { Freshness } from '@/lib/react-query/freshness';
import { Logger } from '@/utils/logger';
import { ERROR_TOAST_STAYS } from '@/utils/toastTiming';

import { favoritesService } from '../services';
import { FavoriteType, type CheckFavoriteResponse } from '../types';

import { favoriteKeys } from './favoriteKeys';

/** The saved favourite's alerts, or undefined while loading, on failure, or when not saved. */
export interface OfferAlerts {
  readonly favoriteId: string;
  readonly pushNotifications: boolean;
}

function toOfferAlerts(check: CheckFavoriteResponse): OfferAlerts | null {
  if (!check.isFavorite || check.favoriteId === undefined) return null;
  // Absent means never set: the server's default is on.
  return { favoriteId: check.favoriteId, pushNotifications: check.pushNotifications !== false };
}

export function useOfferAlerts(offerId: string, enabled: boolean) {
  return useQuery({
    queryKey: favoriteKeys.check(FavoriteType.OFFER, offerId),
    queryFn: ({ signal }) => favoritesService.getFavoriteCheck(FavoriteType.OFFER, offerId, signal),
    select: toOfferAlerts,
    enabled,
    staleTime: Freshness.SHORT,
  });
}

export function useSetOfferAlerts(offerId: string) {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  const key = favoriteKeys.check(FavoriteType.OFFER, offerId);

  return useMutation({
    mutationFn: async ({
      favoriteId,
      pushNotifications,
    }: {
      favoriteId: string;
      pushNotifications: boolean;
    }) => {
      await favoritesService.updateFavorite(favoriteId, { preferences: { pushNotifications } });
    },

    onMutate: async ({ pushNotifications }) => {
      // A refetch landing after the patch would put the old value back.
      await queryClient.cancelQueries({ queryKey: key });
      const previous = queryClient.getQueryData<CheckFavoriteResponse>(key);
      if (previous?.isFavorite === true) {
        queryClient.setQueryData<CheckFavoriteResponse>(key, { ...previous, pushNotifications });
      }
      return { previous };
    },

    onError: (error, _vars, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData<CheckFavoriteResponse>(key, context.previous);
      }
      Logger.error('Offer alerts update failed, rolling back', { offerId }, error as Error);
      Toast.show({
        type: 'error',
        text1: t('favorites.failedToUpdate'),
        text2: t('favorites.checkConnection'),
        ...ERROR_TOAST_STAYS,
      });
    },
  });
}
