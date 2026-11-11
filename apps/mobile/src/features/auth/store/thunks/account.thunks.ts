/**
 * Account thunks: deletion, profile sync and profile update.
 *
 * Extracted verbatim from authSlice.ts — no logic changes. The slice imports
 * these for its extraReducers; nothing here imports the slice, so there is no
 * cycle.
 */

import { createAsyncThunk } from '@reduxjs/toolkit';

import { beginDeviceSignOut } from '@/features/notifications/services/deviceSignOut';
import { queryClient } from '@/lib/react-query/queryClient';
// Static, as session.thunks has it: a leaf, and Jest cannot run an `import()`.
import { cancelInflightRequests } from '@/services/requestCancellation';
import { SecureStorage } from '@/services/SecureStorage';
import { backgroundStorage } from '@/utils/backgroundStorage';
import { Logger } from '@/utils/logger';

import { authService } from '../../services/authService';
import { authKeys } from '../../queryKeys';

import type { User } from '../../types';

/**
 * What closing the account sends: the current password for an account that
 * has one (re-authentication, OWASP ASVS 4.0.3 3.3.4), nothing otherwise.
 * Passed through to the request only: never logged, stored or put in the
 * rejection.
 */
export interface DeleteAccountInput {
  currentPassword?: string;
}

/**
 * Why a deletion was refused: the message to show, the backend's code when it
 * sent one, and the HTTP status (a throttled request, 429, is mapped by it).
 */
export interface DeleteAccountRejection {
  message: string;
  errorCode?: string;
  status?: number;
}

export const deleteAccountAsync = createAsyncThunk<
  undefined,
  DeleteAccountInput | undefined,
  { rejectValue: DeleteAccountRejection }
>('auth/deleteAccount', async (input, { rejectWithValue }) => {
  // Read access token from Keychain — never from Redux state
  const accessToken = await SecureStorage.getAccessToken();

  if (accessToken == null || accessToken === '') {
    // A key, not a sentence: the screen shows this message (resolveAuthError).
    return rejectWithValue({ message: 'errors.generic' });
  }

  try {
    Logger.info('[AUTH] Account deletion started');

    // Call backend DELETE /auth/me. Nothing is torn down before it answers:
    // a refused deletion (a wrong password, a sign-in too old) leaves the
    // user signed in, with their requests and cached data intact.
    await authService.deleteAccount(accessToken, input?.currentPassword);

    // Closed: stop what is in flight and drop the cached data, as a logout
    // does. queryClient is imported statically (App.tsx loads it at startup).
    cancelInflightRequests();
    queryClient.clear();

    // Signed out from here on, as a logout is. After the deletion, not
    // before: a deletion that fails leaves the user signed in with pushes.
    // The phone's unlink works in the background once the Keychain is
    // cleared, never waited for. No access token: the deletion made the
    // account inactive, so a DELETE with it would only be refused; the
    // server's `admin.user.deleted` listener turns the account's pushes
    // off, and the FCM token is deleted on the phone.
    const startDeviceUnlink = beginDeviceSignOut(null);
    try {
      // Clear all local storage (same as logout)
      await SecureStorage.clearAll();
    } finally {
      startDeviceUnlink();
    }

    Logger.info('[AUTH] Account deletion completed');
    return undefined;
  } catch (error) {
    Logger.error('[AUTH] Account deletion failed', {}, error as Error);

    // A key until a message is found: resolveAuthError translates it.
    let errorMessage = 'errors.generic';
    let errorCode: string | undefined;
    let status: number | undefined;
    if (error !== null && error !== undefined && typeof error === 'object') {
      const errObj = error as Record<string, unknown>;
      if (typeof errObj['message'] === 'string') {
        errorMessage = errObj['message'];
      }
      // authService's AppError carries the backend's code as `errorCode`.
      if (typeof errObj['errorCode'] === 'string') {
        errorCode = errObj['errorCode'];
      }
      // ...and the HTTP status as `code` (a transport failure's `code` is a string).
      if (typeof errObj['code'] === 'number') {
        status = errObj['code'];
      }
    }

    return rejectWithValue({
      message: errorMessage,
      ...(errorCode !== undefined ? { errorCode } : {}),
      ...(status !== undefined ? { status } : {}),
    });
  }
});

