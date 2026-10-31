/**
 * NotificationService
 * Manages FCM push notifications: permissions, token registration,
 * foreground display, and background/killed-state tap routing.
 *
 * Libraries:
 *   @react-native-firebase/messaging — FCM token + message events
 *   @notifee/react-native — NOT used here (MVP uses FCM auto-display for bg)
 *
 * Integration points:
 *   1. App.tsx     — initialize() on mount, registerToken() on AUTHENTICATED
 *   2. RootNavigator — getInitialNotification() for killed-state taps
 */

import {
  getMessaging,
  getToken,
  onMessage,
  onNotificationOpenedApp,
  onTokenRefresh,
  getInitialNotification,
  registerDeviceForRemoteMessages,
  isDeviceRegisteredForRemoteMessages,
} from '@react-native-firebase/messaging';
import axios from 'axios';
import { Platform } from 'react-native';
import { RESULTS, checkNotifications, requestNotifications } from 'react-native-permissions';

import { environment } from '@/config/environment';
import {
  readNotificationPermission,
  type OsPermission,
} from '@/features/notifications/services/notificationPermission';
import { openFromNotification } from '@/features/notifications/services/notificationTap';
import type { NotificationNavData } from '@/navigation/navigationRef';
import { SecureStorage } from '@/services/SecureStorage';
import { Logger } from '@/utils/logger';

type ForegroundMessageHandler = (data: NotificationNavData, title: string, body: string) => void;

class NotificationService {
  private _foregroundUnsubscribe: (() => void) | null = null;
  private _tokenRefreshUnsubscribe: (() => void) | null = null;
  /** The osPermission the server last took from this process; null until one is. */
  private _lastReportedOsPermission: OsPermission | null = null;

  // ── Permission ─────────────────────────────────────────────────────────────
  /**
   * Request push notification permission.
   * Android 13+ requires POST_NOTIFICATIONS at runtime.
   * iOS requires explicit authorization via Firebase.
   */
  async requestPermission(): Promise<boolean> {
    try {
      const { status } = await requestNotifications(['alert', 'sound', 'badge']);
      const granted = status === RESULTS.GRANTED || status === RESULTS.LIMITED;

      Logger.info('[NotificationService] Notification permission result', {
        granted,
        platform: Platform.OS,
        status,
      });

      return granted;
    } catch (error) {
      Logger.warn('[NotificationService] Permission request failed', {}, error as Error);
      return false;
    }
  }

  /**
   * Prompt for notification permission only if the OS has not already decided.
   *
   * Android 13+ shows the POST_NOTIFICATIONS dialog once. A denial there is
   * final — the app cannot prompt again, and the user has to go into system
   * settings to reverse it. There is exactly one prompt to spend, so it must be
   * spent at a moment the user can see a reason to accept.
   *
   * Calling `requestPermission` when the status is already decided prompts
   * nothing; it just re-reports the existing answer. Checking first keeps the
   * intent explicit and avoids the pointless round-trip.
   *
   * @returns whether notifications are permitted now.
   */
  async ensurePermission(): Promise<boolean> {
    try {
      const { status } = await checkNotifications();

      if (status === RESULTS.GRANTED || status === RESULTS.LIMITED) {
        return true;
      }

      // BLOCKED means the user said no and the OS will not ask again; UNAVAILABLE
      // means the device has no notification support. Prompting in either case
      // does nothing, so report the answer rather than pretending to ask.
      if (status !== RESULTS.DENIED) {
        Logger.debug('[NotificationService] Permission already decided, not prompting', {
          status,
        });
        return false;
      }

      return await this.requestPermission();
    } catch (error) {
      Logger.warn('[NotificationService] Permission check failed', {}, error as Error);
      return false;
    }
  }

  // ── Token ──────────────────────────────────────────────────────────────────
  /** Returns the current FCM token, or null on failure. */
  async getToken(): Promise<string | null> {
    try {
      const m = getMessaging();
      // iOS requires explicit registration before token retrieval
      if (Platform.OS === 'ios' && !isDeviceRegisteredForRemoteMessages(m)) {
        await registerDeviceForRemoteMessages(m);
      }
      const token = await getToken(m);
      Logger.debug('[NotificationService] FCM token obtained');
      return token;
    } catch (error) {
      Logger.warn('[NotificationService] Failed to get FCM token', {}, error as Error);
      return null;
    }
  }

