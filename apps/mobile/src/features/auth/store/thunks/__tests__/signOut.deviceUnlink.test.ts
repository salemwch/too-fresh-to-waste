/**
 * The user's own sign-outs unlink the phone from the account before the
 * credentials go. A logout unlinks before anything that ends the session on
 * either side: before the logout call (the server may revoke the access token
 * the DELETE needs) and before the Keychain is cleared. A deleted account
 * unlinks after the deletion succeeded (a failed one keeps the user signed in
 * with pushes) and before the clear. The unlink is bounded: a hung or failed
 * unlink never keeps the user signed in.
 */

import { configureStore } from '@reduxjs/toolkit';

import { SIGN_OUT_UNLINK_BUDGET_MS } from '@/features/notifications/services/deviceSignOut';
import { givenUnlink, signOutSteps } from '@/test-utils/signOutOrder';

import authReducer, { deleteAccountAsync, logoutAsync } from '../../authSlice';
import { AuthFlowState } from '../../../types';

import type { AuthState, User } from '../../../types';

const mockDeleteAccount = jest.fn();
jest.mock(
  '@/services/NotificationService',
  () => jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule,
);
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: jest.fn(async () => 'jwt'),
    clearAll: jest.fn(async () => {
      jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('clear');
    }),
  },
  KeychainLockedError: class extends Error {},
}));
jest.mock('../../../services/authService', () => ({
  authService: {
    logout: jest.fn(async () => {
      jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('logout-api');
    }),
    deleteAccount: (...a: unknown[]) => mockDeleteAccount(...a),
  },
}));
jest.mock('@/services/requestCancellation', () => ({ cancelInflightRequests: jest.fn() }));
jest.mock('@/lib/react-query/queryClient', () => ({ queryClient: { clear: jest.fn() } }));
jest.mock('@/utils/backgroundStorage', () => ({ backgroundStorage: {} }));
jest.mock('@/utils/errorHandler', () => ({ ErrorHandler: { handle: jest.fn() } }));

const initial = authReducer(undefined, { type: '@@INIT' }) as AuthState;
const signedIn = () =>
  configureStore({
    reducer: { auth: authReducer },
    preloadedState: {
      auth: {
        ...initial,
        user: { userId: 'u1', email: 'a@b.com', isEmailVerified: true } as User,
        isAuthenticated: true,
        flowState: AuthFlowState.AUTHENTICATED,
      },
    },
    middleware: getDefault => getDefault({ serializableCheck: false }),
  });

afterEach(() => {
  jest.useRealTimers();
});

describe('logoutAsync (the user signs out)', () => {
  it('unlinks the phone before the logout call and before clearing the credentials', async () => {
    givenUnlink('ok');
    await signedIn().dispatch(logoutAsync({ reason: 'user_action' }));
    expect(signOutSteps).toEqual(['device-unlink', 'logout-api', 'clear']);
  });

  it.each(['session_expired', 'token_missing'] as const)(
    'unlinks before clearing on a %s sign-out too',
    async reason => {
      givenUnlink('ok');
      await signedIn().dispatch(logoutAsync({ reason }));
      expect(signOutSteps).toEqual(['device-unlink', 'clear']);
    },
  );

  it('completes the sign-out when the unlink fails', async () => {
    givenUnlink('fail');
    const store = signedIn();
    await store.dispatch(logoutAsync({ reason: 'user_action' }));
    expect(signOutSteps).toEqual(['device-unlink', 'logout-api', 'clear']);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  it('completes the sign-out when the unlink hangs past the budget', async () => {
    jest.useFakeTimers();
    givenUnlink('hang');
    const store = signedIn();
    const signingOut = store.dispatch(logoutAsync({ reason: 'user_action' }));

    await jest.advanceTimersByTimeAsync(SIGN_OUT_UNLINK_BUDGET_MS - 1);
    expect(signOutSteps).toEqual(['device-unlink']);
    await jest.advanceTimersByTimeAsync(1);
    await signingOut;
    expect(signOutSteps).toEqual(['device-unlink', 'logout-api', 'clear']);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });
});

describe('deleteAccountAsync (the user deletes the account)', () => {
  beforeEach(() => {
    mockDeleteAccount.mockReset().mockImplementation(async () => {
      signOutSteps.push('delete-account');
    });
  });

  it('unlinks after the deletion and before clearing the credentials', async () => {
    givenUnlink('ok');
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    expect(signOutSteps).toEqual(['delete-account', 'device-unlink', 'clear']);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  it('keeps the phone linked when the deletion fails: the user is still signed in', async () => {
    givenUnlink('ok');
    mockDeleteAccount.mockRejectedValueOnce(new Error('offline'));
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    expect(signOutSteps).toEqual([]);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });

  it('completes when the unlink hangs past the budget', async () => {
    jest.useFakeTimers();
    givenUnlink('hang');
    const deleting = signedIn().dispatch(deleteAccountAsync());
    await jest.advanceTimersByTimeAsync(SIGN_OUT_UNLINK_BUDGET_MS);
    await deleting;
    expect(signOutSteps).toEqual(['delete-account', 'device-unlink', 'clear']);
  });
});
