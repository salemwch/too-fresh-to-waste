import type { ApiSchemas } from '@foodwaste/shared';

export interface UserProfile {
  _id: string;
  firstName: string;
  lastName: string;
  email: string;
  phoneNumber?: string;
  avatar?: string;
  profileImage?: string;
  role: string;
  authProvider: 'local' | 'google' | 'facebook' | 'apple';
  isEmailVerified: boolean;
  isPhoneVerified?: boolean;
  isActive: boolean;
  address?: {
    street?: string;
    city?: string;
    postalCode?: string;
    country?: string;
  };
  createdAt: string;
  updatedAt: string;
}

export interface UpdateProfilePayload {
  firstName?: string;
  lastName?: string;
  phoneNumber?: string;
  address?: {
    street?: string;
    city?: string;
    postalCode?: string;
    country?: string;
  };
}

export interface ChangePasswordPayload {
  currentPassword: string;
  newPassword: string;
}

/**
 * A session as `GET /auth/sessions` actually returns it.
 *
 * This used to declare `lastActive`, `isCurrent` and a string `deviceInfo` —
 * none of which the endpoint sends. `new Date(undefined).toLocaleDateString()`
 * threw `RangeError: Invalid time value` and took the whole settings page down
 * the moment a merchant opened the Sessions tab.
 *
 * Every field here is optional except the id: this is a hand-written mirror of a
 * response shape, and the last version of it was wrong in four places at once.
 * Optional costs a guard at the call site; wrong costs the page.
 */
export interface SessionDeviceInfo {
  deviceName?: string;
  platform?: string;
  browser?: string;
  ipAddress?: string;
}

export interface ActiveSession {
  sessionId: string;
  deviceInfo?: SessionDeviceInfo;
  createdAt?: string;
  lastActivityAt?: string;
  expiresAt?: string;
  isCurrentSession?: boolean;
}

/**
 * The endpoint returns `{ success, sessions }` with no `data` key, so the
 * response interceptor treats that whole object as the payload — the array is at
 * `response.data.data.sessions`, not `response.data.data`.
 */
export interface ActiveSessionsResponse {
  success?: boolean;
  sessions?: ActiveSession[];
}

/**
 * Signing a device out (`POST /auth/terminate-session/:id`, `POST
 * /auth/sessions/end-others`): the current password when the account has one,
 * nothing for an account without (it needs a sign-in under 10 minutes old).
 */
export type ReauthenticationPayload = ApiSchemas['ReauthenticationDto'];
/** `POST /auth/sessions/end-others`: how many other devices were signed out. */
export type OtherSessionsEnded = ApiSchemas['OtherSessionsEndedResponseDto'];

/** `GET /auth/mfa/status` (and `POST /auth/mfa/disable`): `{ isEnabled, backupCodesRemaining }`. */
export type MfaStatus = ApiSchemas['MfaStatusResponseDto'];
/** `POST /auth/mfa/setup`: the current password when the account has one. */
export type MfaSetupPayload = ApiSchemas['MfaSetupDto'];
/** The pending secret: a QR (PNG data URL), the otpauth URL and the key to type by hand. Never stored. */
export type MfaSetup = ApiSchemas['MfaSetupResponseDto'];
/** `POST /auth/mfa/verify-setup`: six digits from the app. */
export type MfaConfirmSetupPayload = ApiSchemas['MfaConfirmSetupDto'];
/** `POST /auth/mfa/disable` and `backup-codes/regenerate`: an app code or a backup code. */
export type MfaCodePayload = ApiSchemas['MfaCodeDto'];
/** Ten single-use backup codes, shown once. Never stored. */
export type MfaBackupCodes = ApiSchemas['MfaBackupCodesResponseDto'];
/** `POST /auth/mfa/verify-setup`: the backup codes, and what happened to the other sessions. */
export type MfaEnabled = ApiSchemas['MfaEnabledResponseDto'];
/** `POST /auth/mfa/disable`: the new status, and what happened to the other sessions. */
export type MfaDisabled = ApiSchemas['MfaDisabledResponseDto'];
/** Turning two-step on or off: other sessions ended, every session ended (this one too), or none. */
export type OtherSessionsOutcome = MfaEnabled['otherSessions'];
