import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { useCallback } from 'react';

import { authKeys } from '@/features/auth/queryKeys';
import { Freshness } from '@/lib/react-query/freshness';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';

import {
  mfaSettingsService,
  type MfaDisabled,
  type MfaStatus,
} from '../services/mfaSettingsService';

/**
 * Two-step settings. Only the status is a query; it is keyed under 'auth',
 * which persister.ts never writes to disk, and sign-out clears it.
 *
 * The four writes carry a credential each way (the password or a code in,
 * the secret or backup codes out), so they are mutations that keep nothing:
 * - `gcTime: 0`: the cache drops a mutation, its variables and its data, as
 *   soon as its section lets go of it (`reset()` or unmount), instead of
 *   five minutes later;
 * - `networkMode: 'always'`: offline, the request fails at once instead of
 *   pausing, and only a paused mutation is ever dehydrated to disk;
 * - `OWN_ERROR_UI_META`: the section says why it failed, so the global
 *   handler does not toast a second message.
 * The caller copies what it needs into component state and resets.
 */
const mfaStatusQuery = queryOptions({
  queryKey: authKeys.mfaStatus(),
  queryFn: () => mfaSettingsService.getStatus(),
  staleTime: Freshness.SHORT,
});

const SECRET_MUTATION = {
  gcTime: 0,
  networkMode: 'always',
  meta: OWN_ERROR_UI_META,
} as const;

export function useMfaStatus() {
  return useQuery(mfaStatusQuery);
}

/**
 * Re-reads the status: after every change, and after a refusal that says it
 * moved elsewhere. Not awaited, so the backup codes show without waiting.
 */
export function useRefreshMfaStatus() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: authKeys.mfaStatus() });
  }, [queryClient]);
}

export function useStartMfaSetup() {
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: (currentPassword: string | undefined) =>
      mfaSettingsService.startSetup(currentPassword),
  });
}

/**
 * Turning it on re-reads the status, unless every session ended, this one
 * too ('all-ended'): the request would only meet a dead session, and its
 * refusal would sign the app out under the backup codes still on screen.
 * The section sends the user to sign in again once the codes are saved.
 */
export function useConfirmMfaSetup() {
  const refresh = useRefreshMfaStatus();
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: (code: string) => mfaSettingsService.confirmSetup(code),
    onSuccess: ({ otherSessions }) => {
      if (otherSessions !== 'all-ended') refresh();
    },
  });
}

/** The status query of the account signed in now; sign-out removes it with the whole client. */
const findStatusQuery = (queryClient: QueryClient) =>
  queryClient.getQueryCache().find({ queryKey: authKeys.mfaStatus(), exact: true });

export function useDisableMfa() {
  const queryClient = useQueryClient();
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: (code: string) => mfaSettingsService.disable(code),
    onMutate: () => ({ statusQuery: findStatusQuery(queryClient) }),
    // The answer carries the new status: written, no second read. Only into
    // the status query that was there when it was asked: sign-out clears the
    // client (the query is gone, or a new one belongs to the next account),
    // and the server's answer never lands in a cache sign-out cleared.
    onSuccess: ({ isEnabled, backupCodesRemaining }: MfaDisabled, _code, context) => {
      const current = findStatusQuery(queryClient);
      if (current === undefined || current !== context?.statusQuery) return;
      const status: MfaStatus = { isEnabled, backupCodesRemaining };
      queryClient.setQueryData(authKeys.mfaStatus(), status);
    },
  });
}

export function useRegenerateBackupCodes() {
  const refresh = useRefreshMfaStatus();
  return useMutation({
    ...SECRET_MUTATION,
    mutationFn: (code: string) => mfaSettingsService.regenerateBackupCodes(code),
    onSuccess: () => refresh(),
  });
}
