'use client';

import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';

import {
  notificationsService,
  type InboxNotification,
  type NotificationList,
} from '@/services/notifications.service';

/** How many of the newest notifications the bell lists. */
export const LATEST_NOTIFICATIONS = 10;
const ONE_MINUTE = 60 * 1000;

/** The notification queries' keys, under one root so a change refreshes them together. */
export const notificationKeys = {
  all: ['notifications'] as const,
  latest: (limit: number) => [...notificationKeys.all, 'latest', limit] as const,
  unreadCount: () => [...notificationKeys.all, 'unread-count'] as const,
};

/** The number the bell's badge shows; read on every page the bell is on. */
export function useUnreadNotificationCount() {
  return useQuery({
    queryKey: notificationKeys.unreadCount(),
    queryFn: async (): Promise<number> => {
      const response = await notificationsService.unreadCount();
      return response.data.data.count;
    },
    staleTime: ONE_MINUTE,
  });
}

/** The newest notifications, read only once the list is opened (`enabled`). */
export function useLatestNotifications(enabled: boolean) {
  return useQuery({
    queryKey: notificationKeys.latest(LATEST_NOTIFICATIONS),
    queryFn: async (): Promise<NotificationList> => {
      const response = await notificationsService.latest(LATEST_NOTIFICATIONS);
      return response.data.data;
    },
    enabled,
    staleTime: ONE_MINUTE,
  });
}

/** What the caches held before a read mark, to put back if the server refuses it. */
interface ReadSnapshot {
  lists: Array<[readonly unknown[], NotificationList | undefined]>;
  count: number | undefined;
}

/**
 * Marks notifications read in the cache at once (a read mark practically
 * cannot fail), and returns what was there. `which` picks the notifications:
 * `'all'` is every one, listed or not, so the count goes to 0; otherwise the
 * count drops by the unread ones it turned.
 */
async function markReadInCache(
  queryClient: QueryClient,
  which: ((notification: InboxNotification) => boolean) | 'all',
): Promise<ReadSnapshot> {
  await queryClient.cancelQueries({ queryKey: notificationKeys.all });
  const snapshot: ReadSnapshot = {
    lists: queryClient.getQueriesData<NotificationList>({
      queryKey: [...notificationKeys.all, 'latest'],
    }),
    count: queryClient.getQueryData<number>(notificationKeys.unreadCount()),
  };
  const turned = new Set<string>();
  queryClient.setQueriesData<NotificationList>(
    { queryKey: [...notificationKeys.all, 'latest'] },
    list =>
      list && {
        ...list,
        notifications: list.notifications.map(notification => {
          if (notification.isRead || (which !== 'all' && !which(notification))) {
            return notification;
          }
          turned.add(notification.id);
          return { ...notification, isRead: true };
        }),
      },
  );
  queryClient.setQueryData<number>(notificationKeys.unreadCount(), count =>
    count === undefined ? count : which === 'all' ? 0 : Math.max(0, count - turned.size),
  );
  return snapshot;
}

function restore(queryClient: QueryClient, snapshot: ReadSnapshot | undefined) {
  if (!snapshot) return;
  for (const [key, list] of snapshot.lists) queryClient.setQueryData(key, list);
  queryClient.setQueryData(notificationKeys.unreadCount(), snapshot.count);
}

/**
 * Marks one notification read (`PATCH /notifications/:id/read`): shown read at
 * once, put back if the server refuses, and read again from the server after.
 */
export function useMarkNotificationRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => notificationsService.markRead(id),
    onMutate: (id: string) => markReadInCache(queryClient, n => n.id === id),
    onError: (_error, _id, snapshot) => restore(queryClient, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}

/** Marks every notification read (`PATCH /notifications/read/all`), the same way. */
export function useMarkAllNotificationsRead() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => notificationsService.markAllRead(),
    onMutate: () => markReadInCache(queryClient, 'all'),
    onError: (_error, _vars, snapshot) => restore(queryClient, snapshot),
    onSettled: () => queryClient.invalidateQueries({ queryKey: notificationKeys.all }),
  });
}
