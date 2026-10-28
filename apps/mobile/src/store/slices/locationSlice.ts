/**
 * Location Redux Slice
 *
 * Manages user location state for geolocation-based offers discovery.
 *
 * Key features:
 * - GPS location via react-native-geolocation-service
 * - Manual location fallback (city/area search)
 * - Permission status tracking
 * - Location persists indefinitely until manually changed
 * - Preferred radius persistence
 *
 * Privacy requirements:
 * - Never request location on app launch
 * - Never log coordinates with user identifiers
 */

import {
  createSlice,
  createAsyncThunk,
  createSelector,
  type PayloadAction,
  type UnknownAction,
} from '@reduxjs/toolkit';
import Geolocation from '@react-native-community/geolocation';

import { getLastKnownLocation, isLocationEnabled } from '@/native/LastKnownLocation';
import {
  checkLocationAccess,
  requestLocationAccess,
  toPermissionStatus,
} from '@/services/location/locationPermission';
import {
  getCurrentPositionOnce,
  type PositionFixError,
} from '@/services/location/getCurrentPositionOnce';
import { Logger } from '@/utils/logger';
import { CancelledError, TimeoutError, withTimeout } from '@/utils/withTimeout';

import type { LocationErrorCode } from './locationErrors';

Geolocation.setRNConfiguration({
  locationProvider: 'playServices',
  skipPermissionRequests: true,
});

// ============================================================================
// Types
// ============================================================================

export interface LocationCoordinates {
  latitude: number;
  longitude: number;
}

export type LocationSource = 'gps' | 'manual' | null;

interface AuthSuccessMatcherAction {
  type: string;
  payload?: {
    user?: {
      userId?: string;
    };
  };
  [key: string]: unknown;
}

const AUTH_SUCCESS_ACTION_TYPES = new Set([
  'auth/login/fulfilled',
  'auth/verifyEmail/fulfilled',
  'auth/loadStoredAuth/fulfilled',
]);

const AUTH_LOGOUT_ACTION_TYPES = new Set(['auth/logout/fulfilled', 'auth/forceLocalLogout']);

const isAuthSuccessAction = (action: UnknownAction): action is AuthSuccessMatcherAction =>
  AUTH_SUCCESS_ACTION_TYPES.has(action.type);

const isAuthLogoutAction = (action: UnknownAction): boolean =>
  AUTH_LOGOUT_ACTION_TYPES.has(action.type);

/**
 * `restricted`: no prompt and no settings page can allow it (iOS parental
 * controls or a managed device; Android never answers it). Location Services
 * off for the whole phone is not one of these: Android reports it at the fix
 * (`locationServicesOff`), iOS reports it as `blocked`.
 */
export type PermissionStatus = 'undetermined' | 'granted' | 'denied' | 'blocked' | 'restricted';

// Why a location request failed, as a code - see ./locationErrors.
export { type LocationErrorCode } from './locationErrors';

/**
 * What the location header should say. Data, not text: the selector is
 * memoised on location state alone, so text built inside it would keep the
 * old language after a language switch. `useLocation` turns this into copy.
 */
export type LocationDisplay =
  { kind: 'unset' } | { kind: 'currentLocation' } | { kind: 'named'; name: string };

export interface LocationState {
  /** Current coordinates (GPS or manual) */
  coordinates: LocationCoordinates | null;
  /** GPS accuracy in meters (null for manual location) */
  accuracy: number | null;
  /** Source of the location data */
  source: LocationSource;
  /** Unix timestamp when location was acquired */
  timestamp: number | null;
  /** Current permission status */
  permissionStatus: PermissionStatus;
  /** Display name for manual location (e.g., "Paris, France") */
  manualLocationName: string | null;
  /** GPS location name from reverse geocoding (e.g., "Tel Aviv, Israel") */
  gpsLocationName: string | null;
  /** Timestamp when GPS location name was resolved */
  gpsLocationTimestamp: number | null;
  /** Coordinates that produced the GPS location name (for cache comparison) */
  gpsLocationCoordinates: LocationCoordinates | null;
  /** User's preferred search radius in kilometers */
  preferredRadiusKm: number;
  /** Whether we've ever prompted the user for location */
  hasPromptedForLocation: boolean;
  /** Unix timestamp when user dismissed the location prompt */
  promptDismissedAt: number | null;
  /** Loading state for async operations */
  isLoading: boolean;
  /** Why the last location request failed, as a code - translated where it is rendered. */
  error: LocationErrorCode | null;
  /** 🔒 User ID who owns this location data (for multi-account support) */
  userId: string | null;
}

