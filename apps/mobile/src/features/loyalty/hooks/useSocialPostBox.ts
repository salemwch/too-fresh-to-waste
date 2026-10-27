import { useMutation, useQueryClient } from '@tanstack/react-query';

import { Freshness } from '@/lib/react-query/freshness';
import { useQueryWithFocus } from '@/lib/react-query';

import {
  socialPostsService,
  type SocialPostBox,
  type SocialPostClaimView,
  type SubmitSocialPost,
} from '../services/socialPostsService';

import type { ServiceError } from '@/utils/serviceError';

export const SOCIAL_POST_BOX_KEY = ['loyalty', 'social-post-box'] as const;

/**
 * The link box. One cache entry for every screen that reads it (My Points,
 * the order page, the pickup sheet), refetched on focus: a moderator's
 * decision or the next pickup changes it while the app is elsewhere.
 */
export function useSocialPostBox() {
  return useQueryWithFocus<SocialPostBox, Error>(
    SOCIAL_POST_BOX_KEY,
    () => socialPostsService.getBox(),
    { staleTime: Freshness.SHORT, gcTime: 30 * 60_000 },
  );
}

/**
 * Sends a link. On success the box shows the sent link at once (closed until
 * it is checked); on any refusal it is read again, because a 409 means the box
 * moved on the server (a link already sent, or a newer pickup).
 */
export function useSubmitSocialPost() {
  const queryClient = useQueryClient();
  return useMutation<SocialPostClaimView, ServiceError, SubmitSocialPost>({
    mutationFn: body => socialPostsService.submit(body),
    onSuccess: claim => {
      queryClient.setQueryData<SocialPostBox>(SOCIAL_POST_BOX_KEY, box =>
        box ? { ...box, open: false, claim } : box,
      );
    },
    onError: error => {
      if (error.httpStatus === 409) {
        void queryClient.invalidateQueries({ queryKey: SOCIAL_POST_BOX_KEY });
      }
    },
  });
}
