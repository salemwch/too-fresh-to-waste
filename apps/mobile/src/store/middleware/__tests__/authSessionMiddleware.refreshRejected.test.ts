/**
 * authSessionMiddleware - a refresh the server refused ends the session on
 * this device, whoever asked for the refresh.
 *
 * ProtectedRoute used to sign out on the server when the access token
 * expired, ending sessions the 401 interceptor had just refreshed
 * (production, 2026-10-28). It now only refreshes; when that refresh is
 * refused, this reaction clears the Keychain so a dead refresh token does
 * not outlive the session. Everything else that can fail a refresh leaves
 * the token untested, and an untested token is not a dead one.
 */
import { configureStore } from '@reduxjs/toolkit';

import authReducer, { refreshTokenAsync, setFlowState } from '@/features/auth/store/authSlice';
import { AuthFlowState } from '@/features/auth/types';
import { SecureStorage } from '@/services/SecureStorage';
import {
  capturedAccessTokens,
  finishHungUnlink,
  givenUnlink,
  signOutSteps,
} from '@/test-utils/signOutOrder';

import { authSessionMiddleware } from '../authSessionMiddleware';

import type { RefreshFailure } from '@/features/auth/store/thunks/refreshFailure';
import type { Middleware } from '@reduxjs/toolkit';

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock(
  '@/services/NotificationService',
  () => jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule,
);
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    // A Keychain write takes a few turns: the unlink must wait for it to land.
    clearAll: jest.fn(async () => {
      for (let i = 0; i < 3; i += 1) await Promise.resolve();
      jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('clear');
    }),
  },
  KeychainLockedError: class extends Error {},
}));
jest.mock('@/lib/react-query/queryClient', () => ({ queryClient: { clear: jest.fn() } }));
jest.mock('@/utils/offlineManager', () => ({ offlineManager: { isOnline: () => true } }));
jest.mock('@/utils/safeAnalytics', () => ({ SafeAnalytics: { track: jest.fn() } }));
jest.mock('@/services/authRefresh', () => ({ refreshTokenSafe: jest.fn() }));
jest.mock('@/utils/backgroundStorage', () => ({ backgroundStorage: {} }));
jest.mock('@/utils/errorHandler', () => ({ ErrorHandler: { handle: jest.fn() } }));
jest.mock('@/features/auth/services/authService', () => ({ authService: {} }));

const store = () =>
  configureStore({
    reducer: { auth: authReducer },
    // Typed for the app's RootState; it reads only state.auth, which this
    // store has, so the narrower store is safe.
    middleware: getDefault =>
      getDefault({ serializableCheck: false }).concat(
        authSessionMiddleware as unknown as Middleware,
      ),
  });

const refused = (failure: Partial<RefreshFailure>) =>
  refreshTokenAsync.rejected(null, 'req', undefined, {
    message: 'refresh failed',
    isNetworkError: false,
    isAccountSuspended: false,
    isTokenRejected: false,
    ...failure,
  });

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

const clearAll = SecureStorage.clearAll as jest.Mock;

describe('authSessionMiddleware when a refresh fails', () => {
  beforeEach(() => clearAll.mockClear());

  it('ends the session on this device when the server refused the refresh', async () => {
    const s = store();
    s.dispatch(refused({ isTokenRejected: true }));
    await flush();

    expect(clearAll).toHaveBeenCalledTimes(1);
    expect(s.getState().auth.flowState).toBe(AuthFlowState.SESSION_EXPIRED);
    expect(s.getState().auth.isAuthenticated).toBe(false);
  });

  describe('the session ends first; the phone is unlinked after, in the background', () => {
    it.each(['ok', 'fail'] as const)(
      'unlink answers %s: clear, then unlink, with no token (the server refused it)',
      async behaviour => {
        givenUnlink(behaviour);
        const s = store();
        s.dispatch(refused({ isTokenRejected: true }));
        await flush();
        await flush();
        expect(signOutSteps).toEqual(['clear', 'device-unlink']);
        expect(capturedAccessTokens).toEqual([null]);
        expect(s.getState().auth.flowState).toBe(AuthFlowState.SESSION_EXPIRED);
      },
    );

    it('never waits for a hung unlink, and a sign-in while it runs keeps its session', async () => {
      givenUnlink('hang');
      const s = store();
      s.dispatch(refused({ isTokenRejected: true }));
      await flush();
      await flush();
      expect(signOutSteps).toEqual(['clear', 'device-unlink']);

      // Login shows at once (SESSION_EXPIRED); the user signs in again.
      s.dispatch(setFlowState(AuthFlowState.AUTHENTICATED));
      finishHungUnlink();
      await flush();
      await flush();

      expect(clearAll).toHaveBeenCalledTimes(1);
      expect(s.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    });
  });

  it.each([
    ['the device is offline', { isNetworkError: true }],
    // e.g. the cold-start Keychain race ("No refresh token available").
    ['the refresh could not be tried', {}],
    // The suspended screen stays; a local logout would replace it.
    ['the account is suspended', { isTokenRejected: true, isAccountSuspended: true }],
  ])('keeps the stored tokens and the device link when %s', async (_case, failure) => {
    givenUnlink('ok');
    const s = store();
    s.dispatch(refused(failure));
    await flush();

    expect(clearAll).not.toHaveBeenCalled();
    expect(signOutSteps).toEqual([]);
    expect(capturedAccessTokens).toEqual([]);
  });
});
