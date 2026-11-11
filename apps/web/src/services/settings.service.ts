import { apiClient } from '@/lib/api-client';
import type { BackendEnvelope } from '@/types/dashboard';
import type {
  UserProfile,
  UpdateProfilePayload,
  ChangePasswordPayload,
  ActiveSessionsResponse,
  ReauthenticationPayload,
  OtherSessionsEnded,
  MfaStatus,
  MfaSetupPayload,
  MfaSetup,
  MfaConfirmSetupPayload,
  MfaCodePayload,
  MfaBackupCodes,
  MfaDisabled,
  MfaEnabled,
} from '@/types/settings';

export const settingsService = {
  getProfile() {
    return apiClient.get<BackendEnvelope<UserProfile>>('/users/profile');
  },

  updateProfile(payload: UpdateProfilePayload) {
    return apiClient.patch<BackendEnvelope<UserProfile>>('/users/profile', payload);
  },

  uploadProfileImage(file: File) {
    const formData = new FormData();
    formData.append('file', file);
    return apiClient.patch<BackendEnvelope<UserProfile>>('/users/profile/image', formData, {
      headers: { 'Content-Type': 'multipart/form-data' },
    });
  },

  changePassword(payload: ChangePasswordPayload) {
    return apiClient.patch<BackendEnvelope<{ message: string }>>('/users/me/password', payload);
  },

  getSessions() {
    return apiClient.get<BackendEnvelope<ActiveSessionsResponse>>('/auth/sessions');
  },

  terminateSession(sessionId: string, payload: ReauthenticationPayload) {
    return apiClient.post<BackendEnvelope<{ success: boolean }>>(
      `/auth/terminate-session/${encodeURIComponent(sessionId)}`,
      payload,
    );
  },

  endOtherSessions(payload: ReauthenticationPayload) {
    return apiClient.post<BackendEnvelope<OtherSessionsEnded>>(
      '/auth/sessions/end-others',
      payload,
    );
  },

  /** Signs every device out, this one too: re-authenticated like the two above. */
  logoutAll(payload: ReauthenticationPayload) {
    return apiClient.post<BackendEnvelope<{ message: string }>>('/auth/logout-all', payload);
  },

  /** Closes the account, re-authenticated like signing devices out (the body of a DELETE). */
  deleteAccount(payload: ReauthenticationPayload) {
    return apiClient.delete<BackendEnvelope<{ message: string }>>('/auth/me', { data: payload });
  },

  getMfaStatus() {
    return apiClient.get<BackendEnvelope<MfaStatus>>('/auth/mfa/status');
  },

  /** Starts two-step setup: a pending secret, valid ten minutes until confirmed. */
  startMfaSetup(payload: MfaSetupPayload) {
    return apiClient.post<BackendEnvelope<MfaSetup>>('/auth/mfa/setup', payload);
  },

  /** Confirms the pending secret with a code from the app; returns the backup codes once. */
  confirmMfaSetup(payload: MfaConfirmSetupPayload) {
    return apiClient.post<BackendEnvelope<MfaEnabled>>('/auth/mfa/verify-setup', payload);
  },

  disableMfa(payload: MfaCodePayload) {
    return apiClient.post<BackendEnvelope<MfaDisabled>>('/auth/mfa/disable', payload);
  },

  regenerateBackupCodes(payload: MfaCodePayload) {
    return apiClient.post<BackendEnvelope<MfaBackupCodes>>(
      '/auth/mfa/backup-codes/regenerate',
      payload,
    );
  },
};
