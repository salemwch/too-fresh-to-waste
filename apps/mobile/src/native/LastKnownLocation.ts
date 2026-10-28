import { NativeModules } from 'react-native';

interface CachedLocation {
  latitude: number;
  longitude: number;
  accuracy: number;
  timestamp: number;
}

const { LastKnownLocation } = NativeModules;

export async function getLastKnownLocation(): Promise<CachedLocation | null> {
  if (LastKnownLocation == null) return null;
  try {
    return await LastKnownLocation.getLastKnownLocation();
  } catch {
    return null;
  }
}

/**
 * Whether location is on for the whole phone. `null` when it cannot be told:
 * iOS (no module; Core Location reports it as a denial instead) or a native
 * failure. Callers treat `null` as "try for a fix", never as "off".
 */
export async function isLocationEnabled(): Promise<boolean | null> {
  if (LastKnownLocation?.isLocationEnabled == null) return null;
  try {
    const enabled: unknown = await LastKnownLocation.isLocationEnabled();
    return typeof enabled === 'boolean' ? enabled : null;
  } catch {
    return null;
  }
}

/** One permission's answer, spelled as react-native-permissions spells it. */
type PermissionAnswer = 'granted' | 'denied' | 'blocked';

export interface PreciseLocationAnswer {
  fine: PermissionAnswer;
  coarse: PermissionAnswer;
}

const isPermissionAnswer = (value: unknown): value is PermissionAnswer =>
  value === 'granted' || value === 'denied' || value === 'blocked';

/**
 * Android: FINE and COARSE asked again in one request, the documented way to
 * show the approximate-to-precise upgrade dialog (both permission libraries
 * drop the COARSE already granted and send FINE alone). `null` when it cannot
 * ask: no module (iOS, an old build), no activity, a native failure, or an
 * answer of another shape.
 */
export async function requestPreciseLocation(): Promise<PreciseLocationAnswer | null> {
  if (LastKnownLocation?.requestPreciseLocation == null) return null;
  try {
    const answer: unknown = await LastKnownLocation.requestPreciseLocation();
    if (answer == null || typeof answer !== 'object') return null;
    const fine: unknown = Reflect.get(answer, 'fine');
    const coarse: unknown = Reflect.get(answer, 'coarse');
    if (!isPermissionAnswer(fine) || !isPermissionAnswer(coarse)) return null;
    return { fine, coarse };
  } catch {
    return null;
  }
}