export interface LocationResult {
  success: boolean;
  coordinates?: LocationCoordinates;
  accuracy?: number;
  error?: LocationErrorCode;
  errorCode?: number;
  /** The permission this request found, when it found one short of a grant. */
  permissionStatus?: PermissionStatus;
  /**
   * True when this request was dropped because an identical one was already
   * running. It is not a failure: another caller owns the in-flight request
   * and will update state for everyone. Callers must not show an error or
   * fall back to manual entry on this — they should simply stand down.
   */
  aborted?: boolean;
}

// ============================================================================
// Constants
// ============================================================================

/** Minimum time before re-showing dismissed prompt: 7 days */
const PROMPT_COOLDOWN_MS = 7 * 24 * 60 * 60 * 1000;

/** Geolocation request timeout: 30 seconds (longer for emulators/slow GPS) */
const GEOLOCATION_TIMEOUT_MS = 30000;

/** Maximum age for cached position: 10 minutes */
const MAXIMUM_AGE_MS = 10 * 60 * 1000;

/** Default search radius in kilometers */
const DEFAULT_RADIUS_KM = 15;

/** Acceptable accuracy threshold for cached location (meters) */
const CACHED_ACCURACY_THRESHOLD = 500;

/** Maximum age for native cached location to be considered usable (ms) */
const NATIVE_CACHE_MAX_AGE_MS = 10 * 60 * 1000;

// ============================================================================
// Initial State
// ============================================================================

const initialState: LocationState = {
  coordinates: null,
  accuracy: null,
  source: null,
  timestamp: null,
  permissionStatus: 'undetermined',
  manualLocationName: null,
  gpsLocationName: null,
  gpsLocationTimestamp: null,
  gpsLocationCoordinates: null,
  preferredRadiusKm: DEFAULT_RADIUS_KM,
  hasPromptedForLocation: false,
  promptDismissedAt: null,
  isLoading: false,
  error: null,
  userId: null,
};

// ============================================================================
// Helpers
// ============================================================================

/**
 * Round coordinates to reduce duplicate reverse geocoding calls.
 *
 * **Precision**: 4 decimals ≈ 11m (building-level accuracy)
 * - Suitable for neighborhood/district-level reverse geocoding
 * - Prevents cache misses when user moves short distances (< 10m)
 * - Safe for city boundaries and offer distance filtering
 *
 * **Why 4 decimals?**
 * - 3 decimals (111m) can collapse different neighborhoods in dense cities
 * - 4 decimals (11m) provides neighborhood-level accuracy without excessive API calls
 * - Balances cache hit rate with location precision
 *
 * @param coords - Coordinates to round
 * @returns Rounded coordinates (4 decimal places)
 */
function roundCoordinates(coords: LocationCoordinates): LocationCoordinates {
  return {
    latitude: Math.round(coords.latitude * 10000) / 10000, // 4 decimals ≈ 11m
    longitude: Math.round(coords.longitude * 10000) / 10000,
  };
}

/**
 * Check if coordinates are significantly different (after rounding).
 * Used for cache invalidation.
 *
 * @param a - First coordinates
 * @param b - Second coordinates
 * @returns True if coordinates changed significantly
 */
function coordinatesChanged(a: LocationCoordinates | null, b: LocationCoordinates | null): boolean {
  if (!a || !b) return true;
  const roundedA = roundCoordinates(a);
  const roundedB = roundCoordinates(b);
  return roundedA.latitude !== roundedB.latitude || roundedA.longitude !== roundedB.longitude;
}

/**
 * Maps a geolocation error code (W3C: 1 permission denied, 2 position
 * unavailable, 3 timeout) to the app's LocationErrorCode. The user-facing
 * sentence lives in the locale files under location.errors.<code> and is
 * resolved where it is rendered, so it follows the current language.
 */
function getErrorCode(code: number): LocationErrorCode {
  switch (code) {
    case 1:
      return 'permissionDenied';
    case 2:
      return 'positionUnavailable';
    case 3:
      return 'timeout';
    default:
      return 'unknown';
  }
}

// ============================================================================
// Async Thunks
// ============================================================================

/**
 * Check current permission status without requesting
 */
export const checkPermissionAsync = createAsyncThunk<
  PermissionStatus,
  void,
  { rejectValue: string }
>('location/checkPermission', async (_, { rejectWithValue }) => {
  try {
    const status = toPermissionStatus(await checkLocationAccess());
    Logger.debug('Location permission checked', { status });
    return status;
  } catch (error) {
    Logger.error('Failed to check location permission', {}, error as Error);
    return rejectWithValue('Failed to check location permission');
  }
});

