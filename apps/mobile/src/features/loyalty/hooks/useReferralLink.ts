import { queryOptions, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { Freshness } from '@/lib/react-query/freshness';

import { loyaltyService } from '../services/loyaltyService';

/**
 * The user's referral link: one per account, it does not change in a
 * session, hence `STATIC`. The Loyalty screen reads it ahead
 * (`usePrefetchReferralLink`), so the "Refer and earn" sheet opens with it.
 */
const referralLinkQuery = queryOptions({
  queryKey: ['loyalty', 'referralLink'] as const,
  queryFn: ({ signal }) => loyaltyService.getReferralLink(signal),
  select: data => data.referralLink,
  staleTime: Freshness.STATIC,
});

export function useReferralLink(enabled: boolean) {
  return useQuery({ ...referralLinkQuery, enabled });
}

/** A stable callback that reads the link ahead; inside its freshness window it does nothing. */
export function usePrefetchReferralLink() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.prefetchQuery(referralLinkQuery);
  }, [queryClient]);
}
