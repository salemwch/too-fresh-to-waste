/**
 * Process-wide serialized single-shot GPS request.
 *
 * Every caller that needs "one position, now" must go through this module.
 * Calling `Geolocation.getCurrentPosition` directly is a crash risk.
 *
 * Why
 * ---
 * Unpatched, `PlayServicesLocationManager` (@react-native-community/geolocation
 * 3.4.0, also upstream master) stores the single-shot `LocationCallback` in ONE
 * shared instance field and unregisters through that field, only on a fix:
 *
 *   mSingleLocationCallback = createSingleLocationCallback(...)   // every call
 *   mFusedLocationClient.removeLocationUpdates(mSingleLocationCallback)
 *   mSingleLocationCallback = null
 *
 * Two overlapping single-shot requests therefore register two callbacks against
 * that one slot. The first delivery nulls the field; the second calls
 * `removeLocationUpdates(null)` and Play Services throws
 * `NullPointerException: Listener must not be null` on the main thread. The
 * process dies instantly - for a Play Store install the Play Store comes
 * forward, so it reads as the app closing itself. Shipped in release 70 (two
 * concurrent calls inside `requestLocationAsync`), confirmed from deobfuscated
 * logcat as `PlayServicesLocationManager$2.onLocationResult`. A request that
 * failed or timed out stayed registered too (no cancel, `timeout` never read),
 * so a "Try again" after it recreated the overlap.
 *
 * The native fix is `patches/@react-native-community__geolocation@3.4.0.patch`:
 * each request removes ITSELF, stops on failure, and honours `timeout` with a
 * main-looper Handler that calls `removeLocationUpdates` (the timer-and-flag
 * idea of the library's own `AndroidLocationManager`, not its code). With it,
 * overlapping requests no longer share anything native, and every request that
 * passes a `timeout` - every one from here - answers by it.
 *
 * Behaviour
 * ---------
 * - One native request at a time, still: a caller arriving during one JOINS it
 *   and receives the same fix or failure. Four independent callers (the
 *   location slice, the driver heartbeat, driver order detail, checkout) would
 *   otherwise each start their own GPS search for the same answer.
 * - Accepted deliberately: a joining caller's `options` are ignored, timeout
 *   included - it can be answered by the first caller's native timeout.
 * - Each caller is also bounded by its own JS timer (`timeoutMs`).
 * - The slot is held until the native side answers, so "Try again" right after
 *   a JS timeout joins the request still running. If native has not answered
 *   `NATIVE_GRACE_MS` after its own timeout (an unpatched binary, a lost
 *   callback), the slot is released rather than held forever: no location for
 *   the rest of the session is the worse failure, and with the patch a second
 *   request beside a lingering one is safe.
 * - The grace runs from the first caller's timeout. A late answer from a
 *   released request still reaches a joined caller whose own timer is running
 *   (the fix is real), but never clears the slot of the request that replaced
 *   it.
 */

import Geolocation from '@react-native-community/geolocation';

import { Logger } from '@/utils/logger';

// ============================================================================
// Types
// ============================================================================

export interface PositionFix {
  latitude: number;
  longitude: number;
  /** Metres. Play Services always reports this; kept required for callers. */
  accuracy: number;
}

/**
 * Mirrors the native error shape (`{ code, message }`) so existing callers can
 * keep mapping `code` to their own user-facing copy.
 *
 * Codes follow the W3C geolocation convention the library uses:
 * 1 = permission denied, 2 = position unavailable, 3 = timeout.
 */
export interface PositionFixError {
  code: number;
  message: string;
}

export interface PositionRequestOptions {
  enableHighAccuracy?: boolean;
  /** Passed to native (which stops the request then) and enforced in JS too. */
  timeoutMs?: number;
  maximumAgeMs?: number;
  /** How eagerly the provider reports. Library default is 10 s, which is slow. */
  intervalMs?: number;
}

// ============================================================================
// Constants
// ============================================================================