/**
 * Request location permission and get current position.
 *
 * Tiered acquisition for fastest perceived response:
 * 1. Native OS cache (getLastKnownLocation) — 0-50ms
 * 2. The library's own getLastLocation() short-circuit, when a fix newer than
 *    `maximumAge` already exists — 0-50ms
 * 3. A single live fused-provider request — 1-15s, unless location is off for
 *    the whole phone (Android), which is said at once
 *
 * Tier 3 issues exactly one getCurrentPosition call. Two concurrent calls
 * crash the process inside Play Services; see the comment at that call site
 * (step 4 in the body) before changing this.
 */
export const requestLocationAsync = createAsyncThunk<
  LocationResult,
  void,
  { state: { location: LocationState }; rejectValue: LocationResult }
>(
  'location/requestLocation',
  async (_, { rejectWithValue }) => {
    try {
      // ── 1. Request permission ─────────────────────────────────────────────
      // Asked only when nothing is granted yet: Android asks for precise and
      // approximate together, and an approximate grant is enough to browse
      // nearby offers. Asking again over one would show the upgrade-to-precise
      // dialog on every request; checkout asks for that on a tap.
      let access = await checkLocationAccess();
      if (access.grant === 'none' && access.next === 'ask') {
        access = await requestLocationAccess();
      }
      const permStatus = toPermissionStatus(access);

      Logger.info('Location permission requested', { status: permStatus });

      if (permStatus !== 'granted') {
        return rejectWithValue({
          success: false,
          // Restricted gets its own words: "turn it on in Settings" is untrue.
          error: permStatus === 'restricted' ? 'permissionRestricted' : 'permissionNotGranted',
          errorCode: 1,
          permissionStatus: permStatus,
        });
      }

      // ── 2. Try native cached location (0-50ms) ───────────────────────────
      const cached = await getLastKnownLocation();
      if (
        cached != null &&
        cached.accuracy <= CACHED_ACCURACY_THRESHOLD &&
        Date.now() - cached.timestamp < NATIVE_CACHE_MAX_AGE_MS
      ) {
        Logger.info('Location acquired from native cache', {
          accuracy: cached.accuracy,
          age: Date.now() - cached.timestamp,
        });
        return {
          success: true,
          coordinates: { latitude: cached.latitude, longitude: cached.longitude },
          accuracy: cached.accuracy,
        };
      }

      // ── 3. Location off for the whole phone (Android) ───────────────────
      // Every fix would fail, so say so now instead of after the timeout. Only
      // a definite "off": unknown (iOS, a native failure) tries for a fix.
      if ((await isLocationEnabled()) === false) {
        return rejectWithValue({
          success: false,
          error: 'locationServicesOff',
          errorCode: 2,
          permissionStatus: permStatus,
        });
      }

      // ── 4. Single live fused-provider request ─────────────────────────────
      //
      // Routed through getCurrentPositionOnce, which serializes single-shot
      // requests process-wide. This used to issue TWO concurrent
      // getCurrentPosition calls (a fast tier and an accurate tier), which is
      // what crashed the app in release 70: Play Services throws
      // `NullPointerException: Listener must not be null` when the second
      // single-shot callback is delivered. See that module for the full
      // mechanism — and do not call Geolocation.getCurrentPosition from here.
      //
      // High accuracy on purpose: this is the only tier that can produce a
      // first fix, and PRIORITY_LOW_POWER frequently produces none at all
      // indoors. The two cache tiers above already serve the instant path.
      //
      // The failure is caught locally rather than falling through to the outer
      // handler, which would replace this specific, translated message with a
      // generic one.
      try {
        const fix = await getCurrentPositionOnce({
          enableHighAccuracy: true,
          timeoutMs: GEOLOCATION_TIMEOUT_MS,
          maximumAgeMs: MAXIMUM_AGE_MS,
        });

        Logger.info('Location acquired via fused provider', { accuracy: fix.accuracy });
        return {
          success: true,
          coordinates: { latitude: fix.latitude, longitude: fix.longitude },
          accuracy: fix.accuracy,
        };
      } catch (fixError) {
        // getCurrentPositionOnce rejects with `{ code, message }`. Anything
        // else means the native module itself failed, which has no code — treat
        // it as "position unavailable" (2) so the user still gets usable copy.
        const failure = fixError as Partial<PositionFixError> | null | undefined;
        const code = typeof failure?.code === 'number' ? failure.code : 2;
        Logger.warn('Location request failed', { code });
        // Turned off during the search: say so, not "position unavailable".
        if (code === 2 && (await isLocationEnabled()) === false) {
          return rejectWithValue({
            success: false,
            error: 'locationServicesOff',
            errorCode: 2,
            permissionStatus: permStatus,
          });
        }
        return rejectWithValue({
          success: false,
          error: getErrorCode(code),
          errorCode: code,
        });
      }
    } catch (error) {
      Logger.error('Location request failed', {}, error as Error);
      return rejectWithValue({
        success: false,
        error: 'requestFailed',
      });
    }
  },
  {
    /**
     * Single-flight guard. Four screens dispatch this thunk (home banner, home
     * setup modal, home location picker, search) and none of them knew about
     * the others, so two of them firing close together called the native
     * `request()` twice. A second runtime-permission Activity launched while
     * the first is still starting is a window conflict — on some devices the
     * task is pushed to the background, which reads to the user as the app
     * closing itself.
     *
     * Guarding here rather than at each call site is deliberate: a per-caller
     * flag has to be repeated correctly in every screen that ever asks for
     * location, and the one that forgets reintroduces the bug. This is the one
     * place all of them already go through.
     */
    condition: (_, { getState }) => {
      if (getState().location.isLoading) {
        Logger.debug('Location request already in flight, ignoring duplicate');
        return false;
      }
      return true;
    },
  },
);

