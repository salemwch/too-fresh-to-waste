import {
  SESSION_GONE_ERROR_CODE,
  SESSION_SIGN_OUT_ERROR_CODES,
  type SessionSignOutErrorCode,
} from '@foodwaste/shared';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useCallback } from 'react';

import { authKeys } from '@/features/auth/queryKeys';
import { Freshness } from '@/lib/react-query/freshness';
import { OWN_ERROR_UI_META } from '@/lib/react-query/mutationMeta';
import { apiErrorCodeOf } from '@/utils/errorChain';

import { sessionsService } from '../services/sessionsService';

/**
 * The signed-in devices. Keyed under 'auth', which persister.ts never writes
 * to disk (the list carries IP addresses), and sign-out clears it.
 */
const sessionsQuery = queryOptions({
  queryKey: authKeys.sessions(),
  queryFn: () => sessionsService.list(),
  staleTime: Freshness.SHORT,
});

export function useSignedInDevices() {
  return useQuery(sessionsQuery);
}

/** Read ahead from Profile, so Security opens with the list (a no-op while fresh). */
export function usePrefetchSignedInDevices() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.prefetchQuery(sessionsQuery);
  }, [queryClient]);
}

/**
 * The refusal's code when it is one a sign-out answers with
 * (`SESSION_SIGN_OUT_ERROR_CODES` in `@foodwaste/shared`), else undefined.
 */
export function sessionSignOutErrorCode(error: unknown): SessionSignOutErrorCode | undefined {
  const code = apiErrorCodeOf(error);
  return SESSION_SIGN_OUT_ERROR_CODES.find(known => known === code);
}

/** The device had already been signed out (elsewhere, or by a second tap). */
export const isSessionAlreadyGone = (error: unknown): boolean =>
  sessionSignOutErrorCode(error) === SESSION_GONE_ERROR_CODE;

/**
 * The sign-outs carry the password in their variables, so they keep nothing:
 * - `gcTime: 0`: the cache drops the mutation and its variables as soon as
 *   the section lets go of it (`reset()` or unmount);
 * - `networkMode: 'always'`: offline, the request fails at once and says so,
 *   instead of pausing (only a paused mutation is ever written to disk);
 * - `OWN_ERROR_UI_META`: the section says why it failed, so the global
 *   handler does not toast a second message.
 * Not answered at once: each ends sessions, so its button spins until the
 * server says it is done.
 */
const SIGN_OUT_MUTATION = {
  gcTime: 0,
  networkMode: 'always',
  meta: OWN_ERROR_UI_META,
} as const;

export interface SignOutDeviceInput {
  sessionId: string;
  /** Undefined for an account the client believes has no password. */
  currentPassword: string | undefined;
}

function useRefreshSignedInDevices() {
  const queryClient = useQueryClient();
  return useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: authKeys.sessions() });
  }, [queryClient]);
}

/**
 * Signs another device out. The list is read again after a sign-out, and
 * after SESSION_NOT_FOUND (the device was already gone: the list was out of
 * date). A refused re-authentication ended nothing: the list stands.
 */
export function useSignOutDevice() {
  const refresh = useRefreshSignedInDevices();
  return useMutation({
    ...SIGN_OUT_MUTATION,
    mutationFn: ({ sessionId, currentPassword }: SignOutDeviceInput) =>
      sessionsService.signOut(sessionId, currentPassword),
    onSuccess: refresh,
    onError: error => {
      if (isSessionAlreadyGone(error)) refresh();
    },
  });
}

/** Signs every other device out (this one stays); resolves to how many ended. */
export function useSignOutOtherDevices() {
  const refresh = useRefreshSignedInDevices();
  return useMutation({
    ...SIGN_OUT_MUTATION,
    mutationFn: (currentPassword: string | undefined) =>
      sessionsService.signOutOthers(currentPassword),
    onSuccess: refresh,
  });
}