const DEFAULT_TIMEOUT_MS = 30_000;
const DEFAULT_MAXIMUM_AGE_MS = 10 * 60 * 1000;
const DEFAULT_INTERVAL_MS = 1_000;
/** How long past its own timeout a native request may take to answer. */
export const NATIVE_GRACE_MS = 5_000;

/** Timeout uses code 3 to match the native convention callers already map. */
const TIMEOUT_ERROR_CODE = 3;

// ============================================================================
// Single-flight state
// ============================================================================

/**
 * The one native request that may be in flight, held until the native side
 * answers (or its grace runs out) - not until a caller stops waiting. Module
 * scope on purpose: the callers are independent and process-wide.
 */
let inFlight: Promise<PositionFix> | null = null;

// ============================================================================
// Implementation
// ============================================================================

function requestFromNative(
  options: PositionRequestOptions,
  timeoutMs: number,
): Promise<PositionFix> {
  return new Promise<PositionFix>((resolve, reject) => {
    Geolocation.getCurrentPosition(
      position => {
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
        });
      },
      error => {
        // A late second delivery lands here too and is inert: a settled
        // promise ignores it.
        const failure: PositionFixError = { code: error.code, message: error.message };
        reject(failure);
      },
      {
        enableHighAccuracy: options.enableHighAccuracy ?? true,
        // Native stops the request here: iOS always, Play Services through the
        // patch (unpatched it never read this).
        timeout: timeoutMs,
        maximumAge: options.maximumAgeMs ?? DEFAULT_MAXIMUM_AGE_MS,
        interval: options.intervalMs ?? DEFAULT_INTERVAL_MS,
      },
    );
  });
}

/** One caller's wait: code 3 at `timeoutMs`, leaving the native request running. */
function waitAtMost(request: Promise<PositionFix>, timeoutMs: number): Promise<PositionFix> {
  return new Promise<PositionFix>((resolve, reject) => {
    const timeoutId = setTimeout(() => {
      Logger.warn('[getCurrentPositionOnce] Timed out waiting for a fix', { timeoutMs });
      const timedOut: PositionFixError = {
        code: TIMEOUT_ERROR_CODE,
        message: 'Timed out waiting for a location fix',
      };
      reject(timedOut);
    }, timeoutMs);
    request.then(
      fix => {
        clearTimeout(timeoutId);
        resolve(fix);
      },
      (error: unknown) => {
        clearTimeout(timeoutId);
        reject(error);
      },
    );
  });
}

/**
 * Resolve one position fix, joining any request already in flight.
 *
 * @throws {PositionFixError} `{ code, message }` — never a native `Error`, so
 * callers can branch on `code` without instanceof checks.
 */
export async function getCurrentPositionOnce(
  options: PositionRequestOptions = {},
): Promise<PositionFix> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  let request = inFlight;
  if (request !== null) {
    Logger.debug('[getCurrentPositionOnce] Joining the request already in flight');
  } else {
    // Assign before the first await so a synchronous second caller in the same
    // tick sees it. The slot is cleared when the native side answers, fix or
    // failure, or when its grace runs out - leaking it would dead-end every
    // future location request. Only this request's own slot: a late answer must
    // not free the slot of the request that replaced it.
    const own = requestFromNative(options, timeoutMs);
    const release = () => {
      if (inFlight === own) inFlight = null;
    };
    const graceId = setTimeout(() => {
      Logger.warn('[getCurrentPositionOnce] Native request did not answer by its timeout', {
        timeoutMs,
      });
      release();
    }, timeoutMs + NATIVE_GRACE_MS);
    const answered = () => {
      clearTimeout(graceId);
      release();
    };
    own.then(answered, answered);
    request = own;
    inFlight = own;
  }

  const fix = await waitAtMost(request, timeoutMs);
  return fix;
}

/** Test-only: drops the in-flight reference so suites cannot leak into each other. */
export function resetInFlightPositionRequestForTests(): void {
  inFlight = null;
}
