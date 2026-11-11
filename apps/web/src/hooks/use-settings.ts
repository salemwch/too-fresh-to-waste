'use client';

import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import { SESSION_GONE_ERROR_CODE, apiErrorCode } from '@foodwaste/shared';
import { settingsService } from '@/services/settings.service';
import type {
  UserProfile,
  UpdateProfilePayload,
  ChangePasswordPayload,
  ActiveSession,
  MfaStatus,
  MfaSetupPayload,
  MfaConfirmSetupPayload,
  MfaCodePayload,
  OtherSessionsOutcome,
  ReauthenticationPayload,
} from '@/types/settings';

const settingsKeys = {
  all: ['settings'] as const,
  profile: () => [...settingsKeys.all, 'profile'] as const,
  sessions: () => [...settingsKeys.all, 'sessions'] as const,
  mfaStatus: () => [...settingsKeys.all, 'mfa-status'] as const,
  /** Every sign-out of devices (one, the others, all): one at a time across the page. */
  signOut: () => [...settingsKeys.all, 'sign-out'] as const,
};

export function useProfile() {
  return useQuery({
    queryKey: settingsKeys.profile(),
    queryFn: async (): Promise<UserProfile> => {
      const response = await settingsService.getProfile();
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

export function useUpdateProfile() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (payload: UpdateProfilePayload) => settingsService.updateProfile(payload),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.profile() });
    },
  });
}

export function useUploadProfileImage() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => settingsService.uploadProfileImage(file),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.profile() });
    },
  });
}

export function useChangePassword() {
  return useMutation({
    mutationFn: (payload: ChangePasswordPayload) => settingsService.changePassword(payload),
  });
}

export function useSessions() {
  return useQuery({
    queryKey: settingsKeys.sessions(),
    queryFn: async (): Promise<ActiveSession[]> => {
      const response = await settingsService.getSessions();
      // The endpoint answers { success, sessions } with no data key, so the
      // interceptor wraps that object whole — the array is one level deeper.
      return response.data.data?.sessions ?? [];
    },
    staleTime: 60 * 1000,
  });
}

/**
 * Signing devices out. Another device needs the current password (or a recent
 * sign-in), so the variables can hold it: `gcTime: 0` drops each finished
 * mutation, password included, from the mutation cache at once. The list is
 * read again after an answer and after "already gone" (403 SESSION_NOT_FOUND);
 * a refused password changes nothing, so nothing is read.
 */
function refreshSessionsAfter(queryClient: QueryClient, error?: unknown) {
  if (error === undefined || apiErrorCode(error) === SESSION_GONE_ERROR_CODE) {
    void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions() });
  }
}

export function useTerminateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({ sessionId, ...payload }: ReauthenticationPayload & { sessionId: string }) =>
      settingsService.terminateSession(sessionId, payload),
    mutationKey: settingsKeys.signOut(),
    gcTime: 0,
    onSuccess: () => refreshSessionsAfter(queryClient),
    onError: error => refreshSessionsAfter(queryClient, error),
  });
}

export function useEndOtherSessions() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: ReauthenticationPayload) => {
      const response = await settingsService.endOtherSessions(payload);
      return response.data.data;
    },
    mutationKey: settingsKeys.signOut(),
    gcTime: 0,
    onSuccess: () => refreshSessionsAfter(queryClient),
  });
}

/**
 * Signs every device out, this one too: the page then signs out locally, so
 * nothing is read again. Holds the password like the two above (`gcTime: 0`).
 */
export function useLogoutAll() {
  return useMutation({
    mutationFn: (payload: ReauthenticationPayload) => settingsService.logoutAll(payload),
    mutationKey: settingsKeys.signOut(),
    gcTime: 0,
  });
}

/** Whether a sign-out of devices is on its way: the other sign-out buttons wait for it. */
export function useSignOutPending(): boolean {
  return useIsMutating({ mutationKey: settingsKeys.signOut() }) > 0;
}

/** Closes the account after re-authentication; the password is dropped with the mutation. */
export function useDeleteAccount() {
  return useMutation({
    mutationFn: (payload: ReauthenticationPayload) => settingsService.deleteAccount(payload),
    gcTime: 0,
  });
}

export function useMfaStatus() {
  return useQuery({
    queryKey: settingsKeys.mfaStatus(),
    queryFn: async (): Promise<MfaStatus> => {
      const response = await settingsService.getMfaStatus();
      return response.data.data;
    },
    staleTime: 5 * 60 * 1000,
  });
}

/**
 * The two-step changes. Their answers (the pending secret, the backup codes)
 * are read once by the settings section into its own state and are never
 * kept: `gcTime: 0` drops each finished mutation from the mutation cache once
 * the section resets it, and nothing here writes them to a query. Only the
 * status is a query, read again after each change, and after a refusal that
 * says it was stale (already on, not on).
 */
const STALE_STATUS_CODES: ReadonlySet<string> = new Set(['MFA_ALREADY_ENABLED', 'MFA_NOT_ENABLED']);

function refreshMfaStatus(queryClient: QueryClient) {
  void queryClient.invalidateQueries({ queryKey: settingsKeys.mfaStatus() });
}

/**
 * After two-step was turned on or off. The sessions list is read again: the
 * other devices the change signed out leave it. When every session ended,
 * this one too ('all-ended'), nothing is read: the request would only meet a
 * dead session, and its refusal would sign the page out under the backup
 * codes still on screen. The section sends the user to sign in again instead.
 */
function afterSessionsChange(queryClient: QueryClient, otherSessions: OtherSessionsOutcome) {
  if (otherSessions === 'all-ended') return;
  refreshMfaStatus(queryClient);
  void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions() });
}

function refreshIfStale(queryClient: QueryClient, error: unknown) {
  const code = apiErrorCode(error);
  if (code !== undefined && STALE_STATUS_CODES.has(code)) refreshMfaStatus(queryClient);
}

export function useStartMfaSetup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MfaSetupPayload) => {
      const response = await settingsService.startMfaSetup(payload);
      return response.data.data;
    },
    gcTime: 0,
    onError: error => refreshIfStale(queryClient, error),
  });
}

export function useConfirmMfaSetup() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MfaConfirmSetupPayload) => {
      const response = await settingsService.confirmMfaSetup(payload);
      return response.data.data;
    },
    gcTime: 0,
    onSuccess: ({ otherSessions }) => afterSessionsChange(queryClient, otherSessions),
    onError: error => refreshIfStale(queryClient, error),
  });
}

export function useDisableMfa() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MfaCodePayload) => {
      const response = await settingsService.disableMfa(payload);
      return response.data.data;
    },
    gcTime: 0,
    // The answer is the new status: written at once, so the section never
    // shows the old "on" under what turning it off said.
    onSuccess: ({ isEnabled, backupCodesRemaining, otherSessions }) => {
      queryClient.setQueryData<MfaStatus>(settingsKeys.mfaStatus(), {
        isEnabled,
        backupCodesRemaining,
      });
      afterSessionsChange(queryClient, otherSessions);
    },
    onError: error => refreshIfStale(queryClient, error),
  });
}

export function useRegenerateBackupCodes() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (payload: MfaCodePayload) => {
      const response = await settingsService.regenerateBackupCodes(payload);
      return response.data.data;
    },
    gcTime: 0,
    onSuccess: () => refreshMfaStatus(queryClient),
    onError: error => refreshIfStale(queryClient, error),
  });
}
