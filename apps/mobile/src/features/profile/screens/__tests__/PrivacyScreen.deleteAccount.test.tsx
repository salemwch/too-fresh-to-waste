/**
 * Deleting the account, on the Privacy screen: an inline step, not an Alert
 * (an Alert cannot take a password on Android). The server re-authenticates
 * first (OWASP ASVS 4.0.3 3.3.4): an account known to be local types its
 * password in the step; any other confirms with the button alone, and is
 * asked for a password only when the server answers that the account has one,
 * or to sign in again when its sign-in is too old.
 *
 * A refused deletion leaves the user signed in on this screen, so the step
 * says why, in the reader's language, and the password typed is gone.
 *
 * Runs the real `deleteAccountAsync`, `logoutAsync` and auth reducer: only the
 * network, the Keychain and the parts of the screen not under test are
 * replaced.
 */

import { configureStore } from '@reduxjs/toolkit';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Alert, KeyboardAvoidingView } from 'react-native';

const mockDeleteAccount = jest.fn();
const mockLogout = jest.fn(async () => undefined);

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
    getRefreshToken: jest.fn(async () => 'refresh'),
    clearAll: jest.fn(async () => undefined),
  },
  KeychainLockedError: class extends Error {},
}));
jest.mock('@/features/auth/services/authService', () => ({
  authService: {
    deleteAccount: (...a: unknown[]) => mockDeleteAccount(...a),
    logout: () => mockLogout(),
  },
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
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { cancelInflightRequests } from '@/services/requestCancellation';

import { PrivacyScreen } from '../PrivacyScreen';

import type { AuthState, User } from '@/features/auth/types';

const step = en.profile.deleteAccountStep;
const PASSWORD = 'Current#Pass1';

const initial = authReducer(undefined, { type: '@@INIT' }) as AuthState;
/** No argument: a stored user with no authProvider (an older build's restore). */
const signedIn = (authProvider?: string) =>
  configureStore({
    reducer: { auth: authReducer },
    preloadedState: {
      auth: {
        ...initial,
        user: {
          userId: 'u1',
          email: 'a@b.com',
          isEmailVerified: true,
          ...(authProvider !== undefined ? { authProvider } : {}),
        } as User,
        isAuthenticated: true,
        flowState: AuthFlowState.AUTHENTICATED,
      },
    },
    middleware: getDefault => getDefault({ serializableCheck: false }),
  });

const flush = async () => {
  await act(async () => {
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
  });
};

const renderPrivacy = (authProvider?: string) => {
  const store = signedIn(authProvider);
  mockStore = store;
  render(
    <ThemeProvider defaultTheme='light'>
      <PrivacyScreen navigation={{} as never} />
    </ThemeProvider>,
  );
  return store;
};

const openStep = () => fireEvent.press(screen.getByTestId('delete-account'));
const passwordField = () => screen.getByTestId('delete-account-step-password');
const confirm = async () => {
  fireEvent.press(screen.getByTestId('delete-account-step-confirm'));
  await flush();
};
const errorBox = () => screen.getByTestId('delete-account-error');

/** The refusal authService throws: the backend's sentence, status and code. */
const refusal = (status: number, errorCode?: string, message = 'Server wording') =>
  Object.assign(new Error(message), {
    code: status,
    ...(errorCode !== undefined ? { errorCode } : {}),
  });

let alert: jest.SpyInstance;

beforeEach(() => {
  alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  mockDeleteAccount.mockReset();
  mockLogout.mockClear();
  mockGetAccessToken.mockReset().mockResolvedValue('jwt');
  jest.mocked(cancelInflightRequests).mockClear();
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the step, an account with a password', () => {
  it('opens inline on Delete, with the warning, the field and a destructive Delete, and sends nothing yet', () => {
    renderPrivacy('local');

    openStep();

    expect(screen.getByText(en.profile.deleteAccountTitle)).toBeTruthy();
    expect(
      screen.getByText(`${en.profile.deleteAccountBody}\n\n${step.passwordPrompt}`),
    ).toBeTruthy();
    expect(passwordField()).toBeTruthy();
    const deleteButton = screen.getByTestId('delete-account-step-confirm');
    expect(deleteButton).toHaveTextContent(en.common.delete);
    expect(deleteButton.props['accessibilityState']?.disabled).toBe(true);
    expect(alert).not.toHaveBeenCalled();
    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });

  it('success: sends the password, and the account is closed and signed out', async () => {
    mockDeleteAccount.mockResolvedValue(undefined);
    const store = renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), PASSWORD);
    await confirm();

    expect(mockDeleteAccount).toHaveBeenCalledWith('jwt', PASSWORD);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(alert).not.toHaveBeenCalled();
  });

  it('a wrong password: says so with the field, clears it, and keeps the user signed in with nothing torn down', async () => {
    mockDeleteAccount.mockRejectedValue(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));
    const store = renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), 'wrong-password');
    await confirm();

    expect(screen.getByText(step.errors.passwordIncorrect)).toBeTruthy();
    expect(screen.queryByText('Server wording')).toBeNull();
    expect(passwordField().props['value']).toBe('');
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(cancelInflightRequests).not.toHaveBeenCalled();
  });

  it('REAUTH_TEMPORARILY_LOCKED: says to wait, in the box', async () => {
    mockDeleteAccount.mockRejectedValue(refusal(429, 'REAUTH_TEMPORARILY_LOCKED'));
    renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), 'wrong-again');
    await confirm();

    expect(errorBox()).toHaveTextContent(step.errors.locked);
    expect(screen.queryByText(step.errors.passwordIncorrect)).toBeNull();
  });

  it("the route's own rate limit (429 TOO_MANY_REQUESTS): says to wait a few minutes", async () => {
    mockDeleteAccount.mockRejectedValue(refusal(429, 'TOO_MANY_REQUESTS'));
    renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), PASSWORD);
    await confirm();

    expect(errorBox()).toHaveTextContent(step.errors.tooManyRequests);
  });

  it('Cancel closes the step, drops what was typed and deletes nothing', async () => {
    renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), PASSWORD);
    fireEvent.press(screen.getByTestId('delete-account-step-cancel'));

    expect(screen.queryByTestId('delete-account-step')).toBeNull();
    openStep();
    expect(passwordField().props['value']).toBe('');
    expect(mockDeleteAccount).not.toHaveBeenCalled();
  });
});

