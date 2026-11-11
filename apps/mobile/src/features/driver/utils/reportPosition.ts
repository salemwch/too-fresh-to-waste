/**
 * Where the driver is when they report: one GPS fix, sent with a report (where
 * the API requires it) or with a failed delivery (where it is optional).
 *
 * Read through `getCurrentPositionOnce`, the process-wide serialized single
 * shot the location heartbeat uses: a second, overlapping native request
 * crashes the app on Android. With the heartbeat running every 30 s, a fix
 * younger than `MAX_AGE_MS` is usually already there, so this rarely waits.
 */

import { getCurrentPositionOnce } from '@/services/location/getCurrentPositionOnce';

import type { ReportLocationError } from './driverReport';

export interface ReportPosition {
  lat: number;
  lng: number;
  accuracyMeters?: number;
}

/** Above this the API refuses the accuracy (a fix that says nothing about where the driver was). */
const MAX_ACCURACY_METERS = 10_000;
const TIMEOUT_MS = 10_000;
const MAX_AGE_MS = 30_000;
/** W3C geolocation code for a refused permission, as `getCurrentPositionOnce` rejects with. */
const PERMISSION_DENIED = 1;

const inRange = (value: number, limit: number): boolean =>
  Number.isFinite(value) && Math.abs(value) <= limit;

/**
 * One fix, or a `ReportLocationError`. A fix the API would refuse (a
 * coordinate out of range) counts as none; an accuracy it would refuse is
 * left out rather than failing the whole point.
 */
export async function readReportPosition(): Promise<ReportPosition> {
  let fix: Awaited<ReturnType<typeof getCurrentPositionOnce>>;
  try {
    fix = await getCurrentPositionOnce({
      enableHighAccuracy: true,
      timeoutMs: TIMEOUT_MS,
      maximumAgeMs: MAX_AGE_MS,
    });
  } catch (error) {
    const code = (error as { code?: unknown } | null)?.code;
    const failure: ReportLocationError = {
      kind: 'report-location',
      denied: code === PERMISSION_DENIED,
    };
    throw failure;
  }

  if (!inRange(fix.latitude, 90) || !inRange(fix.longitude, 180)) {
    const failure: ReportLocationError = { kind: 'report-location', denied: false };
    throw failure;
  }
  const accuracy = fix.accuracy;
  const keepAccuracy =
    Number.isFinite(accuracy) && accuracy >= 0 && accuracy <= MAX_ACCURACY_METERS;
  return {
    lat: fix.latitude,
    lng: fix.longitude,
    ...(keepAccuracy ? { accuracyMeters: accuracy } : {}),
  };
}

/** The same fix, or null: for a failed delivery, which is sent with or without one. */
export async function tryReadReportPosition(): Promise<ReportPosition | null> {
  try {
    const position = await readReportPosition();
    return position;
  } catch {
    return null;
  }
}