/**
 * Reverse geocode coordinates to get location name.
 *
 * Production features:
 * - 15-second timeout to prevent indefinite waits
 * - Cache check: skip if we have fresh data for same location
 * - Anti-flicker: never set name to null, only update on success
 * - Coordinate rounding: reduces duplicate API calls
 * - **Proper cancellation**: Respects Redux Toolkit signal for cleanup
 *
 * Cache invalidation:
 * - Coordinates changed (after rounding)
 * - Cached data older than 24 hours
 *
 * @param coordinates - GPS coordinates to reverse geocode
 * @returns Address information with city and country
 */
export const reverseGeocodeAsync = createAsyncThunk<
  { city: string; country: string },
  LocationCoordinates,
  { state: { location: LocationState }; rejectValue: string }
>('location/reverseGeocode', async (coordinates, { getState, rejectWithValue, signal }) => {
  const state = getState().location;

  // ────────────────────────────────────────────────────────────────────────
  // Early Abort Check: Don't start if already cancelled
  // ────────────────────────────────────────────────────────────────────────
  if (signal.aborted) {
    Logger.debug('Reverse geocoding aborted before starting');
    return rejectWithValue('Cancelled');
  }

  // ────────────────────────────────────────────────────────────────────────
  // Cache Check: Skip if we have fresh data for same location
  // ────────────────────────────────────────────────────────────────────────
  // Cache TTL: 1 hour (not 24h) to handle mobile users:
  // - Traveling between cities
  // - Commuting/driving long distances
  // - Moving between neighborhoods
  const CACHE_TTL_MS = 60 * 60 * 1000; // 1 hour
  if (
    state.gpsLocationName &&
    state.gpsLocationTimestamp &&
    state.gpsLocationCoordinates &&
    Date.now() - state.gpsLocationTimestamp < CACHE_TTL_MS &&
    !coordinatesChanged(coordinates, state.gpsLocationCoordinates)
  ) {
    Logger.debug('Using cached GPS location name', {
      name: state.gpsLocationName,
      age: Date.now() - state.gpsLocationTimestamp,
    });
    // Return cached data as successful result
    return { city: state.gpsLocationName, country: '' };
  }

  try {
    // ────────────────────────────────────────────────────────────────────────
    // Dynamic import to avoid circular dependencies
    // Import directly from source file, not barrel export, to break cycle
    // ────────────────────────────────────────────────────────────────────────
    const { nearbyOffersService } = await import('@/features/offers/services/nearbyOffersService');

    // Check if aborted after import
    if (signal.aborted) {
      Logger.debug('Reverse geocoding aborted after import');
      return rejectWithValue('Cancelled');
    }

    // ────────────────────────────────────────────────────────────────────────
    // Round coordinates to improve cache hit rate
    // ────────────────────────────────────────────────────────────────────────
    const roundedCoords = roundCoordinates(coordinates);
    Logger.debug('Reverse geocoding with rounded coordinates', { roundedCoords });

    // ────────────────────────────────────────────────────────────────────────
    // LOCAL JSON LOOKUP — try before the backend call.
    // Geoapify has data gaps for small Tunisian communes (returns amenity-level
    // names or empty city fields). The bundled tunisian-cities.json is
    // authoritative for our market and avoids a network round-trip entirely.
    // "MSAKEN (Messadine)" → extracts "Messadine" as the display label.
    // ────────────────────────────────────────────────────────────────────────
    const { localLocationService } = await import('@/services/location/LocalLocationService');
    const localName = localLocationService.findNearestLocalityName(
      roundedCoords.latitude,
      roundedCoords.longitude,
    );
    if (localName) {
      Logger.info('Reverse geocoding resolved via local JSON', { localName });
      return { city: localName, country: 'Tunisia' };
    }

    /*
     * The deadline is armed here, not earlier.
     *
     * It used to be constructed above, before the local-JSON lookup. A hit
     * there returns early, so nothing ever raced that promise — but its timer
     * was still armed and rejected fifteen seconds later with no handler
     * attached. Sentry recorded a "Reverse geocoding timeout" error for a
     * lookup that had actually succeeded, on the path most Tunisian users take.
     *
     * withTimeout owns the timer for the duration of the call and clears it on
     * every exit, so it cannot outlive the operation it bounds.
     */
    const REVERSE_GEOCODE_TIMEOUT_MS = 15_000;

    // ✅ Pass Redux signal to API call for proper cancellation
    const geocodePromise = nearbyOffersService.reverseGeocode(
      roundedCoords,
      'en',
      signal, // Redux Toolkit will abort this when thunk is cancelled
    );

    const addressInfo = await withTimeout(
      geocodePromise,
      REVERSE_GEOCODE_TIMEOUT_MS,
      signal,
      'Reverse geocoding timeout',
    );

    // Final abort check before returning
    if (signal.aborted) {
      Logger.debug('Reverse geocoding aborted after completion');
      return rejectWithValue('Cancelled');
    }

    // ✅ FIX: Backend returns { primaryAddress: { city, country } }
    // Extract city and country from primaryAddress
    const city = addressInfo.primaryAddress?.city ?? addressInfo.city ?? '';
    const country = addressInfo.primaryAddress?.country ?? addressInfo.country ?? '';

    Logger.info('Reverse geocoding successful', {
      city,
      country,
    });

    return {
      city,
      country,
    };
  } catch (error) {
    // Typed rather than matched on message text: a reworded string would
    // silently fall through to rejectWithValue and surface a raw error to the
    // user instead of the coordinate fallback.
    if (signal.aborted || error instanceof CancelledError) {
      Logger.debug('Reverse geocoding cancelled');
      return rejectWithValue('Cancelled');
    }

    if (error instanceof TimeoutError) {
      Logger.warn('Reverse geocoding timed out, using coordinates as fallback');
      return { city: '', country: 'Tunisia' };
    }

    // i18n-exempt: reverseGeocodeAsync.rejected only logs it.
    const errorMessage = error instanceof Error ? error.message : 'Failed to resolve location name';
    Logger.warn('Reverse geocoding failed', { error: errorMessage });
    return rejectWithValue(errorMessage);
  }
});

