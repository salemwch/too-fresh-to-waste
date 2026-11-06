import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';
import { useTranslation } from 'react-i18next';

import { Freshness } from '@/lib/react-query/freshness';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';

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
function applyFavoriteBackDecision(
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

/** Names the answer in the mutation cache's log. */
const FAVORITE_BACK_ANSWER_KEY = [...CONSENTS_KEY, 'favorite-back'] as const;

/**
 * Every write of the consents shares this scope: the sheet and the Settings
 * switch both write CONSENTS_KEY, and their PUTs run one after another, in
 * the order they were given.
 */
const CONSENT_WRITES_SCOPE = { id: CONSENTS_KEY.join('/') };

/**
 * Records an answer, with the language its wording was read in. Optimistic
 * (DESIGN.md §15.3): the cached consent takes the answer at once, so the
 * sheet moves on without waiting for the PUT (the Settings switch is disabled
 * while its own save runs, on purpose: one answer of its own at a time).
 *
 * A failed PUT, or an answer without the consent, puts the previous consent
 * back, only while the cache still holds the value this answer wrote: after a
 * sign-out the client was cleared and the cache is the next account's, a
 * value written by a later answer is newer than this one, and a read that
 * replaced it holds the server's state. React Query runs each `onMutate` at
 * once and queues only the PUT of a scoped mutation, so a later answer has
 * always written its value by then.
 *
 * On success the server's answer replaces the cache, even over a read that
 * landed meanwhile (a focus refetch, a prefetch), except: the cache was
 * cleared (sign-out: it stays empty), or a later answer is still pending
 * (its own success brings the server's state after it).
 *
 * With nothing cached before the answer, nothing was written, and a success
 * after a sign-out would seed the cleared cache. No screen reaches that: the
 * sheet opens only after a settled read, the Settings switch renders only
 * once `consent.data` is defined, and logout aborts in-flight requests
 * (`cancelInflightRequests`) before clearing the client, so the PUT rejects.
 *
 * `retry: 0`: a retry would hold every queued answer behind its delay and
 * hold back the failure message; the user can answer again in Settings.
 *
 * `networkMode: 'always'`: offline, the PUT fails at once instead of pausing
 * until the connection returns. The sheet's "yes" and the Settings switch say
 * so with their own toast (so the app's generic one is turned off,
 * `OWN_ERROR_UI_META`); a failed `not_now` is only logged, as the server asks
 * again.
 */
export function useDecideFavoriteBack() {
  const queryClient = useQueryClient();
  const { i18n } = useTranslation();
  return useMutation({
    mutationKey: FAVORITE_BACK_ANSWER_KEY,
    mutationFn: ({ decision, source }: FavoriteBackDecision) =>
      consentService.decideFavoriteBack(decision, source, i18n.resolvedLanguage ?? i18n.language),
    scope: CONSENT_WRITES_SCOPE,
    retry: 0,
    networkMode: 'always',
    meta: OWN_ERROR_UI_META,
    onMutate: async ({ decision }: FavoriteBackDecision) => {
      // A read landing after this would overwrite the answer with the old consent.
      await queryClient.cancelQueries({ queryKey: CONSENTS_KEY });
      const previous = queryClient.getQueryData<Consents>(CONSENTS_KEY);
      // As the cache stores it: structural sharing keeps the old object when equal.
      const written =
        previous === undefined
          ? undefined
          : queryClient.setQueryData<Consents>(
              CONSENTS_KEY,
              applyFavoriteBackDecision(previous, decision),
            );
      return { previous, written };
    },
    onError: (_error, _answer, context) => {
      // Nothing was cached, so nothing was written (and `written` is set whenever `previous` is).
      if (context?.previous === undefined) return;
      if (queryClient.getQueryData<Consents>(CONSENTS_KEY) !== context.written) return;
      queryClient.setQueryData<Consents>(CONSENTS_KEY, context.previous);
    },
    onSuccess: (consents: Consents, _answer, context) => {
      // Signed out meanwhile: the client was cleared, and stays empty.
      const cleared =
        context.written !== undefined &&
        queryClient.getQueryData<Consents>(CONSENTS_KEY) === undefined;
      if (cleared) return;
      // A later answer is queued in the scope. This one still counts as
      // pending while its own callbacks run (query-core dispatches `success`
      // after them), and every earlier one has settled before its PUT ran.
      if (queryClient.isMutating({ mutationKey: FAVORITE_BACK_ANSWER_KEY, exact: true }) > 1) {
        return;
      }
      queryClient.setQueryData<Consents>(CONSENTS_KEY, consents);
    },
  });
}
