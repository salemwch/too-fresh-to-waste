/**
 * Donation Hooks
 * TanStack Query hooks for donation data fetching with caching and error handling
 */

import { UserRole } from '@foodwaste/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { useAppSelector } from '@/hooks/redux';
import { Freshness } from '@/lib/react-query/freshness';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';

import {
  donationsApi,
  type DonationChoice,
  type DonationGoal,
  type PendingDonations,
} from '../services/donationsApi';
import { isAlreadyGiven } from '../utils/choiceError';

import type { DonationStats } from '../../../types/donations';
import type { ServiceError } from '@/utils/serviceError';
import type { UseQueryResult } from '@tanstack/react-query';

/**
 * `GET /donations/stats` in the cache: read by `useDonationStats`, invalidated
 * by the goal choice and by Home's refresh, so all of them name one key.
 */
export const DONATION_STATS_QUERY_KEY = ['donations', 'stats'] as const;

/** Every donation query lives under `['donations', ...]`. */
const DONATION_KEYS = {
  stats: DONATION_STATS_QUERY_KEY,
  pending: ['donations', 'me', 'pending'] as const,
} as const;

/**
 * ✅ DRY PRINCIPLE: Shared query configuration for all donation hooks
 * Centralizes cache timing and retry strategy
 */
const DONATION_QUERY_CONFIG = {
  staleTime: Freshness.STANDARD,
  gcTime: 10 * 60 * 1000, // 10 minutes - keep in cache longer than stale time
  retry: 2, // Retry failed requests twice before giving up
} as const;

/**
 * Hook to fetch current donation pool statistics
 * - Public endpoint (no auth required)
 * - Cached for 5 minutes to reduce API calls
 * - Supports automatic request cancellation on unmount
 * - Refetch disabled on window focus (appropriate for donation data)
 */
export const useDonationStats = (): UseQueryResult<DonationStats | null, Error> =>
  useQuery<DonationStats | null, Error>({
    queryKey: DONATION_KEYS.stats,
    queryFn: ({ signal }) => donationsApi.getCurrentStats(signal),
    ...DONATION_QUERY_CONFIG,
    refetchOnWindowFocus: false, // Donation stats don't need aggressive refresh
  });

/**
 * The signed-in customer's gifts waiting for their goal: the Profile tab's
 * number, the Profile card's notice and the goal choice all read this one
 * cache entry. Only a consumer has gifts (the route answers 403 to any other
 * role), so for anyone else nothing is requested and `data` stays undefined.
 *
 * `Freshness.SHORT`: the 24 h sweep and the next completed order change it
 * from the server. `refetchOnMount: 'always'` is for the goal choice: it
 * mounts where the customer is about to choose (the pickup sheet opens right
 * after the order completes, DonationImpact), so it reads the server then
 * instead of trusting a count from before the order.
 */
export function usePendingDonations(
  options: { refetchOnMount?: 'always' } = {},
): UseQueryResult<PendingDonations, ServiceError> {
  const isConsumer = useAppSelector(s => s.auth.user?.role) === UserRole.CONSUMER;
  return useQuery<PendingDonations, ServiceError>({
    queryKey: DONATION_KEYS.pending,
    queryFn: ({ signal }) => donationsApi.getPending(signal),
    staleTime: Freshness.SHORT,
    enabled: isConsumer,
    ...(options.refetchOnMount !== undefined ? { refetchOnMount: options.refetchOnMount } : {}),
  });
}

/** Nothing waits: what the server will answer after a choice took them all. */
const clearPending = (pending: PendingDonations | undefined): PendingDonations | undefined =>
  pending === undefined ? undefined : { ...pending, count: 0, amount: 0, earliestDeadline: null };

/**
 * Sends the customer's goal for every waiting gift. Money, so nothing is
 * written before the server answers (no optimistic update): the button spins
 * (performance rule "sends what the user chose") and the choice stays
 * selected on a failure, to send again.
 *
 * - success: the server gave every waiting gift its goal, so the cached count
 *   is 0 at once (the Profile number goes), then pending and the stats are
 *   read again (a gift completed meanwhile comes back with its own count);
 * - 409 `DONATION_NOTHING_PENDING`: they already had their goal; pending is
 *   read again so the number and the choice go;
 * - the component says every failure itself (`OWN_ERROR_UI_META`).
 *
 * `retry: 0` and `networkMode: 'always'`: offline it fails at once with its
 * own message instead of pausing behind a spinner.
 */
export function useChooseDonationGoal() {
  const queryClient = useQueryClient();
  return useMutation<DonationChoice, ServiceError, DonationGoal>({
    mutationFn: category => donationsApi.chooseGoal(category),
    retry: 0,
    networkMode: 'always',
    meta: OWN_ERROR_UI_META,
    onSuccess: () => {
      queryClient.setQueryData<PendingDonations>(DONATION_KEYS.pending, clearPending);
      void queryClient.invalidateQueries({ queryKey: DONATION_KEYS.pending });
      void queryClient.invalidateQueries({ queryKey: DONATION_KEYS.stats });
    },
    onError: error => {
      if (isAlreadyGiven(error)) {
        void queryClient.invalidateQueries({ queryKey: DONATION_KEYS.pending });
      }
    },
  });
}
