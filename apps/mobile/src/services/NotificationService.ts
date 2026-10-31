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
 *   1. App.tsx - initialize() on mount; useNotificationSession - registerDevice()
 *      at sign-in, cleanUpSignedOutDevice() whenever the app is signed out,
 *      reports on resume
 *   2. Every sign-out path - signOutDevice() through beginDeviceSignOut
 *      (features/notifications/services/deviceSignOut): it takes what it needs
 *      when the path starts and works in the background after the path ends
 *   3. RootNavigator — getInitialNotification() for killed-state taps
 *
 * The permission itself is never asked here: only a screen the user acted on
 * asks (NotificationAccessCard, the saved-offer sheet and Settings row).
 */

import {
  deleteToken,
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

import { OFFERS_CHANNEL_REPORT_INTERVAL_MS } from '@foodwaste/shared';

import { environment } from '@/config/environment';
import {
  clearDeviceRegistered,
  isDeviceRegistered,
  markDeviceRegistered,
} from '@/features/notifications/services/deviceRegistrationMarker';
import {
  readNotificationPermission,
  type OsPermission,
} from '@/features/notifications/services/notificationPermission';
import { openFromNotification } from '@/features/notifications/services/notificationTap';
import { readOffersChannel } from '@/features/notifications/services/offersChannel';
import type { ChannelState } from '@/native/NotificationChannels';
import type { NotificationNavData } from '@/navigation/navigationRef';
import { SecureStorage } from '@/services/SecureStorage';
import { Logger } from '@/utils/logger';
import { TimeoutError, withTimeout } from '@/utils/withTimeout';

type ForegroundMessageHandler = (data: NotificationNavData, title: string, body: string) => void;

/**
 * The time limit of each Firebase call (getToken, deleteToken) and of the
 * DELETE run in the device-token queue: one that never answers ends there, so
 * the writes queued behind it (a sign-in's registration) still run.
 */
export const DEVICE_CALL_TIMEOUT_MS = 10_000;

/**
 * How long a sign-out's queued work waits for its path to say the session is
 * cleared. Every path says so in a `finally`; this only stops a path that
 * never does from holding the queue.
 */
export const SIGN_OUT_START_TIMEOUT_MS = 30_000;

/**
 * The Offers channel's own state now (Android); null on iOS or when it cannot
 * be read: the field is then left out. An app-wide block is not sent here:
 * it is `osPermission`'s to report, so a stale `granted` on the server never
 * turns it into the channel being off.
 */
async function readOffersChannelState(): Promise<ChannelState | null> {
  const reading = await readOffersChannel();
  return reading?.state ?? null;
}

/** No caller cancels these calls: their time limit alone ends them. */
const NEVER_CANCELLED = new AbortController().signal;

/** What a sign-out took when its path began. Memory only; the Keychain is never read for it. */
interface SignOutInProgress {
  /** The access token the path handed over; null when the path held none it could trust. */
  accessToken: string | null;
  done: Promise<void>;
}

class NotificationService {
  private _foregroundUnsubscribe: (() => void) | null = null;
  private _tokenRefreshUnsubscribe: (() => void) | null = null;
  /** The osPermission the server last took in this sign-in; null until one is. */
  private _lastReportedOsPermission: OsPermission | null = null;
  /** The Offers-channel state the server last took in this sign-in (Android), and when; null until one is. */
  private _lastOffersChannelReport: { state: ChannelState; at: number } | null = null;
  /** Signed in (registerDevice) and not signed out since. */
  private _signedIn = false;
  /** Bumped at each sign-in and sign-out: work queued for an earlier one is dropped. */
  private _session = 0;
  /** The FCM token this launch last got from Firebase or registered; null once deleted. */
  private _fcmToken: string | null = null;
  /** The sign-out under way, shared by every path that ends the same session. */
  private _signingOut: SignOutInProgress | null = null;
  /** The signed-out cleanup under way (cleanUpSignedOutDevice), shared by its callers. */
  private _cleaningUp: Promise<void> | null = null;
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

  private _bounded<T>(
    operation: Promise<T>,
    what: string,
    ms = DEVICE_CALL_TIMEOUT_MS,
  ): Promise<T> {
    return withTimeout(operation, ms, NEVER_CANCELLED, what);
  }

  // ── Token ──────────────────────────────────────────────────────────────────
  /** Returns the current FCM token, or null on failure or when Firebase does not answer in time. */
  async getToken(): Promise<string | null> {
    try {
      const token = await this._bounded(this._readToken(), 'FCM getToken');
      this._fcmToken = token;
      Logger.debug('[NotificationService] FCM token obtained');
      return token;
    } catch (error) {
      Logger.warn('[NotificationService] Failed to get FCM token', {}, error as Error);
      return null;
    }
  }

  private async _readToken(): Promise<string> {
    const m = getMessaging();
    // iOS requires explicit registration before token retrieval
    if (Platform.OS === 'ios' && !isDeviceRegisteredForRemoteMessages(m)) {
      await registerDeviceForRemoteMessages(m);
    }
    return getToken(m);
  }

  /**
   * Register the FCM token with the backend, with the phone's notification
   * permission (`osPermission`) and, on Android, the Offers channel's state
   * (`offersChannel`), each read now when the caller does not pass it
   * (`undefined`). A value that cannot be read (`null` for the channel) is
   * left out of the body, never guessed; iOS never sends `offersChannel`.
   * Backend stores it in NotificationPreference.deviceTokens / deviceState.
   * Endpoint: POST /notifications/device-token
   *
   * Not queued itself: the callers in this class run it through `_enqueue`.
   * A registration the server took sets the "registered" marker.
   *
   * @returns whether the server took it.
   */
  async registerTokenWithBackend(
    token: string,
    osPermission?: OsPermission,
    offersChannel?: ChannelState | null,
  ): Promise<boolean> {
    const session = this._session;
    try {
      const accessToken = await SecureStorage.getAccessToken();
      if (!accessToken) {
        Logger.warn('[NotificationService] No access token - skipping token registration');
        return false;
      }

      // A failed read sends no osPermission rather than a guess.
      const permission = osPermission ?? (await readNotificationPermission())?.osPermission;
      const channel = offersChannel === undefined ? await readOffersChannelState() : offersChannel;

      await axios.post(
        `${environment.api.baseUrl}/notifications/device-token`,
        {
          deviceToken: token,
          platform: Platform.OS,
          ...(permission !== undefined && { osPermission: permission }),
          ...(channel !== null && { offersChannel: channel }),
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

      this._fcmToken = token;
      markDeviceRegistered();
      // A sign-out meanwhile reset the bookkeeping: this answer belongs to the old sign-in.
      if (session === this._session) {
        if (permission !== undefined) this._lastReportedOsPermission = permission;
        if (channel !== null) {
          this._lastOffersChannelReport = { state: channel, at: Date.now() };
        }
      }
      Logger.info('[NotificationService] FCM token registered with backend');
      return true;
    } catch (error) {
      // Non-fatal: user still receives notifications until next token refresh
      Logger.warn('[NotificationService] Failed to register token', {}, error as Error);
      return false;
    }
  }

  /** The queued registration of a sign-in: dropped when that sign-in has ended by its turn. */
  private _registerFor(session: number): Promise<void> {
    return this._enqueue(async () => {
      const token = await this.getToken();
      if (!token || session !== this._session) return;
      await this.registerTokenWithBackend(token);
    });
  }

  /**
   * Signed in: register this device with the permission as it is when the
   * write runs (after any write already in flight, a sign-out's included).
   */
  registerDevice(): Promise<void> {
    this._session += 1;
    this._signedIn = true;
    // A sign-out still running belongs to the last session: the next one unlinks again.
    this._signingOut = null;
    return this._registerFor(this._session);
  }

  /**
   * Re-register this device when the phone's permission, or on Android the
   * Offers channel's state, differs from the last value the server took in
   * this sign-in (the user changed it in the phone's settings, or answered
   * Android's dialog), or when the channel state the server took is
   * OFFERS_CHANNEL_REPORT_INTERVAL_MS old. One write at a time, each reading at its
   * turn, so the newest read is sent last and a value already sent is
   * skipped. Signed out, same values, unreadable permission or no token:
   * nothing is sent. An unreadable channel is left out and never counts as a
   * change.
   */
  reportOsPermissionIfChanged(): Promise<void> {
    if (!this._signedIn) return Promise.resolve();

    const session = this._session;
    return this._enqueue(async () => {
      const permission = await readNotificationPermission();
      if (permission === null) return;
      const channel = await readOffersChannelState();
      if (!this._deviceStateChanged(permission.osPermission, channel)) return;

      const token = await this.getToken();
      // Signed out (or in again) since it was asked: it belongs to that sign-in.
      if (!token || session !== this._session) return;
      await this.registerTokenWithBackend(token, permission.osPermission, channel);
    });
  }

  /** Whether a report tells the server something it lacks, or refreshes a channel state grown old. */
  private _deviceStateChanged(osPermission: OsPermission, channel: ChannelState | null): boolean {
    if (osPermission !== this._lastReportedOsPermission) return true;
    // iOS, or a failed read: nothing to compare and nothing to refresh.
    if (channel === null) return false;
    const last = this._lastOffersChannelReport;
    if (last === null || channel !== last.state) return true;
    return Date.now() - last.at >= OFFERS_CHANNEL_REPORT_INTERVAL_MS;
  }

  /**
   * A sign-out path ends the session. Called first, before the path clears
   * anything; never waited for (beginDeviceSignOut).
   *
   * Now, synchronously: forget the sign-in (queued reports and registrations
   * are dropped), keep the access token the path handed over, and take the
   * next place in the queue, so a sign-in that follows registers only after
   * this work, with a new FCM token, and nothing here can reach it.
   *
   * Then, in the queue: wait for `ready` (the path has cleared the
   * credentials and cancelled its requests; bounded by
   * SIGN_OUT_START_TIMEOUT_MS), send DELETE /notifications/device-token when
   * the path handed a token and this launch knows the FCM token, then delete
   * the FCM token on the phone.
   *
   * The local delete is the guarantee, not the DELETE: a path whose token the
   * server already refused (a refused refresh, a deleted or suspended
   * account) hands none, and an offline DELETE fails. The server's next send
   * to a deleted token fails at FCM as `registration-token-not-registered`,
   * and the backend prunes it (push-notification.service, `removeStaleTokens`).
   * A local delete that never succeeds keeps the "registered" marker, and the
   * next launch that finds the app signed out deletes the token
   * (cleanUpSignedOutDevice).
   *
   * Two paths ending the same session (a refused refresh reaches both the API
   * client and the session middleware) share one sign-out; the first token
   * either hands over is used. Never rejects.
   */
  signOutDevice(accessToken: string | null, ready: Promise<void>): Promise<void> {
    const current = this._signingOut;
    if (current !== null) {
      current.accessToken ??= accessToken;
      return current.done;
    }

    this._session += 1;
    this._signedIn = false;
    this._lastReportedOsPermission = null;
    this._lastOffersChannelReport = null;
    const signingOut: SignOutInProgress = { accessToken, done: Promise.resolve() };

    signingOut.done = this._enqueue(async () => {
      await this._bounded(ready, 'Sign-out start', SIGN_OUT_START_TIMEOUT_MS).catch(
        (error: unknown) => {
          Logger.warn(
            '[NotificationService] Sign-out path never released the unlink',
            {},
            error as Error,
          );
        },
      );
      await this.unregisterTokenFromBackend(signingOut.accessToken, this._fcmToken);
      await this.deleteLocalToken();
    }).finally(() => {
      if (this._signingOut === signingOut) this._signingOut = null;
    });
    this._signingOut = signingOut;
    return signingOut.done;
  }

  /**
   * The app is signed out, whatever ended the session (a sign-out path, a
   * cold start that dropped the stored session, a suspended account, an
   * expired session). Makes sure this phone keeps no token an account's
   * pushes reach:
   * - this launch signed in and no sign-out path has run since: signs the
   *   device out, with no DELETE (no token it could trust is in memory, and
   *   the Keychain is not read);
   * - a sign-out is under way: nothing more, it does this;
   * - the "registered" marker is set (a sign-out whose local delete never
   *   succeeded, offline or killed first; or a session dropped at cold
   *   start): deletes the FCM token on the phone.
   * Otherwise nothing: a phone never registered asks Firebase for nothing (a
   * getToken would make a token). Never rejects.
   */
  cleanUpSignedOutDevice(): Promise<void> {
    if (this._signedIn) return this.signOutDevice(null, Promise.resolve());
    if (this._signingOut !== null) return this._signingOut.done;
    if (this._cleaningUp !== null) return this._cleaningUp;
    if (!isDeviceRegistered()) return Promise.resolve();

    const cleaningUp = this._enqueue(() => this.deleteLocalToken()).finally(() => {
      if (this._cleaningUp === cleaningUp) this._cleaningUp = null;
    });
    this._cleaningUp = cleaningUp;
    return cleaningUp;
  }

  /**
   * DELETE /notifications/device-token with the access token and FCM token
   * the sign-out holds. Missing either, nothing is sent and no FCM token is
   * asked for. Not queued itself: `signOutDevice` runs it.
   */
  private async unregisterTokenFromBackend(
    accessToken: string | null,
    fcmToken: string | null,
  ): Promise<void> {
    if (!accessToken || !fcmToken) return;
    try {
      await this._bounded(
        axios.delete(`${environment.api.baseUrl}/notifications/device-token`, {
          headers: {
            Authorization: `Bearer ${accessToken}`,
            'X-Platform': 'mobile',
            'X-App-Version': environment.app.version,
          },
          data: { deviceToken: fcmToken },
          timeout: DEVICE_CALL_TIMEOUT_MS,
        }),
        'Device token DELETE',
      );

      Logger.info('[NotificationService] FCM token unregistered from backend');
    } catch (error) {
      Logger.warn('[NotificationService] Failed to unregister token', {}, error as Error);
    }
  }

  /**
   * Deletes this phone's FCM token: a push sent to it from now on fails at
   * Firebase. Clears the "registered" marker only when it succeeded in time.
   */
  private async deleteLocalToken(): Promise<void> {
    let deleting: Promise<void>;
    try {
      deleting = deleteToken(getMessaging());
    } catch (error) {
      Logger.warn('[NotificationService] Failed to delete the FCM token', {}, error as Error);
      return;
    }
    try {
      await this._bounded(deleting, 'FCM deleteToken');
      this._fcmToken = null;
      clearDeviceRegistered();
      Logger.info('[NotificationService] FCM token deleted on the phone');
    } catch (error) {
      Logger.warn('[NotificationService] Failed to delete the FCM token', {}, error as Error);
      if (error instanceof TimeoutError) this._afterLateDelete(deleting);
    }
  }

  /**
   * A delete that outlived its time limit can still land, after the queue
   * moved on: by then a sign-in may have registered the very token it
   * deletes. Signed in when it lands: register again (Firebase makes a new
   * token). Signed out: the token is gone, so the marker goes too.
   */
  private _afterLateDelete(deleting: Promise<void>): void {
    deleting.then(
      () => {
        this._fcmToken = null;
        if (this._signedIn) {
          void this._registerFor(this._session);
        } else {
          clearDeviceRegistered();
        }
      },
      () => undefined,
    );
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
