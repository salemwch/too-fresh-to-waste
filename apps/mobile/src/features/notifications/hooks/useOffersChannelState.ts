import { useFocusEffect } from '@react-navigation/native';
import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect } from 'react';
import { AppState, Platform } from 'react-native';

import { Freshness } from '@/lib/react-query/freshness';
import type { ChannelReading } from '@/native/NotificationChannels';

import { readOffersChannel } from '../services/offersChannel';

const OFFERS_CHANNEL_KEY = ['notifications', 'offersChannel'] as const;

/**
 * What the phone does with the Offers channel (Android only; `null` on iOS,
 * while disabled, before the first read lands, or when the read fails: the
 * caller then shows nothing).
 *
 * The user changes the channel in the phone's settings, outside the app, so
 * it is read again on each return to the app (one read per resume: the query
 * does not also refetch on TanStack's window focus) and when the screen
 * gains focus again. A native read, not a request: it runs offline too.
 *
 * A reading kept in the cache while the hook was disabled comes back as soon
 * as it is enabled again, until the re-read lands: callers decide from the
 * reading's own `appEnabled` (isOffersChannelOff), never from a separate
 * permission read alone.
 */
export function useOffersChannelState(enabled: boolean): ChannelReading | null {
  const active = enabled && Platform.OS === 'android';
  const { data, refetch } = useQuery({
    queryKey: OFFERS_CHANNEL_KEY,
    queryFn: readOffersChannel,
    enabled: active,
    staleTime: Freshness.SHORT,
    refetchOnWindowFocus: false,
    networkMode: 'always',
    retry: false,
  });

  // A read already running answers for this one too.
  const reread = useCallback(() => {
    void refetch({ cancelRefetch: false });
  }, [refetch]);

  useEffect(() => {
    if (!active) return undefined;
    const subscription = AppState.addEventListener('change', state => {
      if (state === 'active') reread();
    });
    return () => subscription.remove();
  }, [active, reread]);

  // The first focus is the mount: it joins the mount's read rather than starting a second one.
  useFocusEffect(
    useCallback(() => {
      if (active) reread();
    }, [active, reread]),
  );

  return active ? (data ?? null) : null;
}
