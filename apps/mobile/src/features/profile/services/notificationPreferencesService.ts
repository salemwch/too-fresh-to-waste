/**
 * Notification Preferences Service
 *
 * API client for notification preference operations.
 * Integrates with backend /api/v1/notifications/preferences endpoints.
 *
 * Endpoints:
 * - GET  /notifications/preferences - Get current user preferences
 * - PATCH /notifications/preferences - Update user preferences
 */

import { apiClient, type BackendApiResponse, unwrapBackendResponse } from '@/services/apiClient';

// ============================================================================
// Types
// ============================================================================

interface ChannelPreference {
  push: boolean;
  email: boolean;
  sms: boolean;
}

export interface NotificationPreferences {
  /** Whose preferences these are (the server always sends it). */
  userId?: string;
  globalPushEnabled: boolean;
  globalEmailEnabled: boolean;
  channels: {
    offers?: ChannelPreference;
    order_updates?: ChannelPreference;
    pickup_reminders?: ChannelPreference;
    marketing?: ChannelPreference;
    /** A driver's new delivery jobs nearby. */
    driver_jobs?: ChannelPreference;
  };
}

type ChannelKey = keyof NotificationPreferences['channels'];

interface UpdateNotificationPreferencesDto {
  globalPushEnabled?: boolean;
  /** Only the switches sent change; the server keeps the others. */
  channels?: Partial<Record<ChannelKey, Partial<ChannelPreference>>>;
}

// ============================================================================
// Service
// ============================================================================

export const notificationPreferencesService = {
  async getPreferences(): Promise<NotificationPreferences> {
    const response = await apiClient.get<BackendApiResponse<NotificationPreferences>>(
      '/notifications/preferences',
    );
    return unwrapBackendResponse(response);
  },

  async updatePreferences(dto: UpdateNotificationPreferencesDto): Promise<NotificationPreferences> {
    const response = await apiClient.patch<BackendApiResponse<NotificationPreferences>>(
      '/notifications/preferences',
      dto,
    );
    return unwrapBackendResponse(response);
  },
};
