import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Freshness } from '@/lib/react-query/freshness';
import { Logger } from '@/utils/logger';
import { showErrorToast } from '@/utils/toast';

import {
  notificationPreferencesService,
  type NotificationPreferences,
} from '../services/notificationPreferencesService';

/** Sibling of the consents key (`['notifications', 'consents']`); never persisted to disk. */
const NOTIFICATION_PREFERENCES_KEY = ['notifications', 'preferences'] as const;

/**
 * The one read of GET /notifications/preferences: Settings and the Profile
 * prefetch use this same entry, so a tap on Settings and the screen it opens
 * make one request between them. User-owned state the consent write also
 * changes, hence `SHORT`.
 */
const notificationPreferencesQuery = queryOptions({
  queryKey: NOTIFICATION_PREFERENCES_KEY,
  queryFn: () => notificationPreferencesService.getPreferences(),
  staleTime: Freshness.SHORT,
});

export function useNotificationPreferences() {
  return useQuery(notificationPreferencesQuery);
}

/**
 * A stable callback that starts the read before Settings opens (the
 * prefetch-on-tap pattern of `usePrefetchOrder`). Inside the freshness window
 * it does nothing.
 */
export function usePrefetchNotificationPreferences() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.prefetchQuery(notificationPreferencesQuery);
  }, [queryClient]);
}

/**
 * The master push switch. It moves at once; a failed write puts back only
 * `globalPushEnabled` (an offers category the saved-offer alerts answer
 * mirrored meanwhile stays) and says so. The server's answer replaces the
 * cached preferences.
 *
 * `networkMode: 'always'`: offline, the PATCH fails at once and goes back
 * instead of pausing with the switch disabled until the connection returns.
 */
export function useUpdatePushEnabled() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  return useMutation({
    mutationFn: (globalPushEnabled: boolean) =>
      notificationPreferencesService.updatePreferences({ globalPushEnabled }),
    networkMode: 'always',
    onMutate: async (globalPushEnabled: boolean) => {
      await queryClient.cancelQueries({ queryKey: NOTIFICATION_PREFERENCES_KEY });
      const before = queryClient.getQueryData<NotificationPreferences>(
        NOTIFICATION_PREFERENCES_KEY,
      )?.globalPushEnabled;
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
        current ? { ...current, globalPushEnabled } : current,
      );
      return { before };
    },
    onError: (error, _value, context) => {
      const before = context?.before;
      if (before !== undefined) {
        queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
          current ? { ...current, globalPushEnabled: before } : current,
        );
      }
      Logger.error(
        'Failed to update push toggle',
        undefined,
        error instanceof Error ? error : undefined,
      );
      showErrorToast(t('settings.pushUpdateFailed'));
    },
    onSuccess: (updated: NotificationPreferences) => {
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, updated);
    },
  });
}

/**
 * The saved-offer alerts answer: the server set the offers category in the
 * same write, so the cached preferences take the new value without a read.
 */
export function useMirrorOffersPush() {
  const queryClient = useQueryClient();
  return useCallback(
    (push: boolean) => {
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
        current
          ? {
              ...current,
              channels: {
                ...current.channels,
                offers: {
                  push,
                  email: current.channels.offers?.email ?? false,
                  sms: current.channels.offers?.sms ?? false,
                },
              },
            }
          : current,
      );
    },
    [queryClient],
  );
}