// ============================================================================
// Slice
// ============================================================================

const locationSlice = createSlice({
  name: 'location',
  initialState,
  reducers: {
    /**
     * Set GPS coordinates
     */
    setCoordinates: (
      state,
      action: PayloadAction<{
        coordinates: LocationCoordinates;
        accuracy: number | null;
      }>,
    ) => {
      state.coordinates = action.payload.coordinates;
      state.accuracy = action.payload.accuracy;
      state.source = 'gps';
      state.timestamp = Date.now();
      state.manualLocationName = null;
      state.error = null;
    },

    /**
     * Set permission status
     */
    setPermissionStatus: (state, action: PayloadAction<PermissionStatus>) => {
      state.permissionStatus = action.payload;
    },

    /**
     * Set manual location (from city search)
     */
    setManualLocation: (
      state,
      action: PayloadAction<{
        coordinates: LocationCoordinates;
        name: string;
      }>,
    ) => {
      state.coordinates = action.payload.coordinates;
      state.manualLocationName = action.payload.name;
      state.source = 'manual';
      state.timestamp = Date.now();
      state.accuracy = null; // No accuracy for manual location
      state.error = null;
      // Clear GPS location data when manually selecting
      state.gpsLocationName = null;
      state.gpsLocationTimestamp = null;
      state.gpsLocationCoordinates = null;
    },

    /**
     * Set preferred search radius
     */
    setPreferredRadius: (state, action: PayloadAction<number>) => {
      // Clamp to valid range: 1-100 km
      state.preferredRadiusKm = Math.max(1, Math.min(100, action.payload));
    },

    /**
     * Mark that user has dismissed the location prompt
     */
    dismissPrompt: state => {
      state.hasPromptedForLocation = true;
      state.promptDismissedAt = Date.now();
    },

    /**
     * Reset prompt dismissal (show prompt again)
     */
    resetPromptDismissal: state => {
      state.promptDismissedAt = null;
    },

    /**
     * Clear all location data
     */
    clearLocation: state => {
      state.coordinates = null;
      state.accuracy = null;
      state.source = null;
      state.timestamp = null;
      state.manualLocationName = null;
      state.gpsLocationName = null;
      state.gpsLocationTimestamp = null;
      state.gpsLocationCoordinates = null;
      state.error = null;
      // Note: Do NOT clear permissionStatus, hasPromptedForLocation, or preferredRadiusKm
    },

    /**
     * Clear error state
     */
    clearError: state => {
      state.error = null;
    },

    /**
     * 🔒 SECURITY: Clear all location data (called on logout)
     *
     * Prevents location data leak when user is deleted:
     * - User A logs in → Saves location to MMKV
     * - User A deleted → Must clear MMKV location
     * - User B logs in → Should NOT see User A's location
     *
     * GDPR Compliance: Location data must be deleted with user account
     */
    clearAll: () => {
      Logger.info('[LOCATION] Clearing all location data (user logout/deletion)');
      return initialState;
    },
  },
  extraReducers: builder => {
    // checkPermissionAsync
    builder.addCase(checkPermissionAsync.fulfilled, (state, action) => {
      state.permissionStatus = action.payload;
    });

    // requestLocationAsync
    builder.addCase(requestLocationAsync.pending, state => {
      state.isLoading = true;
      state.error = null;
      state.hasPromptedForLocation = true;
    });
    builder.addCase(requestLocationAsync.fulfilled, (state, action) => {
      state.isLoading = false;
      state.permissionStatus = 'granted';
      if (action.payload.coordinates) {
        state.coordinates = action.payload.coordinates;
        state.accuracy = action.payload.accuracy ?? null;
        state.source = 'gps';
        state.timestamp = Date.now();
        state.manualLocationName = null;
      }
    });
    builder.addCase(requestLocationAsync.rejected, (state, action) => {
      state.isLoading = false;
      if (action.payload) {
        state.error = action.payload.error ?? 'requestFailed';
        // Update permission status if denied
        if (action.payload.permissionStatus !== undefined) {
          state.permissionStatus = action.payload.permissionStatus;
        } else if (action.payload.errorCode === 1) {
          // A fix refused for permission, after the permission read granted.
          state.permissionStatus = 'denied';
        }
      }
    });

    // ────────────────────────────────────────────────────────────────────────
    // reverseGeocodeAsync Handlers
    // ────────────────────────────────────────────────────────────────────────
    builder.addCase(reverseGeocodeAsync.fulfilled, (state, action) => {
      const { city } = action.payload;

      // ────────────────────────────────────────────────────────────────────────
      // 🛡️ RACE CONDITION GUARD: Verify coordinates still match
      // ────────────────────────────────────────────────────────────────────────
      // Timeline of race condition:
      // 1. User taps GPS → coords A → reverse geocode A starts
      // 2. User moves → taps GPS → coords B → reverse geocode B starts
      // 3. Geocode A finishes AFTER B → tries to update with wrong city
      //
      // Solution: Only update if result is for CURRENT coordinates
      const geocodedCoords = action.meta.arg; // Coordinates we just geocoded
      const currentCoords = state.coordinates; // Current coordinates in state

      if (!currentCoords || !coordinatesChanged(geocodedCoords, currentCoords)) {
        // ✅ Coordinates match (or very close after rounding) → safe to update

        // Build location name from address components
        const locationName = city || null;

        if (locationName) {
          // ✅ Anti-flicker: only update when we have a valid name
          state.gpsLocationName = locationName;
          state.gpsLocationTimestamp = Date.now();
          // Store which coordinates produced this name (for cache invalidation)
          state.gpsLocationCoordinates = currentCoords;
          Logger.debug('GPS location name resolved', { locationName });
        }
      } else {
        // ❌ Coordinates changed during geocoding → discard stale result
        Logger.warn('Discarding stale reverse geocoding result', {
          geocodedCoords,
          currentCoords,
          staleName: city,
        });
      }
    });

    builder.addCase(reverseGeocodeAsync.rejected, (_state, action) => {
      Logger.warn('Reverse geocoding rejected', { reason: action.payload });
      // ✅ Anti-flicker: DON'T set gpsLocationName to null
      // Keep old value to prevent header from flickering to "Current Location"
      // User will see last known location name or fallback text
    });

    // ────────────────────────────────────────────────────────────────────────
    // 🔒 User switch detection on ANY authentication entry point
    // ────────────────────────────────────────────────────────────────────────
    // Catches ALL ways a user can become authenticated:
    // - auth/login/fulfilled        → manual login
    // - auth/verifyEmail/fulfilled  → email verification auto-login
    // - auth/loadStoredAuth/fulfilled → app restart rehydration
    //
    // Scenario 1: Same user logs out & back in → KEEP location
    // Scenario 2: Account deleted + new signup  → CLEAR location + show prompt
    builder.addMatcher(isAuthSuccessAction, (state, action) => {
      const newUserId = action.payload?.user?.userId;

      if (typeof newUserId !== 'string' || newUserId === '') return;

      // ────────────────────────────────────────────────────────────────────────
      // Case 1: User switch detected (different user authenticating)
      // ────────────────────────────────────────────────────────────────────────
      if (state.userId && state.userId !== newUserId) {
        Logger.info('[LOCATION] User switch detected - clearing old location', {
          oldUserId: state.userId,
          newUserId,
        });
        Object.assign(state, initialState);
        state.userId = newUserId;
        return;
      }

      // ────────────────────────────────────────────────────────────────────────
      // Case 2: Same user or first login with no existing location
      // ────────────────────────────────────────────────────────────────────────
      state.userId = newUserId;
      Logger.info('[LOCATION] User authenticated - location preserved', {
        userId: newUserId,
        hasLocation: !!state.coordinates,
        source: action.type,
      });
    });

    // On logout: keep userId AND location data for re-login detection
    // This allows Case 1 (user switch) to properly detect when a DIFFERENT
    // user logs in after the previous user was deleted or switched accounts.
    //
    // Flow: User A logs out → userId stays "A" → User B logs in →
    //   Case 1 detects "A" !== "B" → clears location → shows prompt
    //
    // Flow: User A logs out → userId stays "A" → User A logs in →
    //   Case 3: same userId → keeps location → no prompt
    builder.addMatcher(isAuthLogoutAction, state => {
      Logger.info('[LOCATION] Logout - preserving userId for re-login detection', {
        userId: state.userId,
        hasLocation: !!state.coordinates,
      });
      // Do NOT clear userId - it's needed to detect user switches on next login
    });
  },
});

