/**
 * The user's own sign-outs never wait for the phone. Each takes what the
 * unlink needs when it starts (the access token it already read), then runs
 * exactly as it did before the unlink existed: requests cancelled, the server
 * told, the Keychain cleared. Only then does the unlink's work start, in the
 * background, with what it took. A hung or failed unlink never keeps the user
 * signed in, and a sign-in that completes while it runs is never touched.
 */

import { configureStore } from '@reduxjs/toolkit';

import { SecureStorage } from '@/services/SecureStorage';
import {
  capturedAccessTokens,
  finishHungUnlink,
  givenUnlink,
  signOutSteps,
} from '@/test-utils/signOutOrder';

import authReducer, { deleteAccountAsync, logoutAsync, setFlowState } from '../../authSlice';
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
    // A Keychain write takes a few turns: the unlink must wait for it to land.
    clearAll: jest.fn(async () => {
      for (let i = 0; i < 3; i += 1) await Promise.resolve();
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
jest.mock('@/services/requestCancellation', () => ({
  cancelInflightRequests: jest.fn(() => {
    jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('cancel');
  }),
}));
jest.mock('@/lib/react-query/queryClient', () => ({
  queryClient: {
    clear: jest.fn(() => {
      jest.requireActual('@/test-utils/signOutOrder').signOutSteps.push('query-clear');
    }),
  },
}));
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

const clearAll = SecureStorage.clearAll as jest.Mock;

const flush = async () => {
  for (let i = 0; i < 10; i += 1) await Promise.resolve();
};

beforeEach(() => clearAll.mockClear());

describe('logoutAsync (the user signs out)', () => {
  it('cancels requests, signs out on the server and clears the Keychain before any unlink work, which gets the access token', async () => {
    givenUnlink('ok');
    await signedIn().dispatch(logoutAsync({ reason: 'user_action' }));
    await flush();
    expect(signOutSteps).toEqual(['cancel', 'query-clear', 'logout-api', 'clear', 'device-unlink']);
    expect(capturedAccessTokens).toEqual(['jwt']);
  });

  it.each(['session_expired', 'token_missing'] as const)(
    'a %s sign-out clears first too, and hands no token (it is already dead)',
    async reason => {
      givenUnlink('ok');
      await signedIn().dispatch(logoutAsync({ reason }));
      await flush();
      expect(signOutSteps).toEqual(['cancel', 'query-clear', 'clear', 'device-unlink']);
      expect(capturedAccessTokens).toEqual([null]);
    },
  );

  it('completes the sign-out when the unlink fails', async () => {
    givenUnlink('fail');
    const store = signedIn();
    await store.dispatch(logoutAsync({ reason: 'user_action' }));
    await flush();
    expect(signOutSteps).toEqual(['cancel', 'query-clear', 'logout-api', 'clear', 'device-unlink']);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  it('never waits for a hung unlink, and a sign-in while it runs keeps its session', async () => {
    givenUnlink('hang');
    const store = signedIn();
    await store.dispatch(logoutAsync({ reason: 'user_action' }));
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(clearAll).toHaveBeenCalledTimes(1);

    // The user signs in again while the unlink is still running.
    store.dispatch(setFlowState(AuthFlowState.AUTHENTICATED));
    finishHungUnlink();
    await flush();

    expect(signOutSteps.at(-1)).toBe('device-unlink-done');
    expect(clearAll).toHaveBeenCalledTimes(1);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });
});

describe('deleteAccountAsync (the user deletes the account)', () => {
  beforeEach(() => {
    mockDeleteAccount.mockReset().mockImplementation(async () => {
      signOutSteps.push('delete-account');
    });
  });

  it('after the deletion, clears the Keychain before any unlink work, and hands no token (the deletion revoked it)', async () => {
    givenUnlink('ok');
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    await flush();
    expect(signOutSteps).toEqual([
      'delete-account',
      'cancel',
      'query-clear',
      'clear',
      'device-unlink',
    ]);
    expect(capturedAccessTokens).toEqual([null]);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  /*
   * A refused deletion (a wrong password, a sign-in too old, no connection)
   * tears nothing down: the user stays signed in, with the requests in flight
   * and the cached data they had, so the screen they are on still works.
   */
  it('keeps everything when the deletion fails: no request cancelled, no cache cleared, the phone still linked, still signed in', async () => {
    givenUnlink('ok');
    mockDeleteAccount.mockRejectedValueOnce(new Error('offline'));
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    await flush();
    expect(signOutSteps).toEqual([]);
    expect(clearAll).not.toHaveBeenCalled();
    expect(capturedAccessTokens).toEqual([]);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    expect(store.getState().auth.isAuthenticated).toBe(true);
  });

  it('sends the password typed, and a refusal carries the code and status, never the password', async () => {
    givenUnlink('ok');
    mockDeleteAccount.mockRejectedValueOnce(
      Object.assign(new Error('That password is not correct.'), {
        code: 400,
        errorCode: 'CURRENT_PASSWORD_INCORRECT',
      }),
    );
    const store = signedIn();
    const action = await store.dispatch(deleteAccountAsync({ currentPassword: 'Typed#Pass1' }));

    expect(mockDeleteAccount).toHaveBeenCalledWith('jwt', 'Typed#Pass1');
    expect(action.payload).toEqual({
      message: 'That password is not correct.',
      errorCode: 'CURRENT_PASSWORD_INCORRECT',
      status: 400,
    });
    // RTK keeps the argument on the action's meta (as loginAsync's): the
    // action is never persisted. What is kept, the rejection and the state, never holds it.
    expect(JSON.stringify(action.payload)).not.toContain('Typed#Pass1');
    expect(JSON.stringify(store.getState())).not.toContain('Typed#Pass1');
    expect(signOutSteps).toEqual([]);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });

  it('with no input, sends no password', async () => {
    givenUnlink('ok');
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    expect(mockDeleteAccount).toHaveBeenCalledWith('jwt', undefined);
  });

  it('never waits for a hung unlink', async () => {
    givenUnlink('hang');
    const store = signedIn();
    await store.dispatch(deleteAccountAsync());
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(signOutSteps).toEqual([
      'delete-account',
      'cancel',
      'query-clear',
      'clear',
      'device-unlink',
    ]);
  });
});
