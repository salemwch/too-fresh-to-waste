/**
 * A refused account deletion says so where the user is. The deletion is
 * confirmed, then sent; when the server refuses it (or it never gets there)
 * the user stays signed in on this screen, so the screen must say it failed
 * and why, in the reader's language, the same way a failed export does.
 *
 * Runs the real `deleteAccountAsync` and auth reducer: only the network, the
 * Keychain and the parts of the screen not under test are replaced.
 */

import { configureStore } from '@reduxjs/toolkit';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

const mockDeleteAccount = jest.fn();

/*
 * react-redux ships ESM Jest cannot load here (see LoginScreen.failure.test):
 * its hooks are bound to the real store built per test instead. A selector
 * reads the store at render time; the assertions read the store itself.
 */
let mockStore: { dispatch: unknown; getState: () => unknown } | undefined;
jest.mock('react-redux', () => {
  const useSelector = (selector: (s: unknown) => unknown) => selector(mockStore?.getState());
  const useDispatch = () => mockStore?.dispatch;
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useDispatch, useSelector };
});
const mockGetAccessToken = jest.fn<Promise<string | null>, []>(async () => 'jwt');

jest.mock(
  '@/services/NotificationService',
  () => jest.requireActual('@/test-utils/signOutOrder').notificationServiceModule,
);
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    getAccessToken: () => mockGetAccessToken(),
    clearAll: jest.fn(async () => undefined),
  },
  KeychainLockedError: class extends Error {},
}));
jest.mock('@/features/auth/services/authService', () => ({
  authService: { deleteAccount: (...a: unknown[]) => mockDeleteAccount(...a) },
}));
jest.mock('@/services/requestCancellation', () => ({ cancelInflightRequests: jest.fn() }));
jest.mock('@/lib/react-query/queryClient', () => ({ queryClient: { clear: jest.fn() } }));
jest.mock('@/utils/backgroundStorage', () => ({ backgroundStorage: {} }));
jest.mock('@/utils/errorHandler', () => ({ ErrorHandler: { handle: jest.fn() } }));

// The rest of the screen, not under test here.
jest.mock('@/features/loyalty/hooks/useLoyalty', () => ({ useLoyalty: () => ({ account: null }) }));
jest.mock('@/features/profile/components/HeroWallSettings', () => ({
  HeroWallSettings: () => null,
}));
jest.mock('@/features/leaderboard/components/PrivacyConsentModal', () => ({
  PrivacyConsentModal: () => null,
}));
jest.mock('@/features/profile/services/privacyService', () => ({
  privacyService: { exportMyData: jest.fn() },
}));

import { ThemeProvider } from '@/design-system/providers';
import authReducer from '@/features/auth/store/authSlice';
import { AuthFlowState } from '@/features/auth/types';
import en from '@/i18n/locales/en.json';

import { PrivacyScreen } from '../PrivacyScreen';

import type { AuthState, User } from '@/features/auth/types';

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

type AlertArgs = [string, string | undefined, { text?: string; onPress?: () => void }[]?];
let alert: jest.SpyInstance;

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
};

/** Taps Delete, confirms in the dialog, and lets the deletion settle. */
const deleteAndConfirm = async () => {
  fireEvent.press(screen.getByText(en.profile.deleteAccount));
  const [, , buttons] = alert.mock.calls.at(-1) as AlertArgs;
  const confirm = buttons?.find(b => b.text === en.common.delete);
  act(() => confirm?.onPress?.());
  await flush();
};

const renderPrivacy = () => {
  const store = signedIn();
  mockStore = store;
  render(
    <ThemeProvider defaultTheme='light'>
      <PrivacyScreen navigation={{} as never} />
    </ThemeProvider>,
  );
  return store;
};

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockDeleteAccount.mockReset();
  mockGetAccessToken.mockReset().mockResolvedValue('jwt');
});

describe('a refused account deletion', () => {
  it("shows the server's reason and keeps the user signed in on this screen", async () => {
    mockDeleteAccount.mockRejectedValue(
      Object.assign(new Error('You have an order in progress.'), { code: 409 }),
    );
    const store = renderPrivacy();

    await deleteAndConfirm();

    expect(alert).toHaveBeenLastCalledWith(
      en.profile.deleteFailedTitle,
      'You have an order in progress.',
      expect.anything(),
      expect.anything(),
    );
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(screen.getByText(en.profile.deleteAccount)).toBeTruthy();
  });

  it('says it in words when the failure carries only a key', async () => {
    mockDeleteAccount.mockRejectedValue({});
    renderPrivacy();

    await deleteAndConfirm();

    expect(alert).toHaveBeenLastCalledWith(
      en.profile.deleteFailedTitle,
      en.errors.generic,
      expect.anything(),
      expect.anything(),
    );
  });

  it('never shows a technical line when the Keychain has no token', async () => {
    mockGetAccessToken.mockResolvedValue(null);
    renderPrivacy();

    await deleteAndConfirm();

    expect(mockDeleteAccount).not.toHaveBeenCalled();
    expect(alert).toHaveBeenLastCalledWith(
      en.profile.deleteFailedTitle,
      en.errors.generic,
      expect.anything(),
      expect.anything(),
    );
  });

  it('shows nothing more when the deletion goes through', async () => {
    mockDeleteAccount.mockResolvedValue(undefined);
    const store = renderPrivacy();

    await deleteAndConfirm();

    expect(alert).toHaveBeenCalledTimes(1); // the confirmation only
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });
});
