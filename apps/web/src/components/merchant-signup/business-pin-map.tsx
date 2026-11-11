'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { GoogleMap, MarkerF, useJsApiLoader } from '@react-google-maps/api';

import { Skeleton } from '@/components/ui/skeleton';
import { GOOGLE_MAPS_API_KEY, TUNIS_CENTRE } from '@/lib/google-maps';

import type { LatLng } from './manual-business';

/**
 * Hoisted: `useJsApiLoader` treats the array as part of its identity, and a
 * fresh literal each render re-runs the loader (as in `driver-fleet-map`).
 * Same id and libraries as no other loader on this page, so it never clashes.
 */
const MAP_LIBRARIES: 'places'[] = [];
const MAP_CONTAINER_STYLE = { width: '100%', height: '100%' } as const;
const CITY_ZOOM = 12;
const STREET_ZOOM = 17;
const MAP_OPTIONS = {
  mapTypeControl: false,
  streetViewControl: false,
  fullscreenControl: false,
  clickableIcons: false,
} as const;

declare global {
  interface Window {
    // Declared as in `driver-fleet-map`: the Maps API calls it when the key is refused.
    gm_authFailure?: (() => void) | undefined;
  }
}

const pointOf = (event: google.maps.MapMouseEvent): LatLng | null =>
  event.latLng ? { lat: event.latLng.lat(), lng: event.latLng.lng() } : null;

/**
 * The map pin of a business entered by hand. A click sets the pin, the pin
 * can be dragged, and a pin set from elsewhere ("Use my current location")
 * brings the map to it. When the script fails to load, or Google refuses the
 * key, `onUnavailable` lets the form fall back to the location button.
 *
 * Loaded through `LazyBusinessPinMap` only: the Maps loader stays out of every
 * route's first load, this one included.
 */
export interface BusinessPinMapProps {
  pin: LatLng | null;
  onPin: (point: LatLng) => void;
  onUnavailable: () => void;
  /** The map's accessible name. */
  label: string;
}

export function BusinessPinMap({ pin, onPin, onUnavailable, label }: BusinessPinMapProps) {
  const { isLoaded, loadError } = useJsApiLoader({
    id: 'tftw-merchant-signup-pin',
    googleMapsApiKey: GOOGLE_MAPS_API_KEY,
    libraries: MAP_LIBRARIES,
  });
  const [authFailed, setAuthFailed] = useState(false);
  const mapRef = useRef<google.maps.Map | null>(null);
  /** The pin as of the last render, read when the map loads. */
  const pinRef = useRef(pin);
  useEffect(() => {
    pinRef.current = pin;
  }, [pin]);
  /** Where the map opens: the pin when there is one, else Tunis. Never re-read after. */
  const [initialCentre] = useState<LatLng>(() => pin ?? TUNIS_CENTRE);
  const [initialZoom] = useState(() => (pin ? STREET_ZOOM : CITY_ZOOM));

  useEffect(() => {
    // Chained and restored, as the fleet map does: the global is page-wide.
    const previous = window.gm_authFailure;
    window.gm_authFailure = () => {
      setAuthFailed(true);
      previous?.();
    };
    return () => {
      window.gm_authFailure = previous;
    };
  }, []);

  const unavailable = authFailed || loadError !== undefined;
  useEffect(() => {
    if (unavailable) onUnavailable();
  }, [unavailable, onUnavailable]);

  // A pin set outside the map (the location button) is brought into view.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !pin) return;
    if (map.getBounds()?.contains(pin)) return;
    map.panTo(pin);
    map.setZoom(STREET_ZOOM);
  }, [pin]);

  // A pin set while the script was still loading (the location button) was
  // missed by the effect above, and the map opens where it was first asked:
  // it is brought to the pin as it loads.
  const handleLoad = useCallback(
    (map: google.maps.Map) => {
      mapRef.current = map;
      const latest = pinRef.current;
      if (latest && latest !== initialCentre) {
        map.panTo(latest);
        map.setZoom(STREET_ZOOM);
      }
    },
    [initialCentre],
  );
  const handleUnmount = useCallback(() => {
    mapRef.current = null;
  }, []);
  const handlePoint = useCallback(
    (event: google.maps.MapMouseEvent) => {
      const point = pointOf(event);
      if (point) onPin(point);
    },
    [onPin],
  );

  if (unavailable) return null;
  if (!isLoaded) return <Skeleton className='h-64 w-full rounded-xl' />;

  return (
    <div
      role='application'
      aria-label={label}
      className='h-64 w-full overflow-hidden rounded-xl border border-input'
    >
      <GoogleMap
        mapContainerStyle={MAP_CONTAINER_STYLE}
        center={initialCentre}
        zoom={initialZoom}
        onLoad={handleLoad}
        onUnmount={handleUnmount}
        onClick={handlePoint}
        options={MAP_OPTIONS}
      >
        {pin && <MarkerF position={pin} draggable onDragEnd={handlePoint} />}
      </GoogleMap>
    </div>
  );
}
