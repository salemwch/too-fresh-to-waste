/**
 * Where a delivery goes (DESIGN.md §16, §19-E44).
 *
 * GPS only pre-fills the point; the customer can always set it by moving the
 * map. The map has a centre from the start (`start`: the stored location, the
 * shop, or the city), so delivery never waits on GPS. A point is *confirmed*
 * only by a GPS fix or by the user's own move - never by the start alone,
 * which may be a city centre far from the door. Once the user has moved the
 * map, a fix that arrives later does not move it back.
 *
 * Once confirmed, the point is wherever the map came to rest: the pin sits at
 * the map's centre, so what is sent is what is shown, however the map got
 * there (a drag, a zoom, or the move to a fix).
 *
 * Permission (`locationPermission.ts`) is asked only when this becomes active,
 * i.e. when the user chooses delivery. An approximate grant (Android
 * "Approximate", iOS Precise off) moves the map near the user but confirms
 * nothing: it can be kilometres off, so the user places the pin. Anything short
 * of a fix with a precise grant (a refusal, approximate, no fix) is checked
 * again when the app comes back (from the settings).
 *
 * A grant that cannot be read (the permissions module threw) is treated as
 * approximate: the fix moves the map, the user places the pin. Location off
 * for the whole phone (Android) is said at once, with the system's location
 * settings, instead of waiting out a fix that cannot come.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Linking, Platform } from 'react-native';
import { openSettings as openSystemSettings } from 'react-native-permissions';

import { isLocationEnabled } from '@/native/LastKnownLocation';
import { getCurrentPositionOnce } from '@/services/location/getCurrentPositionOnce';
import {
  checkLocationAccess,
  recheckedNext,
  requestLocationAccess,
  requestPreciseAccess,
  type LocationAccess,
} from '@/services/location/locationPermission';

export interface LatLng {
  lat: number;
  lng: number;
}

/**
 * What GPS is doing: the screen words each one. `denied` can still be asked,
 * `blocked` only in the settings, `restricted` not at all (iOS parental
 * controls, a managed device; Android never answers it). `servicesOff`: location
 * is off for the whole phone (Android; iOS reports it as `blocked`).
 */
export type LocateStatus =
  | 'idle'
  | 'locating'
  | 'found'
  | 'approximate'
  | 'denied'
  | 'blocked'
  | 'restricted'
  | 'servicesOff'
  | 'failed';

/** The one thing the user can do about `status`, if anything. */
export type LocateAction = 'locate' | 'settings' | null;

type PointSource = 'gps' | 'user' | null;

export interface DeliveryPoint {
  /** The map's centre while active; null while inactive. */
  center: LatLng | null;
  /** The confirmed delivery point: a GPS fix or the user's own move. */
  point: LatLng | null;
  source: PointSource;
  status: LocateStatus;
  /** What the status line offers: `locate`, `openSettings`, or nothing. */
  action: LocateAction;
  /** A GPS fix the map should move to; a new value for each fix applied. */
  target: LatLng | null;
  /**
   * Try GPS again, showing the system prompt where it still can: for a refused
   * permission, and for an approximate one (Android's upgrade to precise).
   */
  locate: () => void;
  /**
   * The system settings: the app's page for a permission that can no longer
   * be asked for, the phone's location page when location is off.
   */
  openSettings: () => void;
  /**
   * The map came to rest at `center`; `byUser` when the user's own gesture is
   * known to have moved it (a pan, or the provider's own flag).
   */
  onMapMoved: (center: LatLng, byUser: boolean) => void;
}

/** W3C geolocation code for a refused permission. */
const PERMISSION_DENIED = 1;
const FIX_TIMEOUT_MS = 15_000;
/**
 * The door is where the user is now: a cached fix older than this (the
 * default is 10 minutes, for browsing) may be another street.
 */
const FIX_MAX_AGE_MS = 60_000;
/**
 * A fix no tighter than this (metres) is near the user, not at the door: a
 * precise grant indoors can still answer from the cell network. Unknown
 * accuracy counts as too loose.
 */
const DOOR_ACCURACY_M = 100;
/**
 * About 11 m. A rest this far from where the map was put is the user's move,
 * gesture flag or not: iOS reports none, and a zoom moves the centre without a
 * pan. Settling where it was put (the start, before any point) is not.
 */
