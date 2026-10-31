import { mmkvStorage } from '@/storage/mmkv';

/**
 * "This phone was registered for an account's pushes and its FCM token has not
 * been deleted since." Persisted (MMKV, no secret in it: a flag only) so a
 * sign-out whose local `deleteToken` never succeeded (offline, or the app
 * killed before the background unlink's turn) is finished at the next launch
 * that finds the app signed out (NotificationService.cleanUpSignedOutDevice).
 *
 * Set when the server takes a registration; cleared only when the FCM token is
 * deleted on the phone.
 */
const DEVICE_REGISTERED_KEY = 'notificationDeviceRegistered';

export function markDeviceRegistered(): void {
  mmkvStorage.setBoolean(DEVICE_REGISTERED_KEY, true);
}

export function clearDeviceRegistered(): void {
  mmkvStorage.remove(DEVICE_REGISTERED_KEY);
}

export function isDeviceRegistered(): boolean {
  return mmkvStorage.getBoolean(DEVICE_REGISTERED_KEY) === true;
}
