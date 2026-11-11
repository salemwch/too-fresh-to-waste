'use client';

import { useCallback, useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { GoogleMap, MarkerF, PolylineF, useJsApiLoader } from '@react-google-maps/api';
import { MapPinOff, TriangleAlert } from 'lucide-react';
import { Skeleton } from '@foodwaste/ui';

import { EmptyMapState } from '@/components/dashboard/admin/driver-fleet-map';
import { useMapsAuthFailure } from '@/hooks/use-maps-auth-failure';
import {
  ADMIN_MAP_LOADER_ID,
  GOOGLE_MAPS_API_KEY,
  MAP_LIBRARIES,
  TUNIS_CENTRE,
  mapTokenColor,
} from '@/lib/google-maps';
import { cn } from '@/lib/utils';

import type { DriverTrailPoint } from '@/types/admin';

interface MapPoint {
  lat: number;
  lng: number;
}

interface DriverReportMapProps {
  /** Where the driver was when reporting; null on a failure from an old app. */
  driver: MapPoint | null;
  customer: MapPoint | null;
  store: MapPoint | null;
  /** Oldest first, as the API sends it. */
  trail: readonly DriverTrailPoint[];
}

type MarkerKind = 'driver' | 'customer' | 'store';

/**
 * Each marker's token. The legend swatch uses the matching `bg-*` class and
 * the marker reads the same CSS variable (`mapTokenColor`), so the two cannot
 * drift. The route is drawn in the driver's colour: it is the driver's.
 */
const MARKER_TOKEN = {
  driver: 'destructive',
  customer: 'primary',
  store: 'secondary',
} as const satisfies Record<MarkerKind, Parameters<typeof mapTokenColor>[0]>;

const SWATCH_CLASS: Record<MarkerKind, string> = {
  driver: 'bg-destructive',
  customer: 'bg-primary',
  store: 'bg-secondary',
};

const LEGEND_KEY = {
  driver: 'legendDriver',
  customer: 'legendCustomer',
  store: 'legendStore',
} as const satisfies Record<MarkerKind, string>;

/**
 * How the route is drawn: a line from two points, a single dot from one (a
 * polyline of one point draws nothing), nothing from none.
 */
type TrailShape = 'line' | 'point' | null;

function trailShape(points: number): TrailShape {
  if (points >= 2) return 'line';
  if (points === 1) return 'point';
  return null;
}

const MARKER_ORDER: readonly MarkerKind[] = Object.freeze(['store', 'customer', 'driver']);

const MAP_CONTAINER_STYLE = { width: '100%', height: '100%' } as const;
const MAP_OPTIONS = {
  mapTypeControl: false,
  streetViewControl: false,
  fullscreenControl: false,
  clickableIcons: false,
} as const;
const DEFAULT_ZOOM = 15;
/** Room around the framed points, in pixels, so no marker sits on the edge. */
const FIT_PADDING = 48;

/**
 * One report on a map: the driver's position at the report, the customer's
 * checkout pin, the store, and the driver's route on the order. A point the
 * report does not carry is simply not drawn; the page says why.
 */
export function DriverReportMap({ driver, customer, store, trail }: DriverReportMapProps) {
  const t = useTranslations('adminDrivers.reports.detail.map');
  const tFleet = useTranslations('adminDrivers.map');

  const { isLoaded, loadError } = useJsApiLoader({
    id: ADMIN_MAP_LOADER_ID,
    googleMapsApiKey: GOOGLE_MAPS_API_KEY,
    libraries: MAP_LIBRARIES,
  });
  const authFailed = useMapsAuthFailure();

  const markers = useMemo(() => {
    const points: Record<MarkerKind, MapPoint | null> = { driver, customer, store };
    return MARKER_ORDER.flatMap(kind => {
      const position = points[kind];
      return position ? [{ kind, position }] : [];
    });
  }, [driver, customer, store]);

  const path = useMemo(() => trail.map(p => ({ lat: p.lat, lng: p.lng })), [trail]);
  const shape = trailShape(path.length);

  /** Frame every point once, on load. */
  const onLoad = useCallback(
    (map: google.maps.Map) => {
      const all = [...markers.map(m => m.position), ...path];
      if (all.length === 0) return;
      if (all.length === 1) {
        // `fitBounds` on one point zooms to the maximum.
        map.setCenter(all[0]!);
        map.setZoom(DEFAULT_ZOOM);
        return;
      }
      const bounds = new google.maps.LatLngBounds();
      for (const point of all) bounds.extend(point);
      map.fitBounds(bounds, FIT_PADDING);
    },
    [markers, path],
  );

  if (!GOOGLE_MAPS_API_KEY) {
    return <EmptyMapState icon={TriangleAlert} title={t('noKeyTitle')} body={t('noKeyBody')} />;
  }
  if (authFailed) {
    return (
      <EmptyMapState
        icon={TriangleAlert}
        title={tFleet('authErrorTitle')}
        body={tFleet('authErrorBody')}
      />
    );
  }
  if (loadError) {
    return (
      <EmptyMapState
        icon={TriangleAlert}
        title={tFleet('loadErrorTitle')}
        body={tFleet('loadErrorBody')}
      />
    );
  }
  if (markers.length === 0 && path.length === 0) {
    return (
      <EmptyMapState icon={MapPinOff} title={t('noPositionsTitle')} body={t('noPositionsBody')} />
    );
  }
  if (!isLoaded) {
    return <Skeleton className='size-full min-h-[420px] rounded-lg' />;
  }

  const outline = mapTokenColor('card');
  const routeColor = mapTokenColor(MARKER_TOKEN.driver);

  return (
    <div className='relative size-full min-h-[420px] overflow-hidden rounded-lg border border-border/60'>
      <GoogleMap
        mapContainerStyle={MAP_CONTAINER_STYLE}
        center={TUNIS_CENTRE}
        zoom={DEFAULT_ZOOM}
        onLoad={onLoad}
        options={MAP_OPTIONS}
      >
        {shape === 'line' && (
          <PolylineF
            path={path}
            options={{
              ...(routeColor ? { strokeColor: routeColor } : {}),
              strokeOpacity: 0.6,
              strokeWeight: 3,
            }}
          />
        )}
        {shape === 'point' && (
          <MarkerF
            position={path[0]!}
            title={t('legendTrailPoint')}
            // Under every report marker: the driver at the report may stand on it.
            zIndex={0}
            icon={{
              path: google.maps.SymbolPath.CIRCLE,
              ...(routeColor ? { fillColor: routeColor } : {}),
              fillOpacity: 0.6,
              ...(outline ? { strokeColor: outline } : {}),
              strokeWeight: 1,
              scale: 5,
            }}
          />
        )}
        {markers.map(({ kind, position }) => {
          const fill = mapTokenColor(MARKER_TOKEN[kind]);
          return (
            <MarkerF
              key={kind}
              position={position}
              title={t(LEGEND_KEY[kind])}
              // The incident point sits on top of the pin it may overlap.
              zIndex={kind === 'driver' ? 3 : kind === 'customer' ? 2 : 1}
              icon={{
                path: google.maps.SymbolPath.CIRCLE,
                ...(fill ? { fillColor: fill } : {}),
                fillOpacity: 1,
                ...(outline ? { strokeColor: outline } : {}),
                strokeWeight: 2,
                scale: kind === 'driver' ? 10 : 8,
              }}
            />
          );
        })}
      </GoogleMap>
      <ReportMapLegend kinds={markers.map(m => m.kind)} trail={shape} />
    </div>
  );
}

function ReportMapLegend({ kinds, trail }: { kinds: MarkerKind[]; trail: TrailShape }) {
  const t = useTranslations('adminDrivers.reports.detail.map');
  return (
    <ul
      aria-label={t('title')}
      className='absolute bottom-md start-md flex flex-wrap gap-sm rounded-lg border border-border/60 bg-background/95 px-md py-sm shadow-sm backdrop-blur'
    >
      {kinds.map(kind => (
        <li key={kind} className='flex items-center gap-xs text-xs text-muted-foreground'>
          <span
            aria-hidden='true'
            className={cn('size-2.5 shrink-0 rounded-full ring-1 ring-card', SWATCH_CLASS[kind])}
          />
          {t(LEGEND_KEY[kind])}
        </li>
      ))}
      {trail === 'line' && (
        <li className='flex items-center gap-xs text-xs text-muted-foreground'>
          <span aria-hidden='true' className='h-1 w-4 shrink-0 rounded-full bg-destructive/60' />
          {t('legendTrail')}
        </li>
      )}
      {trail === 'point' && (
        <li className='flex items-center gap-xs text-xs text-muted-foreground'>
          <span aria-hidden='true' className='size-2 shrink-0 rounded-full bg-destructive/60' />
          {t('legendTrailPoint')}
        </li>
      )}
    </ul>
  );
}
