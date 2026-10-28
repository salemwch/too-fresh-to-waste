/**
 * The app's location access, read the way each platform exposes it. Shared by
 * the location slice (browsing), checkout (the delivery point) and the driver
 * list.
 *
 * Android: precise is ACCESS_FINE_LOCATION, approximate is COARSE alone (the
 * user picked "Approximate" on Android 12+). Both are asked in one request:
 * asking for FINE alone is ignored on some Android 12 releases. Asking for both
 * again is how an approximate grant is upgraded (the system shows its upgrade
 * dialog), but the library drops the COARSE already granted and sends FINE
 * alone, so the upgrade goes through the app's own module
 * (`requestPreciseLocation`). The library answers "unavailable" on Android
 * only below a permission's minimum API, which FINE and COARSE do not have: the
 * `none` branches below are defensive, not a state a phone reaches.
 * https://developer.android.com/develop/sensors-and-location/location/permissions/runtime
 * `check` never answers "blocked" on Android; only a request learns it.
 *
 * iOS: when in use. react-native-permissions answers "unavailable" for
 * restricted (parental controls, a managed device): the app's settings page
 * cannot change it, so no settings action is offered. Location Services off
 * for the whole phone is not told apart: Core Location reports it as denied
 * (`kCLAuthorizationStatusDenied`, "denied for the app or disabled globally"),
 * so it reads as blocked, and the settings action is the honest way out. A
 * grant with reduced accuracy (Precise off) is approximate; a tap can ask for
 * temporary full accuracy (`requestPreciseAccess`, purpose key in Info.plist).
 * https://developer.apple.com/documentation/corelocation/clauthorizationstatus/denied
 *
 * Never fail open: an accuracy that cannot be read is approximate, never
 * precise, so a fix that may be kilometres off is never taken as the door.
 */

import { Platform } from 'react-native';
import {
  PERMISSIONS,
  RESULTS,
  check,
  checkLocationAccuracy,
  checkMultiple,
  request,
  requestLocationAccuracy,
  requestMultiple,
} from 'react-native-permissions';

import { requestPreciseLocation } from '@/native/LastKnownLocation';

import type { PermissionStatus } from '@/store/slices/locationSlice';

export interface LocationAccess {
  /** What a fix can be. */
  grant: 'precise' | 'approximate' | 'none';
  /** What can still change it: the system prompt, the settings, or nothing. */
  next: 'ask' | 'settings' | 'none';
}

/**
 * The key under `NSLocationTemporaryUsageDescriptionDictionary` in Info.plist
 * whose sentence iOS shows when asking for temporary full accuracy. They must
 * match exactly, or iOS refuses the request.
 */
export const PRECISE_LOCATION_PURPOSE_KEY = 'PreciseDeliveryPoint';

const FINE = PERMISSIONS.ANDROID.ACCESS_FINE_LOCATION;
const COARSE = PERMISSIONS.ANDROID.ACCESS_COARSE_LOCATION;
const WHEN_IN_USE = PERMISSIONS.IOS.LOCATION_WHEN_IN_USE;

const PRECISE: LocationAccess = Object.freeze({ grant: 'precise', next: 'none' });
/** iOS Precise off: a tap can ask for temporary full accuracy. */
const IOS_APPROXIMATE: LocationAccess = Object.freeze({ grant: 'approximate', next: 'ask' });

const onAndroid = (): boolean => Platform.select({ android: true, default: false });

/** Android: the FINE and COARSE answers, from a check or a request. */
function androidAccess(fine: string, coarse: string): LocationAccess {
  if (fine === RESULTS.GRANTED) return PRECISE;
  if (coarse === RESULTS.GRANTED) {
    if (fine === RESULTS.BLOCKED) return { grant: 'approximate', next: 'settings' };
    if (fine === RESULTS.UNAVAILABLE) return { grant: 'approximate', next: 'none' };
    return { grant: 'approximate', next: 'ask' };
  }
  if (fine === RESULTS.UNAVAILABLE || coarse === RESULTS.UNAVAILABLE) {
    return { grant: 'none', next: 'none' };
  }
  if (fine === RESULTS.BLOCKED || coarse === RESULTS.BLOCKED) {
    return { grant: 'none', next: 'settings' };
  }
  return { grant: 'none', next: 'ask' };
}

