/**
 * Two-step verification settings: the `/auth/mfa/*` routes the Security
 * screen's two-step section calls.
 *
 * What setup and the code routes return (the secret, its QR and URL, the
 * backup codes) is a credential. It is returned to the caller and nothing
 * else: no log line, no cache write, no storage.
 */

import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

export type MfaStatus = ApiSchemas['MfaStatusResponseDto'];
export type MfaSetup = ApiSchemas['MfaSetupResponseDto'];
export type MfaBackupCodes = ApiSchemas['MfaBackupCodesResponseDto'];
/** Turning it on: the backup codes, and what happened to the other sessions. */
export type MfaEnabled = ApiSchemas['MfaEnabledResponseDto'];
/** Turning it off: the new status, and what happened to the other sessions. */
export type MfaDisabled = ApiSchemas['MfaDisabledResponseDto'];
/** Other sessions ended, every session ended (this one too), or none. */
export type OtherSessionsOutcome = MfaEnabled['otherSessions'];

export const mfaSettingsService = {
  async getStatus(): Promise<MfaStatus> {
    const response = await apiClient.get<BackendApiResponse<MfaStatus>>('/auth/mfa/status');
    return unwrapBackendResponse(response, 'mfaStatus');
  },

  /** No password is sent for an account the client believes has none. */
  async startSetup(currentPassword: string | undefined): Promise<MfaSetup> {
    const body: ApiSchemas['MfaSetupDto'] =
      currentPassword !== undefined ? { currentPassword } : {};
    const response = await apiClient.post<BackendApiResponse<MfaSetup>>('/auth/mfa/setup', body);
    return unwrapBackendResponse(response, 'mfaSetup');
  },

  async confirmSetup(code: string): Promise<MfaEnabled> {
    const body: ApiSchemas['MfaConfirmSetupDto'] = { code };
    const response = await apiClient.post<BackendApiResponse<MfaEnabled>>(
      '/auth/mfa/verify-setup',
      body,
    );
    return unwrapBackendResponse(response, 'mfaConfirmSetup');
  },

  async disable(code: string): Promise<MfaDisabled> {
    const body: ApiSchemas['MfaCodeDto'] = { code };
    const response = await apiClient.post<BackendApiResponse<MfaDisabled>>(
      '/auth/mfa/disable',
      body,
    );
    return unwrapBackendResponse(response, 'mfaDisable');
  },

  async regenerateBackupCodes(code: string): Promise<MfaBackupCodes> {
    const body: ApiSchemas['MfaCodeDto'] = { code };
    const response = await apiClient.post<BackendApiResponse<MfaBackupCodes>>(
      '/auth/mfa/backup-codes/regenerate',
      body,
    );
    return unwrapBackendResponse(response, 'mfaRegenerateBackupCodes');
  },
};
