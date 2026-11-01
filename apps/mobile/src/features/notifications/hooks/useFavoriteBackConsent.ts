import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Freshness } from '@/lib/react-query/freshness';

import {
  consentService,
  type Consents,
  type FavoriteBackConsentAnswer,
} from '../services/consentService';

export const CONSENTS_KEY = ['notifications', 'consents'] as const;

/**
 * The "saved offer is back" consent: its status, and whether the first-save
 * sheet may be shown now. A failed read, or an answer without the consent,
 * leaves `data` undefined and the query in error, which every caller reads
 * as "do not ask": no prompt rather than a wrong one.
 */
const consentsQuery = queryOptions({
  queryKey: CONSENTS_KEY,
  queryFn: ({ signal }) => consentService.getConsents(signal),
  staleTime: Freshness.SHORT,
});

const selectFavoriteBack = (consents: Consents) => consents.favoriteBack;

export function useFavoriteBackConsent(enabled = true) {
  return useQuery({ ...consentsQuery, select: selectFavoriteBack, enabled });
}

/**
 * A stable callback that reads the consents ahead of Settings (beside
 * `usePrefetchNotificationPreferences`), so its row opens with data. Inside
 * the freshness window it does nothing.
 */
export function usePrefetchFavoriteBackConsent() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.prefetchQuery(consentsQuery);
  }, [queryClient]);
}

type FavoriteBackDecision = Pick<FavoriteBackConsentAnswer, 'decision' | 'source'>;

/** The cached consent as the answer will leave it, before the server says so. */
export function applyFavoriteBackDecision(
  consents: Consents,
  decision: FavoriteBackConsentAnswer['decision'],
): Consents {
  return {
    ...consents,
    favoriteBack: {
      // "not_now" leaves the status as it was; the server waits 30 days to ask again.
      status: decision === 'not_now' ? consents.favoriteBack.status : decision,
      promptEligible: false,
    },
  };
}

/**
 * Records an answer, with the language its wording was read in. Optimistic
 * (DESIGN.md §15.3): the cached consent takes the answer at once, so no
 * screen waits on the PUT; a failed PUT puts the previous consent back and
 * the server's view replaces the cache on success.
 *
 * `networkMode: 'always'`: offline, the PUT fails at once (and the caller
 * says so) instead of pausing until the connection returns.
 */
export function useDecideFavoriteBack() {
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: ({ decision, source }: FavoriteBackDecision) =>
      consentService.decideFavoriteBack(decision, source, i18n.resolvedLanguage ?? i18n.language),
    networkMode: 'always',
    onMutate: async ({ decision }: FavoriteBackDecision) => {
      // A read landing after this would overwrite the answer with the old consent.
      await queryClient.cancelQueries({ queryKey: CONSENTS_KEY });
      const previous = queryClient.getQueryData<Consents>(CONSENTS_KEY);
      if (previous !== undefined) {
        queryClient.setQueryData<Consents>(
          CONSENTS_KEY,
          applyFavoriteBackDecision(previous, decision),
        );
      }
      return { previous };
    },
    onError: (_error, _answer, context) => {
      if (context?.previous !== undefined) {
        queryClient.setQueryData<Consents>(CONSENTS_KEY, context.previous);
      }
    },
    onSuccess: (consents: Consents) => {
      queryClient.setQueryData<Consents>(CONSENTS_KEY, consents);
    },
  });
}
