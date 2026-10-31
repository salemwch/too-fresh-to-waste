/**
 * The phone's notification permission, read the two ways the app needs it:
 *
 * - `access`: what the consent sheet and Settings can do about it. `allowed`
 *   needs nothing; `askable` means Android can still show its own dialog;
 *   `blocked` means only the phone's settings can change it; `unsupported`
 *   means the device has no notification permission at all.
 * - `osPermission`: what the device registration reports to the server
 *   (`AddDeviceTokenDto.osPermission`). A device reported `denied` is not sent
 *   to; `unknown` is.
 *
 * What react-native-permissions 5.6.2 really answers on Android (its
 * `methods.android.ts` and `RNPermissionsModuleImpl.kt`):
 * - Android 13+: a check is `granted`, `denied` or `unavailable`, never
 *   `blocked`: "never asked", "refused once" and "refused for good" all read
 *   `denied`. Only a request can answer `blocked`.
 * - Below 13 there is no dialog: a check is `granted` / `denied` from the
 *   app's notification setting, a request `granted` / `blocked`.
 * So `denied` below 13 is blocked, and on 13+ it is blocked only when the
 * last request said so: every request outcome is recorded in MMKV (a UI
 * cache; uninstalling or clearing the app resets it with the permission).
 *
 * A leaf module on purpose: Settings and the sheet read the permission without
 * loading Firebase messaging, which NotificationService brings in.
 */

import { Platform } from 'react-native';
import { RESULTS, checkNotifications, requestNotifications } from 'react-native-permissions';

import { mmkvStorage } from '@/storage/mmkv';
import { Logger } from '@/utils/logger';

import type { ApiSchemas } from '@foodwaste/shared';
import type { PermissionStatus } from 'react-native-permissions';

export type OsPermission = NonNullable<ApiSchemas['AddDeviceTokenDto']['osPermission']>;

export type NotificationAccess = 'allowed' | 'askable' | 'blocked' | 'unsupported';

export interface NotificationPermission {
  readonly access: NotificationAccess;
  readonly osPermission: OsPermission;
}

const PERMISSION: Readonly<Record<NotificationAccess, NotificationPermission>> = Object.freeze({
  allowed: Object.freeze({ access: 'allowed', osPermission: 'granted' }),
  // Not asked yet, or refused once: nothing is delivered until Android's dialog says yes.
  askable: Object.freeze({ access: 'askable', osPermission: 'denied' }),
  blocked: Object.freeze({ access: 'blocked', osPermission: 'denied' }),
  unsupported: Object.freeze({ access: 'unsupported', osPermission: 'unknown' }),
});

/** Where the dialog comes from: Android 13+ has one; below 13, notifications are a setting. */
function androidNotificationApi(): 'runtime' | 'legacy' | null {
  if (Platform.OS !== 'android') return null;
  return Number(Platform.Version) < 33 ? 'legacy' : 'runtime';
}

/** The last request's answer on Android 13+, the only way to tell "refused for good" from "askable". */
export const PERMISSION_REQUEST_RECORD_KEY = 'notificationPermissionRequest';
type RequestRecord = 'granted' | 'denied' | 'blocked';

function lastRequestWasBlocked(): boolean {
  return mmkvStorage.getString(PERMISSION_REQUEST_RECORD_KEY) === 'blocked';
}

function recordRequest(status: PermissionStatus): void {
  if (androidNotificationApi() !== 'runtime') return;
  const records: Partial<Record<PermissionStatus, RequestRecord>> = {
    [RESULTS.GRANTED]: 'granted',
    [RESULTS.DENIED]: 'denied',
    [RESULTS.BLOCKED]: 'blocked',
  };
  const record = records[status];
  if (record !== undefined) mmkvStorage.setString(PERMISSION_REQUEST_RECORD_KEY, record);
}

/** What a check's status means for this phone. A status the library may add later reads as "cannot tell". */
export function accessFromCheck(status: PermissionStatus): NotificationAccess {
  switch (status) {
    case RESULTS.GRANTED:
    case RESULTS.LIMITED: // iOS provisional delivery: notifications arrive
      return 'allowed';
    case RESULTS.BLOCKED: // iOS: the user said no
      return 'blocked';
    case RESULTS.DENIED: {
      const api = androidNotificationApi();
      if (api === 'legacy') return 'blocked';
      if (api === 'runtime' && lastRequestWasBlocked()) return 'blocked';
      return 'askable';
    }
    default:
      return 'unsupported';
  }
}

/** The permission now, or null when the native read fails (the caller then does nothing). */
export async function readNotificationPermission(): Promise<NotificationPermission | null> {
  try {
    const { status } = await checkNotifications();
    const access = accessFromCheck(status);
    // Turned on in the phone's settings since: the old "blocked" no longer holds.
    if (access === 'allowed' && lastRequestWasBlocked()) {
      mmkvStorage.setString(PERMISSION_REQUEST_RECORD_KEY, 'granted');
    }
    return PERMISSION[access];
  } catch (error) {
    Logger.warn('[notificationPermission] Permission read failed', {}, error as Error);
    return null;
  }
}

/**
 * How a request ended:
 * - `allowed`: notifications are on;
 * - `refused`: the user said no in Android's dialog just now;
 * - `blocked`: no dialog appeared, the phone was already blocking;
 * - `unsupported`: the device has no notification permission.
 */
export type AskOutcome = 'allowed' | 'refused' | 'blocked' | 'unsupported';

function outcomeOf(status: PermissionStatus, repeatDialog: boolean): AskOutcome {
  switch (status) {
    case RESULTS.GRANTED:
    case RESULTS.LIMITED:
      return 'allowed';
    case RESULTS.DENIED: // Android 13+: the first "Don't allow"
      return 'refused';
    case RESULTS.BLOCKED: {
      const api = androidNotificationApi();
      // A repeat dialog was shown (Android called the rationale first): the user refused it.
      if (api === 'runtime') return repeatDialog ? 'refused' : 'blocked';
      if (api === 'legacy') return 'blocked';
      // iOS shows its dialog only while undecided, and only an askable phone is asked.
      return 'refused';
    }
    default:
      return 'unsupported';
  }
}

/**
 * Shows Android's dialog (only call it when `access` is `askable`), records
 * the answer and returns how it ended, or null when the request fails.
 *
 * The rationale callback is how the library says Android is about to show a
 * repeat dialog (the user refused once): it lets the request go on, and tells
 * a refusal in that dialog from a phone that answered without one.
 */
export async function askNotificationPermission(): Promise<AskOutcome | null> {
  let repeatDialog = false;
  try {
    const { status } = await requestNotifications(['alert', 'sound', 'badge'], async () => {
      repeatDialog = true;
      return true;
    });
    recordRequest(status);
    return outcomeOf(status, repeatDialog);
  } catch (error) {
    Logger.warn('[notificationPermission] Permission request failed', {}, error as Error);
    return null;
  }
}
