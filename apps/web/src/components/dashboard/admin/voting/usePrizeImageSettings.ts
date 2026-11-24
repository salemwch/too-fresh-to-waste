'use client';

import type { ApiSchemas } from '@foodwaste/shared';
import { useQuery } from '@tanstack/react-query';

import { votingAdminService } from '@/services/voting.service';

export type PrizeImageSettings = ApiSchemas['PrizeImageSettingsResponseDto'];

/** One request for every prize field of the form (the key dedupes them). */
export const PRIZE_IMAGE_SETTINGS_KEY = ['admin', 'prize-image-settings'] as const;

/**
 * Tries after a failed read, with React Query's growing delay (1 s, 2 s, 4 s),
 * whatever the page's query client defaults to: a dropped request must not
 * leave the form without the limit for the whole visit.
 */
export const PRIZE_IMAGE_SETTINGS_RETRIES = 3;

/**
 * Our storage prefix and the upload limit, from the API
 * (`GET /voting/admin/prize-images/settings`). They change only with a
 * redeploy, so they are read once per page load. Undefined while loading or
 * after every try failed: the form then checks nothing it does not know (and
 * still previews what the image optimiser can load), and the server still
 * refuses a link that is not ours or a file over the limit.
 */
export function usePrizeImageSettings(): PrizeImageSettings | undefined {
  const { data } = useQuery({
    queryKey: PRIZE_IMAGE_SETTINGS_KEY,
    queryFn: async () => {
      const res = await votingAdminService.getPrizeImageSettings();
      return res.data.data;
    },
    staleTime: Infinity,
    retry: PRIZE_IMAGE_SETTINGS_RETRIES,
  });
  return data;
}

/** Whether `url` is a public object of our storage, as far as the prefix tells (the server holds the exact rule). */
export function isOurPrizeImage(url: string, settings: PrizeImageSettings): boolean {
  const prefix = settings.storagePrefix;
  return prefix !== null && url.startsWith(prefix) && url.length > prefix.length;
}