export const syncCurrentUserAsync = createAsyncThunk(
  'auth/syncCurrentUser',
  async (_, { rejectWithValue }) => {
    try {
      const accessToken = await SecureStorage.getAccessToken();

      if (accessToken == null || accessToken === '') {
        throw new Error('No access token available');
      }

      Logger.info('[AUTH] Syncing user data from server');
      const user = await authService.getCurrentUser(accessToken);

      backgroundStorage.execute('sync-user-data', async () => {
        await SecureStorage.setUserData(JSON.stringify(user));
      });

      // Seed the React Query cache from this one fetch. useCurrentUser is gated
      // on isUserSynced, so it stays disabled until the fulfilled reducer below
      // flips it — at which point this data is already present and fresh, and no
      // second /auth/me goes out. Without the seed the two paths each fetch.
      //
      // Statically imported, unlike deleteAccountAsync's lazy one below. That
      // pattern defers module weight, but App.tsx imports QueryProvider — and so
      // queryClient — at startup regardless, so there is nothing to defer. What
      // it does cost is testability: `await import()` is not transformed under
      // this Jest config and throws inside the try, which would turn a broken
      // seed into a silent rejection and quietly restore the duplicate request.
      queryClient.setQueryData(authKeys.me(), user);

      Logger.info('[AUTH] User data synced successfully', { userId: user.userId });
      return user;
    } catch (error) {
      Logger.warn('[AUTH] User sync failed', {
        error: error instanceof Error ? error.message : String(error),
      });

      // i18n-exempt: never shown; syncCurrentUserAsync.rejected reads only the flags.
      let errorMessage = 'User sync failed';
      let statusCode: number | undefined;

      if (error !== null && error !== undefined && typeof error === 'object') {
        const errObj = error as Record<string, unknown>;
        if (typeof errObj['message'] === 'string') {
          errorMessage = errObj['message'];
        }
        if (typeof errObj['statusCode'] === 'number') {
          statusCode = errObj['statusCode'];
        }
      } else if (error instanceof Error) {
        errorMessage = error.message;
      }

      const isNetworkError =
        errorMessage === 'Network request failed' ||
        errorMessage.toLowerCase().includes('network') ||
        errorMessage.toLowerCase().includes('timeout') ||
        errorMessage.toLowerCase().includes('econnrefused') ||
        errorMessage.toLowerCase().includes('econnaborted') ||
        (error !== null &&
          typeof error === 'object' &&
          'type' in error &&
          ((error as { type: string }).type === 'NETWORK' ||
            (error as { type: string }).type === 'SERVER_ERROR'));

      const isServerError = statusCode !== undefined && statusCode >= 500 && statusCode < 600;

      const isAuthError = statusCode === 401 || statusCode === 403;

      return rejectWithValue({
        message: errorMessage,
        isNetworkError,
        isServerError,
        isAuthError,
      });
    }
  },
);

export const updateProfileAsync = createAsyncThunk(
  'auth/updateProfile',
  async (
    updates: Partial<Omit<User, 'userId' | 'email' | 'role' | 'createdAt' | 'updatedAt'>>,
    { rejectWithValue },
  ) => {
    try {
      // Read access token from Keychain — never from Redux state
      const accessToken = await SecureStorage.getAccessToken();

      if (accessToken == null || accessToken === '') {
        throw new Error('No access token available');
      }

      Logger.info('Updating user profile', { fields: Object.keys(updates) });
      const updatedUser = await authService.updateProfile(updates, accessToken);

      // Update stored user data in Keychain
      await SecureStorage.setUserData(JSON.stringify(updatedUser));

      Logger.info('Profile updated successfully', { userId: updatedUser.userId });
      return updatedUser;
    } catch (error) {
      Logger.error('Failed to update profile', {}, error as Error);

      // Extract message from AppError or Error
      // A key until a message is found: resolveAuthError translates it.
      let errorMessage = 'profile.updateFailed';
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

// Slice
