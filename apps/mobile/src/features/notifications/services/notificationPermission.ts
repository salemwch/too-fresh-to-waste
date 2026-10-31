/**
 * The phone's notification permission, read the two ways the app needs it:
 *
 * - `access`: what the consent sheet and Settings can do about it. `allowed`
 *   needs nothing; `askable` means Android can still show its own dialog;
 *   `blocked` means only the phone's settings can change it (the user said no
 *   for good, or the device has no notifications).
 * - `osPermission`: what the device registration reports to the server
 *   (`AddDeviceTokenDto.osPermission`). A device reported `denied` is not sent
 *   to; `unknown` is.
 *
 * A leaf module on purpose: Settings and the sheet read the permission without
 * loading Firebase messaging, which NotificationService brings in.
 */

import { RESULTS, checkNotifications, requestNotifications } from 'react-native-permissions';

import { Logger } from '@/utils/logger';

import type { ApiSchemas } from '@foodwaste/shared';
import type { PermissionStatus } from 'react-native-permissions';

export type OsPermission = NonNullable<ApiSchemas['AddDeviceTokenDto']['osPermission']>;

export type NotificationAccess = 'allowed' | 'askable' | 'blocked';

export interface NotificationPermission {
  readonly access: NotificationAccess;
  readonly osPermission: OsPermission;
}

const ALLOWED: NotificationPermission = Object.freeze({
  access: 'allowed',
  osPermission: 'granted',
});
const ASKABLE: NotificationPermission = Object.freeze({
  access: 'askable',
  osPermission: 'denied',
});
const BLOCKED: NotificationPermission = Object.freeze({
  access: 'blocked',
  osPermission: 'denied',
});
const UNAVAILABLE: NotificationPermission = Object.freeze({
  access: 'blocked',
  osPermission: 'unknown',
});

/**
 * Every status react-native-permissions can return. LIMITED is iOS provisional
 * delivery: notifications arrive, so it counts as allowed. DENIED on Android
 * 13+ is "not decided yet": the dialog can still be shown, but until it is,
 * nothing is delivered, so the server hears `denied`.
 */
const BY_STATUS: Readonly<Record<PermissionStatus, NotificationPermission>> = {
  [RESULTS.GRANTED]: ALLOWED,
  [RESULTS.LIMITED]: ALLOWED,
  [RESULTS.DENIED]: ASKABLE,
  [RESULTS.BLOCKED]: BLOCKED,
  [RESULTS.UNAVAILABLE]: UNAVAILABLE,
};

/** A status this table does not know (a future library value) is read as "cannot tell". */
export function permissionFromStatus(status: PermissionStatus): NotificationPermission {
  return BY_STATUS[status] ?? UNAVAILABLE;
}

/** The permission now, or null when the native read fails (the caller then does nothing). */
export async function readNotificationPermission(): Promise<NotificationPermission | null> {
  try {
    const { status } = await checkNotifications();
    return permissionFromStatus(status);
  } catch (error) {
    Logger.warn('[notificationPermission] Permission read failed', {}, error as Error);
    return null;
  }
}

/**
 * Shows Android's dialog (only call it when `access` is `askable`) and returns
 * the answer, or null when the request fails.
 */
export async function askNotificationPermission(): Promise<NotificationPermission | null> {
  try {
    const { status } = await requestNotifications(['alert', 'sound', 'badge']);
    return permissionFromStatus(status);
  } catch (error) {
    Logger.warn('[notificationPermission] Permission request failed', {}, error as Error);
    return null;
  }
}
