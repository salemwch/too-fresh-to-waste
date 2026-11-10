/**
 * Registration and verification thunks: sign-up, email verification, MFA.
 *
 * Extracted verbatim from authSlice.ts — no logic changes. The slice imports
 * these for its extraReducers; nothing here imports the slice, so there is no
 * cycle.
 */

import { createAsyncThunk } from '@reduxjs/toolkit';

import { SecureStorage } from '@/services/SecureStorage';
import { backgroundStorage } from '@/utils/backgroundStorage';
import { Logger } from '@/utils/logger';

import { authService } from '../../services/authService';
import { assertMobileRole } from '../authState';

import type { RegisterRequest, MFAVerificationRequest } from '../../types';
import type { RegisterFailure } from '../../utils/registerErrors';

export const registerAsync = createAsyncThunk(
  'auth/register',
  async (request: RegisterRequest, { rejectWithValue }) => {
    try {
      Logger.info('Registration attempt started', { email: request.email });
      const response = await authService.register(request);
      Logger.info('Registration successful', { userId: response.user.userId });
      return response;
    } catch (error) {
      Logger.error('Registration failed', { email: request.email }, error as Error);
      // DO NOT call ErrorHandler.handle() - it shows red box
      // Registration errors should be handled gracefully in UI with inline messages

      // The backend's message is already translated; the code says which
      // field it belongs to (see registerErrors.ts).
      const errObj =
        error !== null && typeof error === 'object' ? (error as Record<string, unknown>) : {};
      const failure: RegisterFailure = {
        ...(typeof errObj['message'] === 'string' && errObj['message'] !== ''
          ? { message: errObj['message'] }
          : {}),
        ...(typeof errObj['errorCode'] === 'string' ? { code: errObj['errorCode'] } : {}),
        ...(errObj['validationErrors'] !== null && typeof errObj['validationErrors'] === 'object'
          ? { validationErrors: errObj['validationErrors'] as Record<string, string> }
          : {}),
      };
      return rejectWithValue(failure);
    }
  },
);

export const verifyEmailAsync = createAsyncThunk(
  'auth/verifyEmail',
  async (request: { email?: string; token: string }, { rejectWithValue }) => {
    try {
      Logger.info('Email verification attempt started', { email: request.email });
      const response = await authService.verifyEmail(request);

      // CRITICAL: Await token storage directly
      await SecureStorage.setTokens(response.tokens.accessToken, response.tokens.refreshToken);

      // Non-critical: Fire-and-forget
      backgroundStorage.execute('verify-email-user-data', async () => {
        await SecureStorage.setUserData(JSON.stringify(response.user));
        const expiresAt = new Date(Date.now() + (response.tokens.expiresIn || 3600) * 1000);
        await SecureStorage.setSessionMetadata(expiresAt.toISOString(), new Date().toISOString());
      });

      Logger.info('Email verified with auto-login', { userId: response.user.userId });
      return response;
    } catch (error) {
      Logger.error('Email verification failed', { email: request.email }, error as Error);

      // Extract message from AppError or Error
      // A key until a message is found: resolveAuthError translates it.
      let errorMessage = 'errors.generic';
      if (error !== null && error !== undefined && typeof error === 'object') {
        const errObj = error as Record<string, unknown>;
        if (typeof errObj['message'] === 'string') {
          errorMessage = errObj['message'];
        }
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      return rejectWithValue({
        message: errorMessage,
      });
    }
  },
);

/**
 * Backend code -> i18n key for a failed two-step code. The screen branches on
 * the code (an expired challenge offers a new sign-in), so it travels with the
 * key as `type`, as loginAsync's does.
 *
 * VERIFICATION_SESSION_EXPIRED covers an expired, used or locked challenge:
 * no code can fix it, the user must sign in again.
 */
const MFA_VERIFY_ERROR_KEYS: Readonly<Record<string, string>> = {
  VERIFICATION_SESSION_EXPIRED: 'mfa.errorSessionExpired',
  MFA_NOT_ENABLED: 'mfa.errorNoLongerOn',
  VERIFICATION_CODE_INVALID: 'mfa.invalidVerification',
  SERVICE_UNAVAILABLE: 'auth.errorServerUnavailable',
  TOO_MANY_REQUESTS: 'auth.errorTooManyAttempts',
  TIMEOUT: 'auth.errorServerSlow',
  OFFLINE: 'auth.errorNoConnection',
};

export const verifyMFAAsync = createAsyncThunk(
  'auth/verifyMFA',
  async (request: MFAVerificationRequest, { rejectWithValue }) => {
    try {
      Logger.info('MFA verification attempt started');
      const response = await authService.verifyMFA(request);

      assertMobileRole(response.user?.role);

      // CRITICAL: Await token storage directly
      await SecureStorage.setTokens(response.tokens.accessToken, response.tokens.refreshToken);

      // Non-critical: Fire-and-forget
      backgroundStorage.execute('mfa-user-data', async () => {
        await SecureStorage.setUserData(JSON.stringify(response.user));
        const expiresAt = new Date(Date.now() + response.tokens.expiresIn * 1000);
        await SecureStorage.setSessionMetadata(expiresAt.toISOString(), new Date().toISOString());
      });

      Logger.info('MFA verified', { userId: response.user.userId });
      return response;
    } catch (error) {
      // No ErrorHandler.handle here: it toasted a generic copy on top of the
      // screen's own alert, which says what to do.
      Logger.error('MFA verification failed', {}, error as Error);

      let rawMessage = '';
      let errorCode = '';
      if (error !== null && error !== undefined && typeof error === 'object') {
        const errObj = error as Record<string, unknown>;
        if (typeof errObj['message'] === 'string') rawMessage = errObj['message'];
        if (typeof errObj['errorCode'] === 'string') errorCode = errObj['errorCode'];
      }

      // A key, or the backend's own sentence (already in the app's language)
      // for a code with no key here; resolveAuthError renders either.
      const byCode = errorCode !== '' ? MFA_VERIFY_ERROR_KEYS[errorCode] : undefined;
      const message = byCode ?? (rawMessage !== '' ? rawMessage : 'mfa.invalidVerification');

      return rejectWithValue({
        message,
        ...(errorCode !== '' ? { type: errorCode } : {}),
      });
    }
  },
);
