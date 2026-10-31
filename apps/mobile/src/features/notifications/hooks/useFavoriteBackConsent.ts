import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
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
export function useFavoriteBackConsent(enabled = true) {
  return useQuery({
    queryKey: CONSENTS_KEY,
    queryFn: ({ signal }) => consentService.getConsents(signal),
    select: (consents: Consents) => consents.favoriteBack,
    enabled,
    staleTime: Freshness.SHORT,
  });
}

/**
 * Records an answer, with the language its wording was read in; the server's
 * view of the consent replaces the cached one.
 *
 * `networkMode: 'always'`: offline, the PUT fails at once (and the caller
 * says so) instead of pausing until the connection returns, which would hold
 * the sheet's buttons and the Settings switch in "saving" meanwhile.
 */
export function useDecideFavoriteBack() {
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationFn: ({ decision, source }: Pick<FavoriteBackConsentAnswer, 'decision' | 'source'>) =>
      consentService.decideFavoriteBack(decision, source, i18n.resolvedLanguage ?? i18n.language),
    networkMode: 'always',
    onSuccess: (consents: Consents) => {
      queryClient.setQueryData<Consents>(CONSENTS_KEY, consents);
    },
  });
}