/**
 * iOS: a grant is precise only when the accuracy reads "full". A failed read
 * (the native handler missing, an error) is not proof of anything, so it is
 * approximate: the app's minimum iOS has reduced accuracy, so no "too old to
 * have it" case exists.
 */
async function iosGrantAccess(): Promise<LocationAccess> {
  try {
    const accuracy = await checkLocationAccuracy();
    return accuracy === 'full' ? PRECISE : IOS_APPROXIMATE;
  } catch {
    return IOS_APPROXIMATE;
  }
}

/** iOS: the when-in-use answer, then the accuracy of a grant. */
async function iosAccess(result: string): Promise<LocationAccess> {
  switch (result) {
    case RESULTS.GRANTED:
    case RESULTS.LIMITED: {
      const access = await iosGrantAccess();
      return access;
    }
    case RESULTS.BLOCKED:
      return { grant: 'none', next: 'settings' };
    case RESULTS.UNAVAILABLE:
      return { grant: 'none', next: 'none' };
    default:
      // "denied" on iOS is not asked yet; an answer this code does not know
      // is treated the same, so the prompt is tried rather than nothing.
      return { grant: 'none', next: 'ask' };
  }
}

/** Where location stands, without asking. */
export async function checkLocationAccess(): Promise<LocationAccess> {
  if (onAndroid()) {
    const results = await checkMultiple([FINE, COARSE]);
    return androidAccess(results[FINE], results[COARSE]);
  }
  const access = await iosAccess(await check(WHEN_IN_USE));
  return access;
}

/**
 * Shows the system prompt for a location never granted. Over an approximate
 * grant it shows nothing on iOS (the accuracy prompt is `requestPreciseAccess`,
 * on a tap); on Android asking again is the upgrade dialog, so callers ask only
 * when nothing is granted, or on a tap.
 */
export async function requestLocationAccess(): Promise<LocationAccess> {
  if (onAndroid()) {
    const results = await requestMultiple([FINE, COARSE]);
    return androidAccess(results[FINE], results[COARSE]);
  }
  const access = await iosAccess(await request(WHEN_IN_USE));
  return access;
}

/**
 * The user asked for precise location over an approximate grant. Android: the
 * upgrade dialog. iOS: temporary full accuracy for this session, with the
 * Info.plist purpose sentence. The answer is read back, never assumed: a
 * refusal, or a request iOS rejects, stays approximate.
 */
export async function requestPreciseAccess(): Promise<LocationAccess> {
  if (onAndroid()) {
    // Both again in one request (the app's own module): the library would
    // drop the COARSE already granted and send FINE alone.
    const answer = await requestPreciseLocation();
    if (answer !== null) return androidAccess(answer.fine, answer.coarse);
    const access = await requestLocationAccess();
    return access;
  }
  try {
    const accuracy = await requestLocationAccuracy({
      purposeKey: PRECISE_LOCATION_PURPOSE_KEY,
    });
    return accuracy === 'full' ? PRECISE : IOS_APPROXIMATE;
  } catch {
    // Not granted when in use any more, or the request failed: read again.
    const access = await checkLocationAccess();
    return access;
  }
}

/**
 * Android's `check` cannot tell a blocked permission from one never asked:
 * both read as askable, and only a request finds it blocked. When a refusal is
 * already known to need the settings, a later check saying "ask" keeps it at
 * the settings until a grant changes it.
 */
export function recheckedNext(
  known: LocationAccess['next'],
  checked: LocationAccess['next'],
): LocationAccess['next'] {
  return onAndroid() && known === 'settings' && checked === 'ask' ? 'settings' : checked;
}

/**
 * The location slice's coarser status: any grant browses (an approximate place
 * is enough for nearby offers). Restricted stays restricted: no prompt and no
 * settings page can change it.
 */
export function toPermissionStatus(access: LocationAccess): PermissionStatus {
  if (access.grant !== 'none') return 'granted';
  if (access.next === 'ask') return 'denied';
  return access.next === 'settings' ? 'blocked' : 'restricted';
}