// ============================================================================
// Exports
// ============================================================================

export const {
  setManualLocation,
  setPreferredRadius,
  dismissPrompt,
  resetPromptDismissal,
  clearLocation,
  clearError,
} = locationSlice.actions;

export default locationSlice.reducer;

// ============================================================================
// Selectors
// ============================================================================

/**
 * Select whether user has a valid location
 */
export const selectHasValidLocation = (state: { location: LocationState }): boolean =>
  state.location.coordinates !== null;

/**
 * Select whether to show the location prompt banner
 *
 * Show prompt if:
 * - User has never been prompted, OR
 * - User dismissed prompt > 7 days ago
 * AND
 * - Location permission is not already granted
 */
export const selectShouldShowPrompt = (state: { location: LocationState }): boolean => {
  const { hasPromptedForLocation, promptDismissedAt, permissionStatus, coordinates } =
    state.location;

  // Already have location or permission granted
  if (coordinates || permissionStatus === 'granted') {
    return false;
  }

  // Never prompted
  if (!hasPromptedForLocation) {
    return true;
  }

  // Prompt was dismissed - check cooldown
  if (promptDismissedAt) {
    const timeSinceDismissal = Date.now() - promptDismissedAt;
    return timeSinceDismissal > PROMPT_COOLDOWN_MS;
  }

  return false;
};

