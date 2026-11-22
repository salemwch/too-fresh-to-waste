import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Freshness } from '@/lib/react-query/freshness';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';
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
    meta: OWN_ERROR_UI_META,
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
    onError: (error, value, context) => {
      const before = context?.before;
      if (before !== undefined) {
        // Only while the cache still holds this answer: never over a later one.
        queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
          current?.globalPushEnabled === value
            ? { ...current, globalPushEnabled: before }
            : current,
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
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
        landsIn(current, updated),
      );
    },
  });
}

/**
 * A driver's "New jobs near me" switch (`channels.driver_jobs.push`). Like the
 * master switch it moves at once and goes back on a failed write, but only
 * while the cache still holds this answer. It sends the whole entry: push, and the
 * other two switches as the screen has them.
 */
export function useUpdateDriverJobsPush() {
  const queryClient = useQueryClient();
  const { t } = useTranslation();
  return useMutation({
    // The whole entry, the other two as the screen has them: an API from before
    // per-switch writes stores what it is sent, and its defaults would fill in
    // any switch left out (email on).
    mutationFn: (push: boolean) => {
      const entry = queryClient.getQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY)
        ?.channels.driver_jobs;
      return notificationPreferencesService.updatePreferences({
        channels: { driver_jobs: { push, email: entry?.email ?? false, sms: entry?.sms ?? false } },
      });
    },
    networkMode: 'always',
    meta: OWN_ERROR_UI_META,
    onMutate: async (push: boolean) => {
      await queryClient.cancelQueries({ queryKey: NOTIFICATION_PREFERENCES_KEY });
      // `null`: the cache had no entry (it reads as on); a rollback removes ours.
      const before =
        queryClient.getQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY)?.channels
          .driver_jobs ?? null;
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
        current ? withDriverJobsPush(current, push) : current,
      );
      return { before };
    },
    onError: (error, push, context) => {
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current => {
        // Only while the cache still holds this answer: never over a later one.
        if (!current || context === undefined || current.channels.driver_jobs?.push !== push) {
          return current;
        }
        const { driver_jobs: _ours, ...others } = current.channels;
        return {
          ...current,
          channels: context.before === null ? others : { ...others, driver_jobs: context.before },
        };
      });
      Logger.error(
        'Failed to update driver job alerts',
        undefined,
        error instanceof Error ? error : undefined,
      );
      showErrorToast(t('settings.pushUpdateFailed'));
    },
    onSuccess: (updated: NotificationPreferences) => {
      queryClient.setQueryData<NotificationPreferences>(NOTIFICATION_PREFERENCES_KEY, current =>
        landsIn(current, updated),
      );
    },
  });
}

/**
 * The server's answer to a save, for the cache: never into a cache sign-out
 * cleared, nor into another account's preferences (the key is not per user).
 */
function landsIn(
  current: NotificationPreferences | undefined,
  updated: NotificationPreferences,
): NotificationPreferences | undefined {
  if (current === undefined) {
    return current;
  }
  return current.userId === undefined || current.userId === updated.userId ? updated : current;
}

/** The preferences with the driver's job alerts push set; the other switches as they were (or off). */
function withDriverJobsPush(
  current: NotificationPreferences,
  push: boolean,
): NotificationPreferences {
  return {
    ...current,
    channels: {
      ...current.channels,
      driver_jobs: {
        push,
        email: current.channels.driver_jobs?.email ?? false,
        sms: current.channels.driver_jobs?.sms ?? false,
      },
    },
  };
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