const MOVED_DEG = 1e-4;
/** Below this the map has not really moved: nothing to re-price or re-geocode. */
const SAME_DEG = 1e-6;

const apart = (a: LatLng, b: LatLng, deg: number): boolean =>
  Math.abs(a.lat - b.lat) > deg || Math.abs(a.lng - b.lng) > deg;

/** A permission with no grant, as the status the screen words. */
const refusal = (next: LocationAccess['next']): LocateStatus =>
  next === 'ask' ? 'denied' : next === 'settings' ? 'blocked' : 'restricted';

/**
 * Statuses a change made outside the app can turn into something better: the
 * permission, the phone's location switch, or (`failed`) location coming back
 * for a reason the app cannot see.
 */
const SETTLED_SHORT: readonly LocateStatus[] = [
  'approximate',
  'denied',
  'blocked',
  'restricted',
  'servicesOff',
  'failed',
];

/** Android's own location page; the app's settings page cannot turn it on. */
const LOCATION_SOURCE_SETTINGS = 'android.settings.LOCATION_SOURCE_SETTINGS';

export function useDeliveryPoint(active: boolean, start: LatLng): DeliveryPoint {
  const [center, setCenterState] = useState<LatLng | null>(null);
  const [source, setSource] = useState<PointSource>(null);
  const [status, setStatus] = useState<LocateStatus>('idle');
  /** For `approximate`: what can still make it precise. */
  const [approximateNext, setApproximateNext] = useState<LocationAccess['next']>('none');
  const [target, setTarget] = useState<LatLng | null>(null);

  // Read inside async work and map events, where state would be stale.
  const sourceRef = useRef<PointSource>(null);
  const centerRef = useRef<LatLng | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const startRef = useRef(start);
  startRef.current = start;
  /** Bumped on every attempt and on leaving: an older answer is dropped. */
  const attempt = useRef(0);

  const setCenter = useCallback((next: LatLng | null) => {
    centerRef.current = next;
    setCenterState(next);
  }, []);

  /**
   * `fromUser`: a tap, which may show the upgrade prompt for an approximate
   * grant. On its own (choosing delivery, coming back) only a permission never
   * granted is asked for.
   */
  const run = useCallback(
    (fromUser: boolean) => {
      const mine = ++attempt.current;
      const current = () => mine === attempt.current;
      setStatus('locating');

      void (async () => {
        let access: LocationAccess | null = null;
        try {
          access = await checkLocationAccess();
          if (access.next === 'ask') {
            if (access.grant === 'none') {
              access = await requestLocationAccess();
            } else if (fromUser) {
              // The user tapped "Use precise location".
              access = await requestPreciseAccess();
            }
          }
          if (!current()) return;
          if (access.grant === 'none') {
            setStatus(refusal(access.next));
            return;
          }
        } catch {
          // The permissions module could not answer: try for a fix anyway, but
          // treat it as approximate below - an unread grant proves nothing. With
          // no permission the fix is refused, which reads as "location off".
          access = null;
        }
        if (!current()) return;

        // Off for the whole phone: no fix can come, so say it now. Only a
        // definite "off" - unknown (iOS, a native failure) tries for a fix.
        const enabled = await isLocationEnabled();
        if (!current()) return;
        if (enabled === false) {
          setStatus('servicesOff');
          return;
        }

        try {
          const fix = await getCurrentPositionOnce({
            enableHighAccuracy: true,
            timeoutMs: FIX_TIMEOUT_MS,
            maximumAgeMs: FIX_MAX_AGE_MS,
          });
          if (!current()) return;
          const at = { lat: fix.latitude, lng: fix.longitude };
          // An accuracy that is missing or NaN compares false: not at the door.
          const atTheDoor = fix.accuracy <= DOOR_ACCURACY_M;
          if (access?.grant !== 'precise' || !atTheDoor) {
            // Near the user, not at their door (or a grant that could not be
            // read): the map goes there, the point stays theirs to set. The
            // action is only what can change it: the upgrade prompt for an
            // approximate grant, nothing when the grant was not read or the
            // fix itself was loose.
            setApproximateNext(access?.grant === 'approximate' ? access.next : 'none');
            setStatus('approximate');
            if (sourceRef.current !== null) return;
            setCenter(at);
            setTarget(at);
            return;
          }
          setStatus('found');
          // The user's own point stands.
          if (sourceRef.current === 'user') return;
          sourceRef.current = 'gps';
          setSource('gps');
          setCenter(at);
          setTarget(at);
        } catch (error) {
          if (!current()) return;
          const code = (error as { code?: unknown } | null)?.code;
          if (code === PERMISSION_DENIED) {
            setStatus('denied');
            return;
          }
          // Turned off during the search: Android ends it at once, and the
          // way out is the phone's location page, not a retry.
          const enabledNow = await isLocationEnabled();
          if (!current()) return;
          setStatus(enabledNow === false ? 'servicesOff' : 'failed');
        }
      })();
    },
    [setCenter],
  );

  const locate = useCallback(() => run(true), [run]);

  // Closing the screen drops whatever is still on its way. The fix itself is
  // not cancelled here: getCurrentPositionOnce lets native finish it.
  useEffect(
    () => () => {
      attempt.current += 1;
    },
    [],
  );

  useEffect(() => {
    if (!active) {
      attempt.current += 1;
      sourceRef.current = null;
      setSource(null);
      setCenter(null);
      setTarget(null);
      setStatus('idle');
      setApproximateNext('none');
      return;
    }
    setCenter(startRef.current);
    run(false);
  }, [active, run, setCenter]);

  // Back from the settings: a better grant, find the point again; a different
  // refusal (askable again, or no longer restricted), say so.
  useEffect(() => {
    if (!active || !SETTLED_SHORT.includes(status)) return undefined;
    let left = false;
    const recheck = () => {
      void (async () => {
        const access = await checkLocationAccess();
        if (left) return;
        if (access.grant !== 'none') {
          // Turned off meanwhile, over an approximate point: say so.
          const enabled = await isLocationEnabled();
          if (left) return;
          if (enabled === false) {
            if (status !== 'servicesOff') setStatus('servicesOff');
            return;
          }
        }
        if (
          access.grant === 'precise' ||
          (access.grant === 'approximate' && status !== 'approximate')
        ) {
          run(false);
        } else if (access.grant === 'approximate') {
          setApproximateNext(recheckedNext(approximateNext, access.next));
        } else {
          const known = status === 'blocked' ? 'settings' : 'none';
          const refused = refusal(recheckedNext(known, access.next));
          if (refused !== status) setStatus(refused);
        }
      })().catch(() => undefined);
    };
    const subscription = AppState.addEventListener('change', next => {
      if (next === 'active') recheck();
    });
    // Android: location turned on from the notification shade pauses
    // nothing, so 'change' never fires; the window regaining focus does.
    const focus =
      Platform.OS === 'android' && status === 'servicesOff'
        ? AppState.addEventListener('focus', recheck)
        : null;
    return () => {
      left = true;
      subscription.remove();
      focus?.remove();
    };
  }, [active, status, approximateNext, run]);

  const openSettings = useCallback(() => {
    if (status === 'servicesOff' && Platform.OS === 'android') {
      void Linking.sendIntent(LOCATION_SOURCE_SETTINGS).catch(() =>
        openSystemSettings().catch(() => undefined),
      );
      return;
    }
    void openSystemSettings().catch(() => undefined);
  }, [status]);

  const onMapMoved = useCallback(
    (moved: LatLng, byUser: boolean) => {
      // A map event that lands after delivery was left belongs to no point.
      if (!activeRef.current) return;
      const was = centerRef.current;
      const userMoved =
        byUser || (sourceRef.current === null && was !== null && apart(moved, was, MOVED_DEG));
      if (userMoved) {
        sourceRef.current = 'user';
        setSource('user');
      } else if (sourceRef.current === null) {
        // Settling where it was put, with no point yet: not a choice.
        return;
      }
      // A confirmed point follows the pin, wherever the map came to rest.
      if (was === null || apart(moved, was, SAME_DEG)) setCenter(moved);
    },
    [setCenter],
  );

  let action: LocateAction = null;
  if (status === 'blocked' || status === 'servicesOff') action = 'settings';
  else if (status === 'denied' || status === 'failed') action = 'locate';
  else if (status === 'approximate' && approximateNext !== 'none') {
    action = approximateNext === 'ask' ? 'locate' : 'settings';
  }

  return {
    center,
    point: source !== null ? center : null,
    source,
    status,
    action,
    target,
    locate,
    openSettings,
    onMapMoved,
  };
}
