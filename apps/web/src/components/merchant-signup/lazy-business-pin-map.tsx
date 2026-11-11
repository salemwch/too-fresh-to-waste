'use client';

import { useEffect, type ComponentType } from 'react';
import dynamic from 'next/dynamic';

import { Skeleton } from '@/components/ui/skeleton';

import type { BusinessPinMapProps } from './business-pin-map';

/**
 * Stands in for the map when its chunk could not be fetched (offline, or a
 * deploy replaced it): the form is told, as for a refused key, and falls back
 * to "Use my current location". Thrown instead, the failure would reach the
 * route's error page and drop everything the merchant typed.
 */
function MapChunkUnavailable({ onUnavailable }: BusinessPinMapProps) {
  useEffect(() => {
    onUnavailable();
  }, [onUnavailable]);
  return null;
}

/**
 * The pin map, loaded only when a merchant opens "My business is not on Google
 * Maps": `@react-google-maps/api` and its loader stay out of the sign-up
 * page's first load and out of every other route. The skeleton holds the
 * map's height.
 */
export const LazyBusinessPinMap = dynamic(
  () =>
    import('./business-pin-map').then(
      (module): ComponentType<BusinessPinMapProps> => module.BusinessPinMap,
      (): ComponentType<BusinessPinMapProps> => MapChunkUnavailable,
    ),
  { ssr: false, loading: () => <Skeleton className='h-64 w-full rounded-xl' /> },
);
