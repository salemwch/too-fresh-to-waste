'use client';

import { useQuery } from '@tanstack/react-query';
import type { ApiSchemas } from '@foodwaste/shared';

import { publicService } from '@/services/public.service';

/**
 * The server's kill switches, read from `GET /config/features`.
 *
 * Each is open until the server says otherwise: while it loads, and when it cannot be
 * read. The API refuses a closed sign-up itself (403 `SIGNUPS_PAUSED`), and
 * the page then reads this again, so a slow or failed read never turns into a
 * missing sign-up form.
 */
export const FEATURE_FLAGS_QUERY_KEY = ['config', 'features'] as const;

/** A switch can be flipped during an incident; one minute is how late a page may notice. */
const FEATURE_FLAGS_STALE_TIME = 60 * 1000;

type Features = ApiSchemas['FeaturesResponseDto'];

/** One read of the switches, shared by every hook below through the query key. */
function useFeature(select: (features: Features) => boolean): boolean {
  const { data } = useQuery({
    queryKey: FEATURE_FLAGS_QUERY_KEY,
    queryFn: async () => {
      const response = await publicService.getFeatures();
      return response.data.data;
    },
    select,
    staleTime: FEATURE_FLAGS_STALE_TIME,
    retry: 1,
  });
  return data ?? true;
}

// Module-level, so `select` keeps its identity and runs only when the data changes.
const selectSignupsOpen = (features: Features) => features.newSignups !== false;
const selectGoogleSignInOpen = (features: Features) => features.googleSignIn !== false;
const selectGoogleSignupOpen = (features: Features) =>
  features.googleSignIn !== false && features.googleSignup !== false;

export function useSignupsOpen(): boolean {
  return useFeature(selectSignupsOpen);
}

/** Signing in with Google (`FEATURE_GOOGLE_SIGN_IN`). Open until the server says otherwise. */
export function useGoogleSignInOpen(): boolean {
  return useFeature(selectGoogleSignInOpen);
}

/**
 * A new account through Google: needs Google sign-in on as well, since the
 * API checks that switch first. `googleSignup` is already false while
 * `FEATURE_NEW_SIGNUPS` is off.
 */
export function useGoogleSignupOpen(): boolean {
  return useFeature(selectGoogleSignupOpen);
}
