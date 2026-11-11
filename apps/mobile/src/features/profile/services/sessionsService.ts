/**
 * The account's signed-in devices: the `/auth` session routes the Security
 * screen's "Signed-in devices" section calls. The shapes are the generated
 * API types.
 *
 * Signing another device out re-authenticates (OWASP ASVS 4.0.3 3.3.4): the
 * current password is sent in the body, and nowhere else: no log line, no
 * cache write, no storage.
 */

import type { ApiSchemas } from '@foodwaste/shared';

import { apiClient, unwrapBackendResponse, type BackendApiResponse } from '@/services/apiClient';

export type ActiveSession = ApiSchemas['ActiveSessionDto'];
export type SessionDeviceInfo = ApiSchemas['SessionDeviceInfoDto'];
type ActiveSessions = ApiSchemas['ActiveSessionsResponseDto'];
type SessionTerminated = ApiSchemas['SessionTerminatedResponseDto'];
type OtherSessionsEnded = ApiSchemas['OtherSessionsEndedResponseDto'];
type Reauthentication = ApiSchemas['ReauthenticationDto'];

/** No password is sent for an account the client believes has none. */
const reauthentication = (currentPassword: string | undefined): Reauthentication =>
  currentPassword !== undefined ? { currentPassword } : {};

export const sessionsService = {
  async list(): Promise<ActiveSession[]> {
    const response = await apiClient.get<BackendApiResponse<ActiveSessions>>('/auth/sessions');
    const { sessions } = unwrapBackendResponse(response, 'sessions');
    return sessions;
  },

  /**
   * Ends another device's session. 403 SESSION_NOT_FOUND: it had already
   * ended. 400 CURRENT_PASSWORD_INCORRECT / 403 RECENT_SIGN_IN_REQUIRED:
   * re-authentication failed, and nothing was ended.
   */
  async signOut(sessionId: string, currentPassword: string | undefined): Promise<void> {
    const response = await apiClient.post<BackendApiResponse<SessionTerminated>>(
      `/auth/terminate-session/${encodeURIComponent(sessionId)}`,
      reauthentication(currentPassword),
    );
    unwrapBackendResponse(response, 'terminateSession');
  },

  /** Ends every session but this one; how many ended. Refusals as signOut. */
  async signOutOthers(currentPassword: string | undefined): Promise<number> {
    const response = await apiClient.post<BackendApiResponse<OtherSessionsEnded>>(
      '/auth/sessions/end-others',
      reauthentication(currentPassword),
    );
    const { endedCount } = unwrapBackendResponse(response, 'endOtherSessions');
    return endedCount;
  },
};