/**
 * Where the location comes from, for display. GPS and "off" carry an i18n key
 * (`t(labelKey)` where rendered); a manual location carries the place name the
 * user picked, which is shown as is.
 *
 * Not text: the memo only recomputes when location state changes, so a string
 * translated here would keep the old language after a language switch.
 */
export type LocationSourceDisplay =
  | { mode: 'gps'; labelKey: 'location.sourceGps' }
  | { mode: 'off'; labelKey: 'location.sourceOff' }
  | { mode: 'manual'; label: string };

const GPS_SOURCE_DISPLAY: LocationSourceDisplay = Object.freeze({
  mode: 'gps',
  labelKey: 'location.sourceGps',
});

const OFF_SOURCE_DISPLAY: LocationSourceDisplay = Object.freeze({
  mode: 'off',
  labelKey: 'location.sourceOff',
});

/**
 * Select location source display (memoized)
 * ✅ PERFORMANCE: Memoized to prevent unnecessary re-renders
 */
export const selectLocationSourceDisplay = createSelector(
  [
    (state: { location: LocationState }) => state.location.source,
    (state: { location: LocationState }) => state.location.manualLocationName,
  ],
  (source, manualLocationName): LocationSourceDisplay => {
    if (source === 'gps') {
      return GPS_SOURCE_DISPLAY;
    }
    if (source === 'manual' && manualLocationName) {
      return { mode: 'manual', label: manualLocationName };
    }
    return OFF_SOURCE_DISPLAY;
  },
);

