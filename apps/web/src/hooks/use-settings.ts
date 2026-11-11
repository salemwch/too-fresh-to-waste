'use client';

import { useQuery, useMutation, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { apiErrorCode } from '@foodwaste/shared';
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
} from '@/types/settings';

const settingsKeys = {
  all: ['settings'] as const,
  profile: () => [...settingsKeys.all, 'profile'] as const,
  sessions: () => [...settingsKeys.all, 'sessions'] as const,
  mfaStatus: () => [...settingsKeys.all, 'mfa-status'] as const,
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

export function useTerminateSession() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (sessionId: string) => settingsService.terminateSession(sessionId),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions() });
    },
  });
}

export function useLogoutAll() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () => settingsService.logoutAll(),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: settingsKeys.sessions() });
    },
  });
}

export function useDeleteAccount() {
  return useMutation({
    mutationFn: () => settingsService.deleteAccount(),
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
