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
 *   1. App.tsx - initialize() on mount; useNotificationSession - registerDevice() /
 *      unregisterDevice() with the sign-in, the sign-in ask, reports on resume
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

import { environment } from '@/config/environment';
import {
  askNotificationPermission,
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
  /** The osPermission the server last took in this sign-in; null until one is. */
  private _lastReportedOsPermission: OsPermission | null = null;
  /** Signed in (registerDevice) and not signed out since (unregisterDevice). */
  private _signedIn = false;
  /** Bumped at each sign-in and sign-out: work queued for an earlier one is dropped. */
  private _session = 0;
  /**
   * Every device-token write runs after the one before it, and each reads the
   * permission when its turn comes: the last write sent carries the newest
   * value, whatever order the network would have delivered them in.
   */
  private _queue: Promise<void> = Promise.resolve();

  private _enqueue(task: () => Promise<void>): Promise<void> {
    this._queue = this._queue.then(task).catch((error: unknown) => {
      Logger.warn('[NotificationService] Device write failed', {}, error as Error);
    });
    return this._queue;
  }

  // ── Permission ─────────────────────────────────────────────────────────────
  /**
   * Prompt for notification permission only if the phone can still ask.
   *
   * Android 13+ shows the POST_NOTIFICATIONS dialog at most twice; after the
   * second "Don't allow" only the phone's settings can change it, so the
   * prompt must be spent at a moment the user can see a reason to accept.
   * Below 13 there is no dialog at all. `readNotificationPermission` knows
   * which case this phone is in; the request records its answer.
   *
   * @returns whether notifications are permitted now.
   */
  async ensurePermission(): Promise<boolean> {
    const permission = await readNotificationPermission();
    if (permission === null) return false;
    if (permission.access === 'allowed') return true;
    if (permission.access !== 'askable') {
      Logger.debug('[NotificationService] Permission already decided, not prompting', {
        access: permission.access,
      });
      return false;
    }

    const outcome = await askNotificationPermission();
    Logger.info('[NotificationService] Notification permission result', {
      outcome,
      platform: Platform.OS,
    });
    return outcome === 'allowed';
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
   * Not queued itself: the callers in this class run it through `_enqueue`.
   *
   * @returns whether the server took it.
   */
  async registerTokenWithBackend(token: string, osPermission?: OsPermission): Promise<boolean> {
    const session = this._session;
    try {
      const accessToken = await SecureStorage.getAccessToken();
      if (!accessToken) {
        Logger.warn('[NotificationService] No access token - skipping token registration');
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

      // A sign-out meanwhile reset the bookkeeping: this answer belongs to the old sign-in.
      if (permission !== undefined && session === this._session) {
        this._lastReportedOsPermission = permission;
      }
      Logger.info('[NotificationService] FCM token registered with backend');
      return true;
    } catch (error) {
      // Non-fatal: user still receives notifications until next token refresh
      Logger.warn('[NotificationService] Failed to register token', {}, error as Error);
      return false;
    }
  }

  /**
   * Signed in: register this device with the permission as it is when the
   * write runs (after any write already in flight).
   */
  registerDevice(): Promise<void> {
    this._session += 1;
    this._signedIn = true;
    const session = this._session;
    return this._enqueue(async () => {
      const token = await this.getToken();
      if (!token || session !== this._session) return;
      await this.registerTokenWithBackend(token);
    });
  }

  /**
   * Re-register this device when the phone's permission differs from the last
   * value the server took in this sign-in (the user changed it in the phone's
   * settings, or answered Android's dialog). One write at a time, each reading
   * the permission at its turn, so the newest read is sent last and a value
   * already sent is skipped. Signed out, same
   * value, unreadable permission or no token: nothing is sent.
   */
  reportOsPermissionIfChanged(): Promise<void> {
    if (!this._signedIn) return Promise.resolve();

    const session = this._session;
    return this._enqueue(async () => {
      const permission = await readNotificationPermission();
      if (permission === null) return;
      if (permission.osPermission === this._lastReportedOsPermission) return;

      const token = await this.getToken();
      // Signed out (or in again) since it was asked: it belongs to that sign-in.
      if (!token || session !== this._session) return;
      await this.registerTokenWithBackend(token, permission.osPermission);
    });
  }

  /**
   * Signed out: forget what was reported, drop queued reports, and unregister
   * once the write in flight (if any) has landed, so it cannot land after.
   */
  unregisterDevice(): Promise<void> {
    this._session += 1;
    this._signedIn = false;
    this._lastReportedOsPermission = null;
    return this._enqueue(() => this.unregisterTokenFromBackend());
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
    this._tokenRefreshUnsubscribe = onTokenRefresh(m, newToken => {
      Logger.info('[NotificationService] FCM token refreshed');
      if (!this._signedIn) return;
      const session = this._session;
      void this._enqueue(async () => {
        if (session === this._session) await this.registerTokenWithBackend(newToken);
      });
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