  /**
   * Register the FCM token with the backend, with the phone's notification
   * permission (`osPermission`; read now when the caller does not pass it).
   * Backend stores it in NotificationPreference.deviceTokens / deviceState.
   * Endpoint: POST /notifications/device-token
   *
   * @returns whether the server took it.
   */
  async registerTokenWithBackend(token: string, osPermission?: OsPermission): Promise<boolean> {
    try {
      const accessToken = await SecureStorage.getAccessToken();
      if (!accessToken) {
        Logger.warn('[NotificationService] No access token — skipping token registration');
        return false;
      }

      // A failed read sends no osPermission rather than a guess.
      const permission = osPermission ?? (await readNotificationPermission())?.osPermission;

      await axios.post(
        `${environment.api.baseUrl}/notifications/device-token`,
        {
          deviceToken: token,
          platform: Platform.OS,
          ...(permission !== undefined && { osPermission: permission }),
        },
        {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'Content-Type': 'application/json',
            'X-Platform': 'mobile',
            'X-App-Version': environment.app.version,
          },
          timeout: 10_000,
        },
      );

      if (permission !== undefined) this._lastReportedOsPermission = permission;
      Logger.info('[NotificationService] FCM token registered with backend');
      return true;
    } catch (error) {
      // Non-fatal: user still receives notifications until next token refresh
      Logger.warn('[NotificationService] Failed to register token', {}, error as Error);
      return false;
    }
  }

  /**
   * Re-register this device when the phone's permission differs from the last
   * value the server took in this process (the user changed it in the phone's
   * settings, or answered Android's dialog). Same value, unreadable permission
   * or no token: nothing is sent.
   */
  async reportOsPermissionIfChanged(): Promise<void> {
    const permission = await readNotificationPermission();
    if (permission === null) return;
    if (permission.osPermission === this._lastReportedOsPermission) return;

    const token = await this.getToken();
    if (!token) return;
    await this.registerTokenWithBackend(token, permission.osPermission);
  }

  /**
   * Unregister the FCM token from the backend on logout.
   * Prevents push notifications being sent to logged-out devices.
   * Endpoint: DELETE /notifications/device-token
   */
  async unregisterTokenFromBackend(): Promise<void> {
    try {
      const token = await this.getToken();
      if (!token) return;

      const accessToken = await SecureStorage.getAccessToken();
      if (!accessToken) return;

      await axios.delete(`${environment.api.baseUrl}/notifications/device-token`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          'X-Platform': 'mobile',
          'X-App-Version': environment.app.version,
        },
        data: { deviceToken: token },
        timeout: 10_000,
      });

      Logger.info('[NotificationService] FCM token unregistered from backend');
    } catch (error) {
      Logger.warn('[NotificationService] Failed to unregister token', {}, error as Error);
    }
  }

  // ── Lifecycle ──────────────────────────────────────────────────────────────
  /**
   * Set up FCM message listeners.
   * Call once from App.tsx on mount.
   *
   * @param onForeground  Called for in-app (foreground) messages.
   *                      Use this to show a toast — do NOT auto-navigate.
   */
  initialize(onForeground: ForegroundMessageHandler): void {
    const m = getMessaging();

    // Foreground: app is open, notification arrives
    this._foregroundUnsubscribe = onMessage(m, remoteMessage => {
      const data = (remoteMessage.data ?? {}) as NotificationNavData;
      const title = remoteMessage.notification?.title ?? '';
      const body = remoteMessage.notification?.body ?? '';
      Logger.debug('[NotificationService] Foreground message', { trigger: data.trigger });
      onForeground(data, title, body);
    });

    // Background tap: app in bg, user taps notification → app becomes active
    onNotificationOpenedApp(m, remoteMessage => {
      Logger.debug('[NotificationService] Background notification tapped');
      openFromNotification((remoteMessage.data ?? {}) as NotificationNavData);
    });

    // Token refresh: re-register whenever FCM rotates the token
    this._tokenRefreshUnsubscribe = onTokenRefresh(m, async newToken => {
      Logger.info('[NotificationService] FCM token refreshed');
      await this.registerTokenWithBackend(newToken);
    });

    Logger.info('[NotificationService] Initialized');
  }

  /**
   * Check if the app was opened by a notification tap from a killed state.
   * Must be called AFTER NavigationContainer is mounted and ready.
   */
  async handleKilledStateNotification(): Promise<void> {
    try {
      const remoteMessage = await getInitialNotification(getMessaging());
      if (remoteMessage) {
        Logger.info('[NotificationService] App opened from killed state via notification');
        openFromNotification((remoteMessage.data ?? {}) as NotificationNavData);
      }
    } catch (error) {
      Logger.warn('[NotificationService] getInitialNotification failed', {}, error as Error);
    }
  }

  /** Remove all FCM listeners. Call from App.tsx cleanup. */
  cleanup(): void {
    this._foregroundUnsubscribe?.();
    this._tokenRefreshUnsubscribe?.();
    this._foregroundUnsubscribe = null;
    this._tokenRefreshUnsubscribe = null;
    Logger.debug('[NotificationService] Cleaned up');
  }
}

// Singleton — one instance for the lifetime of the app
export const notificationService = new NotificationService();
