import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';

/** One notification as `GET /notifications` answers it, in the reader's own language. */
export type InboxNotification = ApiSchemas['NotificationResponseDto'];
/** `GET /notifications`: the newest first, with the total for "more". */
export type NotificationList = ApiSchemas['NotificationListResponseDto'];

const BASE = '/notifications';

/**
 * The signed-in user's own notifications (`notifications.controller.ts`):
 * the list, the unread count, and marking one or all as read.
 */
export const notificationsService = {
  /** GET /notifications?limit= - the newest `limit` (1 to 100). */
  latest(limit: number) {
    return apiClient.get<BackendEnvelope<NotificationList>>(BASE, { params: { limit } });
  },

  /** GET /notifications/unread/count */
  unreadCount() {
    return apiClient.get<BackendEnvelope<{ count: number }>>(`${BASE}/unread/count`);
  },

  /** PATCH /notifications/:id/read */
  markRead(id: string) {
    return apiClient.patch<BackendEnvelope<{ success: boolean }>>(`${BASE}/${id}/read`);
  },

  /** PATCH /notifications/read/all */
  markAllRead() {
    return apiClient.patch<BackendEnvelope<{ success: boolean }>>(`${BASE}/read/all`);
  },
};
