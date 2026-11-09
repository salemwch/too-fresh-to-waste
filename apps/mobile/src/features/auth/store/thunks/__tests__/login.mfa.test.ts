/**
 * Password login on an account with a two-step code.
 *
 * POST /auth/login answers such an account with `requiresMFA: true` and an
 * opaque single-use `mfaToken`, with no `tokens`. loginAsync read
 * `response.tokens.accessToken` unconditionally, so the answer threw and
 * LoginScreen's hand-off to MFAVerification never ran: the user saw a generic
 * failure. Two-step is enforced the same way for password and Google (owner,
 * 2026-11-09).
 *
 * Driven through a real store; the persisted shape is read through the real
 * persist transform, so a challenge cannot reach MMKV unnoticed.
 */

import { configureStore } from '@reduxjs/toolkit';

import { SecureStorage } from '@/services/SecureStorage';
import { authTransform } from '@/store/persistTransforms';

import authReducer, { loginAsync } from '../../authSlice';
import { AuthFlowState } from '../../../types';

const mockLogin = jest.fn();
jest.mock('../../../services/authService', () => ({
  authService: { login: (...args: unknown[]) => mockLogin(...args) },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    setTokens: jest.fn(() => Promise.resolve()),
    setUserData: jest.fn(() => Promise.resolve()),
    setSessionMetadata: jest.fn(() => Promise.resolve()),
  },
  KeychainLockedError: class extends Error {},
}));
// Runs the "non-critical" writes at once, so a user-data write on the MFA
// path would be seen by the assertions instead of escaping them.
jest.mock('@/utils/backgroundStorage', () => ({
  backgroundStorage: { execute: (_name: string, fn: () => Promise<void>) => fn() },
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/utils/errorHandler', () => ({ ErrorHandler: { handle: jest.fn() } }));

const user = { userId: 'u-42', email: 'a@b.com', role: 'consumer', firstName: 'Amel' };
const credentials = { email: 'a@b.com', password: 'Abcdefghij1!', rememberMe: false };

const makeStore = () => configureStore({ reducer: { auth: authReducer } });

async function logIn(answer: unknown) {
  mockLogin.mockResolvedValueOnce(answer);
  const store = makeStore();
  const action = await store.dispatch(loginAsync(credentials));
  return { store, action };
}

/** What redux-persist would write for the auth slice. */
const persisted = (state: ReturnType<ReturnType<typeof makeStore>['getState']>): string =>
  JSON.stringify(authTransform.in(state.auth, 'auth', {} as never));

beforeEach(() => {
  jest.clearAllMocks();
});

describe('loginAsync on an account with a two-step code', () => {
  it('stores nothing, stays unauthenticated and hands back the challenge', async () => {
    const answer = { success: true, requiresMFA: true, mfaToken: 'opaque-mfa', user };
    const { store, action } = await logIn(answer);

    expect(action.type).toBe(loginAsync.fulfilled.type);
    expect(action.payload).toEqual(answer);
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(SecureStorage.setUserData).not.toHaveBeenCalled();
    expect(SecureStorage.setSessionMetadata).not.toHaveBeenCalled();

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.user).toBeNull();
    expect(auth.sessionExpiresAt).toBeNull();
    expect(auth.flowState).toBe(AuthFlowState.MFA_REQUIRED);
    expect(auth.error).toBeUndefined();
  });

  it('keeps the challenge out of the persisted auth state', async () => {
    const { store } = await logIn({
      success: true,
      requiresMFA: true,
      mfaToken: 'opaque-mfa',
      user,
    });

    expect(store.getState().auth).not.toHaveProperty('mfaToken');
    expect(persisted(store.getState())).not.toContain('opaque-mfa');
    expect(persisted(store.getState())).not.toContain('mfaToken');
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['not a string', 42],
  ])('fails closed with a translated message when the mfaToken is %s', async (_l, mfaToken) => {
    const { store, action } = await logIn({ success: true, requiresMFA: true, mfaToken, user });

    expect(action.type).toBe(loginAsync.rejected.type);
    expect((action.payload as { message?: string }).message).toBe('errors.generic');
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(SecureStorage.setUserData).not.toHaveBeenCalled();

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(auth.error).toBe('errors.generic');
  });

  it('signs in as before when the account has no two-step code', async () => {
    const tokens = { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 };
    const { store, action } = await logIn({ success: true, tokens, user });

    expect(action.type).toBe(loginAsync.fulfilled.type);
    expect(SecureStorage.setTokens).toHaveBeenCalledWith('at', 'rt');
    expect(SecureStorage.setUserData).toHaveBeenCalledWith(JSON.stringify(user));

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.user).toEqual(user);
    expect(auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });

  it('still refuses a role the app does not serve before reading the challenge', async () => {
    const { action } = await logIn({
      success: true,
      requiresMFA: true,
      mfaToken: 'opaque-mfa',
      user: { ...user, role: 'merchant' },
    });

    expect(action.type).toBe(loginAsync.rejected.type);
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
  });
});
