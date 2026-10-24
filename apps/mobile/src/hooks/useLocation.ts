/**
 * useLocation Hook
 *
 * Provides a unified interface for location management in the app.
 * Wraps Redux location slice with convenient methods and computed values.
 *
 * Features:
 * - GPS location via react-native-geolocation-service
 * - Manual location fallback (city search)
 * - Permission status tracking
 * - Location persists indefinitely until manually changed
 * - Preferred radius management
 *
 * Usage:
 * ```tsx
 * const {
 *   coordinates,
 *   hasLocation,
 *   requestLocation,
 *   shouldShowPrompt
 * } = useLocation();
 * ```
 */

import { useCallback, useMemo } from 'react';
import { useTranslation } from 'react-i18next';

import {
  type LocationCoordinates,
  type LocationErrorCode,
  type LocationResult,
  type LocationSource,
  type LocationSourceDisplay,
  type PermissionStatus,
  checkPermissionAsync,
  requestLocationAsync,
  setManualLocation,
  setPreferredRadius,
  dismissPrompt,
  resetPromptDismissal,
  clearLocation,
  clearError,
  selectHasValidLocation,
  selectShouldShowPrompt,
  selectLocationSourceDisplay,
  selectFormattedLocationDisplay,
} from '@/store/slices/locationSlice';

import { useAppDispatch, useAppSelector } from './redux';

// ============================================================================
// Types
// ============================================================================

interface UseLocationReturn {
  // ─────────────────────────────────────────────────────────────────────────
  // State
  // ─────────────────────────────────────────────────────────────────────────

  /** Current coordinates (GPS or manual) */
  coordinates: LocationCoordinates | null;

  /** GPS accuracy in meters (null for manual) */
  accuracy: number | null;

  /** Source of location: 'gps', 'manual', or null */
  source: LocationSource;

  /** Current permission status */
  permissionStatus: PermissionStatus;

  /** Whether location request is in progress */
  isLoading: boolean;

  /** Why the last request failed - a code; render it as t('location.errors.<code>') */
  error: LocationErrorCode | null;

  /** User's preferred search radius in km */
  preferredRadiusKm: number;

  /** Display name for manual location */
  manualLocationName: string | null;

  /** GPS location name from reverse geocoding (e.g., "Tel Aviv, Israel") */
  gpsLocationName: string | null;

  /** Timestamp when GPS location name was resolved */
  gpsLocationTimestamp: number | null;

  // ─────────────────────────────────────────────────────────────────────────
  // Computed
  // ─────────────────────────────────────────────────────────────────────────

  /** Whether user has any location set */
  hasLocation: boolean;

  /** Whether location is valid (exists and not expired) */
  hasValidLocation: boolean;

  /** Whether to show location prompt banner */
  shouldShowPrompt: boolean;

  /** Location mode for display: gps/off carry an i18n `labelKey`, manual the place name */
  locationSourceDisplay: LocationSourceDisplay;

  /**
   * ✅ NEW: Formatted location display string (presentation-ready)
   * - Pre-formatted with truncation (> 20 chars)
   * - Never null/undefined (always returns safe string)
   * - Handles rehydration races safely
   * - Use this directly in UI instead of formatLocationName()
   */
  formattedLocationDisplay: string;

  // ─────────────────────────────────────────────────────────────────────────
  // Actions
  // ─────────────────────────────────────────────────────────────────────────

  /**
   * Request location permission and get current GPS position
   * @returns Promise with result containing coordinates or error
   */
  requestLocation: () => Promise<LocationResult>;

  /**
   * Check current permission status without requesting
   * @returns Promise with current permission status
   */
  checkPermission: () => Promise<PermissionStatus>;

  /**
   * Set location manually (from city/area search)
   * @param coordinates - Lat/lng coordinates
   * @param name - Display name (e.g., "Paris, France")
   */
  setManualLocationValue: (coordinates: LocationCoordinates, name: string) => void;

  /**
   * Set preferred search radius
   * @param radiusKm - Radius in kilometers (1-100)
   */
  setRadius: (radiusKm: number) => void;

  /**
   * Clear all location data
   */
  clearLocationData: () => void;

  /**
   * Dismiss the location prompt banner
   */
  dismissLocationPrompt: () => void;

  /**
   * Reset prompt dismissal (show prompt again)
   */
  resetLocationPrompt: () => void;

  /**
   * Clear error state
   */
  clearLocationError: () => void;
}

// ============================================================================
// Hook Implementation
// ============================================================================