describe.each([
  ['a google account', 'google'],
  ['a stored user with no authProvider', undefined],
] as const)('the step, %s', (_name, authProvider) => {
  it('confirms with no password field, and sends no password', async () => {
    mockDeleteAccount.mockResolvedValue(undefined);
    const store = renderPrivacy(authProvider);

    openStep();

    expect(screen.getByText(en.profile.deleteAccountBody)).toBeTruthy();
    expect(screen.queryByTestId('delete-account-step-password')).toBeNull();
    await confirm();

    expect(mockDeleteAccount).toHaveBeenCalledWith('jwt', undefined);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  it('RECENT_SIGN_IN_REQUIRED: offers to sign in again, which signs out; nothing is deleted', async () => {
    mockDeleteAccount.mockRejectedValue(refusal(403, 'RECENT_SIGN_IN_REQUIRED'));
    const store = renderPrivacy(authProvider);

    openStep();
    await confirm();

    expect(errorBox()).toHaveTextContent(step.errors.recentSignInRequired, { exact: false });
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);

    fireEvent.press(screen.getByRole('button', { name: en.profile.devices.signInAgain }));
    await flush();

    expect(mockLogout).toHaveBeenCalledTimes(1);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(mockDeleteAccount).toHaveBeenCalledTimes(1);
  });

  it('a linked password: asks for it, then sends it', async () => {
    mockDeleteAccount.mockRejectedValueOnce(refusal(400, 'CURRENT_PASSWORD_INCORRECT'));
    renderPrivacy(authProvider);

    openStep();
    await confirm();

    expect(errorBox()).toHaveTextContent(step.passwordNeeded, { exact: false });
    expect(screen.queryByText(step.errors.passwordIncorrect)).toBeNull();

    mockDeleteAccount.mockResolvedValueOnce(undefined);
    fireEvent.changeText(passwordField(), PASSWORD);
    await confirm();

    expect(mockDeleteAccount).toHaveBeenLastCalledWith('jwt', PASSWORD);
  });
});

describe('any other refusal', () => {
  it("shows the server's reason under the failure title and keeps the user signed in on this screen", async () => {
    mockDeleteAccount.mockRejectedValue(
      refusal(409, 'ORDER_IN_PROGRESS', 'You have an order in progress.'),
    );
    const store = renderPrivacy('local');

    openStep();
    fireEvent.changeText(passwordField(), PASSWORD);
    await confirm();

    expect(errorBox()).toHaveTextContent(
      `${en.profile.deleteFailedTitle}\nYou have an order in progress.`,
      { exact: false },
    );
    expect(passwordField().props['value']).toBe('');
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    expect(alert).not.toHaveBeenCalled();
  });

  it('says it in words when the failure carries only a key', async () => {
    mockDeleteAccount.mockRejectedValue({});
    renderPrivacy('google');

    openStep();
    await confirm();

    expect(errorBox()).toHaveTextContent(`${en.profile.deleteFailedTitle}\n${en.errors.generic}`, {
      exact: false,
    });
  });

  it('never shows a technical line when the Keychain has no token', async () => {
    mockGetAccessToken.mockResolvedValue(null);
    renderPrivacy('google');

    openStep();
    await confirm();

    expect(mockDeleteAccount).not.toHaveBeenCalled();
    expect(errorBox()).toHaveTextContent(`${en.profile.deleteFailedTitle}\n${en.errors.generic}`, {
      exact: false,
    });
  });
});

it('keeps the password field above the keyboard on iOS', () => {
  renderPrivacy('local');

  expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props['behavior']).toBe('padding');
});

describe.each([
  ['fr', fr],
  ['ar', ar],
] as const)('in %s', (locale, bundle) => {
  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  it('the step and its refusal use their own copy, with no key or placeholder left', async () => {
    mockDeleteAccount.mockRejectedValue(refusal(429, 'REAUTH_TEMPORARILY_LOCKED'));
    renderPrivacy('local');

    openStep();
    expect(
      screen.getByText(
        `${bundle.profile.deleteAccountBody}\n\n${bundle.profile.deleteAccountStep.passwordPrompt}`,
      ),
    ).toBeTruthy();
    fireEvent.changeText(passwordField(), PASSWORD);
    await confirm();

    expect(errorBox()).toHaveTextContent(bundle.profile.deleteAccountStep.errors.locked);
    expect(screen.queryAllByText(/\{\{|profile\./u)).toHaveLength(0);
  });
});
