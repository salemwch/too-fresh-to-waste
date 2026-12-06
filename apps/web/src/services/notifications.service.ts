import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';

/** One notification as `GET /notifications` answers it, in the reader's own language. */
export type InboxNotification = ApiSchemas['NotificationResponseDto'];
/** `GET /notifications`: the newest first, with the total for "more". */
export type NotificationList = ApiSchemas['NotificationListResponseDto'];
/** `POST /notifications/device-token`: this browser's push address (its Firebase Installation ID). */
type AddDeviceTokenBody = ApiSchemas['AddDeviceTokenDto'];
type DeviceTokenResponse = ApiSchemas['DeviceTokenResponseDto'];

const BASE = '/notifications';

/**
 * The signed-in user's own notifications (`notifications.controller.ts`):
 * the list, the unread count, marking one or all as read, and the device
 * tokens browser alerts are pushed to.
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

  /** POST /notifications/device-token - pushes for the signed-in user reach this device. */
  addDeviceToken(body: AddDeviceTokenBody) {
    return apiClient.post<BackendEnvelope<DeviceTokenResponse>>(`${BASE}/device-token`, body);
  },

  /** DELETE /notifications/device-token - this device stops receiving the user's pushes. */
  removeDeviceToken(deviceToken: string) {
    return apiClient.delete<BackendEnvelope<DeviceTokenResponse>>(`${BASE}/device-token`, {
      data: { deviceToken },
    });
  },
};