/** Names longer than 20 characters are cut for the header. */
const truncateLocationName = (name: string): string =>
  name.length > 20 ? `${name.substring(0, 20)}...` : name;

/**
 * Select formatted display location for header (memoized)
 *
 * ✅ PRODUCTION-GRADE SELECTOR
 * - Handles null/undefined safely with runtime type guards
 * - Truncates long names (> 20 chars) for UI consistency
 * - Returns LocationDisplay data (never null/undefined); useLocation turns it
 *   into translated copy, so the label follows the current language
 * - Memoized to prevent unnecessary component re-renders
 * - Includes validation logging for debugging rehydration issues
 *
 * **Why data, not text?**
 * - The memo only recomputes when location state changes, so a string built
 *   here would keep the old language after a language switch
 * - Formatting that does not depend on language (truncation) stays here
 * - Prevents race conditions during AsyncStorage rehydration
 * - Type-safe: always returns a LocationDisplay, never crashes on undefined
 *
 * **Rehydration safety:**
 * - During rehydration, coordinates may load before location names
 * - This selector defensively checks BOTH coordinates AND names
 * - Falls back to safe defaults instead of crashing
 *
 * @returns What the header should show: unset, current location, or a name
 */
export const selectFormattedLocationDisplay = createSelector(
  [
    (state: { location: LocationState }) => state.location.coordinates,
    (state: { location: LocationState }) => state.location.source,
    (state: { location: LocationState }) => state.location.manualLocationName,
    (state: { location: LocationState }) => state.location.gpsLocationName,
  ],
  (coordinates, source, manualLocationName, gpsLocationName): LocationDisplay => {
    // ────────────────────────────────────────────────────────────────────────
    // 1. NO LOCATION - Return prompt
    // ────────────────────────────────────────────────────────────────────────
    if (!coordinates) {
      return { kind: 'unset' };
    }

    // ────────────────────────────────────────────────────────────────────────
    // 2. GPS LOCATION
    // ────────────────────────────────────────────────────────────────────────
    if (source === 'gps') {
      // Runtime type guard - ensure gpsLocationName is a valid non-empty string
      if (typeof gpsLocationName === 'string' && gpsLocationName.trim().length > 0) {
        return { kind: 'named', name: truncateLocationName(gpsLocationName.trim()) };
      }

      // Fallback during reverse geocoding or if name is null/undefined
      return { kind: 'currentLocation' };
    }

    // ────────────────────────────────────────────────────────────────────────
    // 3. MANUAL LOCATION
    // ────────────────────────────────────────────────────────────────────────

    // Runtime type guard - ensure manualLocationName is a valid non-empty string
    if (typeof manualLocationName === 'string' && manualLocationName.trim().length > 0) {
      return { kind: 'named', name: truncateLocationName(manualLocationName.trim()) };
    }

    // ────────────────────────────────────────────────────────────────────────
    // 4. INCONSISTENT STATE - Coordinates exist but no name
    // This can happen during:
    // - AsyncStorage rehydration (coordinates load before name)
    // - State corruption
    // - Migration from old app version
    // ────────────────────────────────────────────────────────────────────────

    Logger.warn('[selectFormattedLocationDisplay] Inconsistent state detected', {
      hasCoordinates: coordinates !== null && coordinates !== undefined,
      source,
      manualLocationName: manualLocationName === null ? 'null' : typeof manualLocationName,
      gpsLocationName: gpsLocationName === null ? 'null' : typeof gpsLocationName,
      context: 'Coordinates exist but no valid location name - possible rehydration race',
    });

    return { kind: 'unset' };
  },
);
