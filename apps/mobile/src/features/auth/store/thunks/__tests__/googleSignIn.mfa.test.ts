/**
 * Google sign-in on an account with a two-step code (owner decision
 * 2026-11-09): Google must not bypass an enabled TOTP.
 *
 * POST /auth/google answers such an account the way password login does:
 * `requiresMFA: true` and an opaque single-use `mfaToken`, with no `tokens`.
 * The thunk used to read `response.tokens.accessToken` unconditionally, so the
 * answer threw and the user saw a generic failure instead of the code screen.
 *
 * Driven through a real store, so "not authenticated" is the state RootNavigator
 * actually switches on, not a reducer called by hand.
 */

import { configureStore } from '@reduxjs/toolkit';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { SecureStorage } from '@/services/SecureStorage';

import authReducer, { googleSignInAsync } from '../../authSlice';
import { AuthFlowState } from '../../../types';
import { resolveAuthError } from '../../../utils/resolveAuthError';

const mockGoogleSignIn = jest.fn();
jest.mock('../../../services/authService', () => ({
  authService: { googleSignIn: (...args: unknown[]) => mockGoogleSignIn(...args) },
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

const makeStore = () => configureStore({ reducer: { auth: authReducer } });

async function signIn(answer: unknown) {
  mockGoogleSignIn.mockResolvedValueOnce(answer);
  const store = makeStore();
  const action = await store.dispatch(googleSignInAsync({ idToken: 'id-token' }));
  return { store, action };
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('googleSignInAsync on an account with a two-step code', () => {
  it('stores nothing, stays unauthenticated and hands back the challenge', async () => {
    const answer = { success: true, requiresMFA: true, mfaToken: 'opaque-mfa', user };
    const { store, action } = await signIn(answer);

    expect(action.type).toBe(googleSignInAsync.fulfilled.type);
    expect(action.payload).toEqual(answer);
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(SecureStorage.setUserData).not.toHaveBeenCalled();
    expect(SecureStorage.setSessionMetadata).not.toHaveBeenCalled();

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.user).toBeNull();
    expect(auth.sessionExpiresAt).toBeNull();
    expect(auth.flowState).toBe(AuthFlowState.MFA_REQUIRED);
    // The challenge travels in the route params only; auth state is persisted.
    expect(auth).not.toHaveProperty('mfaToken');
    expect(auth.error).toBeUndefined();
  });

  it.each([
    ['missing', undefined],
    ['empty', ''],
    ['blank', '   '],
    ['not a string', 42],
  ])('fails closed when the mfaToken is %s', async (_label, mfaToken) => {
    const { store, action } = await signIn({ success: true, requiresMFA: true, mfaToken, user });

    expect(action.type).toBe(googleSignInAsync.rejected.type);
    expect((action.payload as { message?: string }).message).toBe('auth.googleSignInFailed');
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(SecureStorage.setUserData).not.toHaveBeenCalled();

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(false);
    expect(auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(auth.error).toBe('auth.googleSignInFailed');
  });

  it('signs in as before when the account has no two-step code', async () => {
    const tokens = { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 };
    const { store, action } = await signIn({ success: true, tokens, user });

    expect(action.type).toBe(googleSignInAsync.fulfilled.type);
    expect(SecureStorage.setTokens).toHaveBeenCalledWith('at', 'rt');
    expect(SecureStorage.setUserData).toHaveBeenCalledWith(JSON.stringify(user));

    const auth = store.getState().auth;
    expect(auth.isAuthenticated).toBe(true);
    expect(auth.user).toEqual(user);
    expect(auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });

  it('treats requiresMFA other than true as a normal sign-in', async () => {
    const tokens = { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 };
    const { store } = await signIn({ success: true, requiresMFA: false, tokens, user });

    expect(SecureStorage.setTokens).toHaveBeenCalledWith('at', 'rt');
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });

  it('still refuses a role the app does not serve before reading the challenge', async () => {
    const { action } = await signIn({
      success: true,
      requiresMFA: true,
      mfaToken: 'opaque-mfa',
      user: { ...user, role: 'merchant' },
    });

    expect(action.type).toBe(googleSignInAsync.rejected.type);
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
  });
});

describe('googleSignInAsync refused for a staff account', () => {
  it('maps GOOGLE_SIGN_IN_STAFF to its own message, in en and ar', async () => {
    mockGoogleSignIn.mockRejectedValueOnce({
      errorCode: 'GOOGLE_SIGN_IN_STAFF',
      // A backend sentence with words the old text matches look for: the code
      // must win.
      message: 'Staff accounts are not active for Google; invalid token flow.',
    });
    const store = makeStore();
    const action = await store.dispatch(googleSignInAsync({ idToken: 'id-token' }));

    expect((action.payload as { message?: string }).message).toBe('auth.errorGoogleStaff');
    const error = store.getState().auth.error;
    expect(error).toBe('auth.errorGoogleStaff');

    // What LoginScreen and RegisterScreen render for `auth.error`.
    const shownIn = (lng: string): string | null =>
      resolveAuthError((key, options) => i18n.t(key, { ...options, lng }), error);
    expect(shownIn('en')).toBe('Staff accounts sign in with their email and password.');
    expect(shownIn('ar')).toBe(ar.auth.errorGoogleStaff);
    expect(shownIn('ar')).not.toBe(en.auth.errorGoogleStaff);
    expect(shownIn('ar')).toMatch(/[؀-ۿ]/);
  });
});
