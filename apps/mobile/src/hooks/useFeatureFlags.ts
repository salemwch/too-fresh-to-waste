import { useQuery, useQueryClient } from '@tanstack/react-query';
import axios from 'axios';
import { useEffect } from 'react';

import { environment } from '@/config/environment';
import { Freshness } from '@/lib/react-query/freshness';

import { subscribeFeatureSwitchRefusal } from './featureSwitchRefusal';

/**
 * Server-controlled switches for features that are already shipped in the
 * binary.
 *
 * The point is release latency. Anything gated behind a compile-time constant
 * or a `react-native-config` value needs a new AAB and a Play review to change
 * — days. Anything gated here changes with a backend restart — minutes. Use
 * this for any feature that might have to be turned off in a hurry.
 *
 * The server enforces every one of these itself; the app only stops offering
 * what is off.
 */
export interface FeatureFlags {
  /** Konnect card payment at checkout. Cash on pickup/delivery is unaffected. */
  onlinePayment: boolean;
  /** New delivery orders. Orders already placed are unaffected. */
  deliveryOrders: boolean;
  /** The Google button on sign-in and sign-up. */
  googleSignIn: boolean;
  /** New accounts through Google (the API also refuses them when sign-ups are paused). */
  googleSignup: boolean;
  /** Public sign-up (email and Google). */
  newSignups: boolean;
}

/**
 * What we assume before the first response lands, when the request fails and
 * nothing is saved from an earlier launch, and for a field an older API does
 * not send.
 *
 * `false` for anything that takes money. A flag we could not read is not a
 * reason to offer a payment path we cannot verify is working — and defaulting
 * to `false` also means the button never flashes in and back out on a cold
 * start with a slow connection.
 *
 * `true` for the kill switches: they are on unless someone turned them off,
 * and the API refuses anyway if they are (`noteFeatureSwitchRefusal` then
 * refetches). Hiding sign-up or delivery whenever the network is slow would
 * turn a bad connection into a missing feature.
 */
const FALLBACK: FeatureFlags = Object.freeze({
  onlinePayment: false,
  deliveryOrders: true,
  googleSignIn: true,
  googleSignup: true,
  newSignups: true,
});

/** Persisted to disk (`lib/react-query/persister.ts`), so a cold start offline keeps the last answer. */
export const FEATURE_FLAGS_QUERY_KEY = ['config', 'features'] as const;

/** Each field the server sent as a boolean; anything else is the fallback. */
export function toFeatureFlags(payload: unknown): FeatureFlags {
  const sent = (payload ?? {}) as Partial<Record<keyof FeatureFlags, unknown>>;
  const read = (key: keyof FeatureFlags): boolean => {
    const value = sent[key];
    return typeof value === 'boolean' ? value : FALLBACK[key];
  };
  return {
    onlinePayment: read('onlinePayment'),
    deliveryOrders: read('deliveryOrders'),
    googleSignIn: read('googleSignIn'),
    googleSignup: read('googleSignup'),
    newSignups: read('newSignups'),
  };
}

export function useFeatureFlags(): FeatureFlags {
  const queryClient = useQueryClient();
  const { data } = useQuery({
    queryKey: FEATURE_FLAGS_QUERY_KEY,
    queryFn: async (): Promise<unknown> => {
      const response = await axios.get<{ data: unknown }>(
        `${environment.api.baseUrl}/config/features`,
        { timeout: 5000 },
      );
      return response.data.data;
    },
    // In `select`, not the queryFn, so a copy restored from disk by an older
    // build is read the same way. A stable function: React Query memoises it.
    select: toFeatureFlags,
    // STANDARD, not STATIC: this doubles as a kill switch, and a 30-minute tier
    // would mean half an hour of a broken payment path still being offered.
    staleTime: Freshness.STANDARD,
    retry: 1,
  });

  // A refusal means the copy here is out of date: read it again now. Several
  // mounted screens each invalidate, and React Query runs one request.
  useEffect(
    () =>
      subscribeFeatureSwitchRefusal(() => {
        void queryClient.invalidateQueries({ queryKey: FEATURE_FLAGS_QUERY_KEY });
      }),
    [queryClient],
  );

  return data ?? FALLBACK;
}
