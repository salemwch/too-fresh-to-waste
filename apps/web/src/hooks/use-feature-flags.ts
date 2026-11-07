'use client';

import { useQuery } from '@tanstack/react-query';

import { publicService } from '@/services/public.service';

/**
 * Whether public sign-up is open (`FEATURE_NEW_SIGNUPS`), read from
 * `GET /config/features`.
 *
 * Open until the server says otherwise: while it loads, and when it cannot be
 * read. The API refuses a closed sign-up itself (403 `SIGNUPS_PAUSED`), and
 * the page then reads this again, so a slow or failed read never turns into a
 * missing sign-up form.
 */
export const FEATURE_FLAGS_QUERY_KEY = ['config', 'features'] as const;

/** A switch can be flipped during an incident; one minute is how late a page may notice. */
const FEATURE_FLAGS_STALE_TIME = 60 * 1000;

export function useSignupsOpen(): boolean {
  const { data } = useQuery({
    queryKey: FEATURE_FLAGS_QUERY_KEY,
    queryFn: async () => {
      const response = await publicService.getFeatures();
      return response.data.data;
    },
    select: features => features.newSignups !== false,
    staleTime: FEATURE_FLAGS_STALE_TIME,
    retry: 1,
  });
  return data ?? true;
}
