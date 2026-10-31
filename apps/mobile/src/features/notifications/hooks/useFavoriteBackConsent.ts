import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Freshness } from '@/lib/react-query/freshness';

import {
  consentService,
  type Consents,
  type FavoriteBackConsentAnswer,
} from '../services/consentService';

export const CONSENTS_KEY = ['notifications', 'consents'] as const;

/**
 * The "saved offer is back" consent: its status, and whether the first-save
 * sheet may be shown now. A failed read leaves `data` undefined, which every
 * caller reads as "do not ask": no prompt rather than a wrong one.
 */
export function useFavoriteBackConsent(enabled = true) {
  return useQuery({
    queryKey: CONSENTS_KEY,
    queryFn: ({ signal }) => consentService.getConsents(signal),
    select: (consents: Consents) => consents.favoriteBack,
    enabled,
    staleTime: Freshness.SHORT,
  });
}

/** Records an answer; the server's view of the consent replaces the cached one. */
export function useDecideFavoriteBack() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ decision, source }: Pick<FavoriteBackConsentAnswer, 'decision' | 'source'>) =>
      consentService.decideFavoriteBack(decision, source),
    onSuccess: (consents: Consents) => {
      queryClient.setQueryData<Consents>(CONSENTS_KEY, consents);
    },
  });
}
