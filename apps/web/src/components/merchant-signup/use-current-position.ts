'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import type { LatLng } from './manual-business';

/** Why the browser gave no position: each has its own sentence on the form. */
export type PositionFailure = 'denied' | 'unavailable' | 'timeout';

/** A fix older than this is not used; a shop's door is what is wanted. */
const MAX_AGE_MS = 60_000;
/** Past this the browser reports `TIMEOUT` and the form says so. */
const TIMEOUT_MS = 15_000;

/**
 * The browser's GeolocationPositionError codes (1, 2, 3). Read by number: the
 * named constants live on the error object, which jsdom and some browsers do
 * not expose as a class.
 */
function failureOf(code: number): PositionFailure {
  if (code === 1) return 'denied';
  if (code === 3) return 'timeout';
  return 'unavailable';
}

/**
 * "Use my current location": one high-accuracy fix from `navigator.geolocation`.
 * A browser with no geolocation, or one that is refused, gives a failure the
 * form explains; the merchant can still place the pin on the map. An answer
 * that arrives after the form is gone, or after a later request was made, is
 * dropped: only the latest answer moves the pin.
 */
export function useCurrentPosition(onPosition: (position: LatLng) => void) {
  const [locating, setLocating] = useState(false);
  const [failure, setFailure] = useState<PositionFailure | null>(null);
  const mountedRef = useRef(true);
  const onPositionRef = useRef(onPosition);
  /** The latest request: an earlier answer arriving after it is dropped. */
  const requestRef = useRef(0);

  useEffect(() => {
    onPositionRef.current = onPosition;
  }, [onPosition]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const locate = useCallback(() => {
    setFailure(null);
    const geolocation = typeof navigator === 'undefined' ? undefined : navigator.geolocation;
    if (!geolocation) {
      setFailure('unavailable');
      return;
    }
    setLocating(true);
    requestRef.current += 1;
    const request = requestRef.current;
    const isCurrent = () => mountedRef.current && request === requestRef.current;
    geolocation.getCurrentPosition(
      position => {
        if (!isCurrent()) return;
        setLocating(false);
        onPositionRef.current({
          lat: position.coords.latitude,
          lng: position.coords.longitude,
        });
      },
      error => {
        if (!isCurrent()) return;
        setLocating(false);
        setFailure(failureOf(error.code));
      },
      { enableHighAccuracy: true, maximumAge: MAX_AGE_MS, timeout: TIMEOUT_MS },
    );
  }, []);

  return { locate, locating, failure };
}