export function useLocation(): UseLocationReturn {
  const dispatch = useAppDispatch();

  // ─────────────────────────────────────────────────────────────────────────
  // Select state from Redux
  // ─────────────────────────────────────────────────────────────────────────

  const locationState = useAppSelector(state => state.location);
  const hasValidLocation = useAppSelector(selectHasValidLocation);
  const shouldShowPrompt = useAppSelector(selectShouldShowPrompt);
  const locationSourceDisplay = useAppSelector(selectLocationSourceDisplay);
  // The selector returns data; the copy is built here so it follows the
  // current language (useTranslation re-renders on a language change).
  const { t } = useTranslation();
  const locationDisplay = useAppSelector(selectFormattedLocationDisplay);
  const formattedLocationDisplay = useMemo(() => {
    if (locationDisplay.kind === 'named') return locationDisplay.name;
    return t(
      locationDisplay.kind === 'currentLocation'
        ? 'location.currentLocation'
        : 'location.setLocation',
    );
  }, [locationDisplay, t]);

  const {
    coordinates,
    accuracy,
    source,
    permissionStatus,
    isLoading,
    error,
    preferredRadiusKm,
    manualLocationName,
    gpsLocationName,
    gpsLocationTimestamp,
  } = locationState;

  // ─────────────────────────────────────────────────────────────────────────
  // Action handlers
  // ─────────────────────────────────────────────────────────────────────────

  const requestLocation = useCallback(async (): Promise<LocationResult> => {
    try {
      const result = await dispatch(requestLocationAsync()).unwrap();
      return result;
    } catch (requestError) {
      // The thunk's `condition` guard aborts duplicate requests while one is
      // already in flight. That rejects with a ConditionError carrying no
      // payload — it is not a location failure, so it must not be reported as
      // one. Returning a silent unsuccessful result lets the caller stand
      // down while the in-flight request goes on to update state for both.
      if ((requestError as { name?: string } | null)?.name === 'ConditionError') {
        return { success: false, aborted: true };
      }
      // Any real error is already in Redux state via the rejected action.
      return requestError as LocationResult;
    }
  }, [dispatch]);

  const checkPermission = useCallback(async (): Promise<PermissionStatus> => {
    try {
      const status = await dispatch(checkPermissionAsync()).unwrap();
      return status;
    } catch {
      return 'undetermined';
    }
  }, [dispatch]);

  const setManualLocationValue = useCallback(
    (coords: LocationCoordinates, name: string) => {
      dispatch(setManualLocation({ coordinates: coords, name }));
    },
    [dispatch],
  );

  const setRadius = useCallback(
    (radiusKm: number) => {
      dispatch(setPreferredRadius(radiusKm));
    },
    [dispatch],
  );

  const clearLocationData = useCallback(() => {
    dispatch(clearLocation());
  }, [dispatch]);

  const dismissLocationPrompt = useCallback(() => {
    dispatch(dismissPrompt());
  }, [dispatch]);

  const resetLocationPrompt = useCallback(() => {
    dispatch(resetPromptDismissal());
  }, [dispatch]);

  const clearLocationError = useCallback(() => {
    dispatch(clearError());
  }, [dispatch]);

  // ─────────────────────────────────────────────────────────────────────────
  // Return hook interface
  // ─────────────────────────────────────────────────────────────────────────

  return {
    // State
    coordinates,
    accuracy,
    source,
    permissionStatus,
    isLoading,
    error,
    preferredRadiusKm,
    manualLocationName,
    gpsLocationName,
    gpsLocationTimestamp,

    // Computed
    /**
     * ✅ FIXED: More robust hasLocation check
     * - Checks coordinates exist AND at least one location name exists
     * - Prevents rehydration race where coordinates load before names
     * - Uses runtime type guards for safety
     */
    hasLocation: Boolean(
      coordinates &&
      (source === 'gps'
        ? typeof gpsLocationName === 'string' && gpsLocationName.trim().length > 0
        : typeof manualLocationName === 'string' && manualLocationName.trim().length > 0),
    ),
    hasValidLocation,
    shouldShowPrompt,
    locationSourceDisplay,
    formattedLocationDisplay,

    // Actions
    requestLocation,
    checkPermission,
    setManualLocationValue,
    setRadius,
    clearLocationData,
    dismissLocationPrompt,
    resetLocationPrompt,
    clearLocationError,
  };
}

// ============================================================================
// Re-export types for convenience
// ============================================================================
