/**
 * VerifyEmailScreen - which verification link signs this phone in (R-MOB-1,
 * `docs/security/csrf-design.md`).
 *
 * The screen signed in from any verification link it opened. Anyone could
 * sign up, take the link from their own inbox and send it: the phone that
 * opened it was then in the sender's account, and whatever its owner saved
 * next (orders, addresses, a phone number) went to the sender. Now only a
 * link for the address this device signed up with signs in, bound to that
 * address on the server; any other link verifies its address and the user
 * signs in themselves.
 *
 * Driven through a real auth store and the real verify thunk, with only the
 * HTTP calls mocked, in en and ar.
 */

import { configureStore } from '@reduxjs/toolkit';
import { render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { SecureStorage } from '@/services/SecureStorage';
import { showSuccessToast } from '@/utils/toast';

import { initialState } from '../../store/authState';
import authReducer from '../../store/authSlice';
import { AuthFlowState } from '../../types';
import { VerifyEmailScreen } from '../VerifyEmailScreen';

import type { VerifyEmailRouteProp, VerifyEmailScreenNavigationProp } from '@/navigation/types';

const mockVerifyEmail = jest.fn();
const mockVerifyWithoutSignIn = jest.fn();
jest.mock('../../services/authService', () => ({
  authService: {
    verifyEmail: (...args: unknown[]) => mockVerifyEmail(...args),
    verifyEmailWithoutSignIn: (...args: unknown[]) => mockVerifyWithoutSignIn(...args),
    resendVerificationEmail: jest.fn(() => Promise.resolve()),
  },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    setTokens: jest.fn(() => Promise.resolve()),
    setUserData: jest.fn(() => Promise.resolve()),
    setSessionMetadata: jest.fn(() => Promise.resolve()),
  },
  KeychainLockedError: class extends Error {},
}));
jest.mock('@/utils/backgroundStorage', () => ({
  backgroundStorage: { execute: (_name: string, fn: () => Promise<void>) => fn() },
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));

const mockNavigate = jest.fn();
const navigation = { navigate: mockNavigate } as unknown as VerifyEmailScreenNavigationProp;

const OWN = 'me@example.tn';
const TOKEN = 'link-token-123';

const signedIn = {
  user: { userId: 'u-1', email: OWN, isEmailVerified: true },
  tokens: { accessToken: 'access', refreshToken: 'refresh', expiresIn: 900 },
};

/** A refused verification, as authService throws it. */
const invalidToken = {
  type: 'CLIENT_ERROR',
  message: 'backend sentence',
  errorCode: 'VERIFICATION_TOKEN_INVALID',
};

const makeStore = (pendingVerificationEmail?: string) =>
  configureStore({
    reducer: { auth: authReducer },
    preloadedState: {
      auth: {
        ...initialState,
        flowState: pendingVerificationEmail
          ? AuthFlowState.REGISTRATION_PENDING
          : AuthFlowState.UNAUTHENTICATED,
        ...(pendingVerificationEmail !== undefined ? { pendingVerificationEmail } : {}),
      },
    },
  });
type TestStore = ReturnType<typeof makeStore>;

let mockStore: TestStore;
jest.mock('@/hooks/redux', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  return {
    useAppDispatch: () => mockStore.dispatch,
    useAppSelector: (selector: (state: ReturnType<TestStore['getState']>) => unknown) =>
      useSyncExternalStore(mockStore.subscribe, () => selector(mockStore.getState())),
  };
});

/** Opens the screen as a link opens it: `token`, and whatever else the link's query holds. */
function openLink(
  pendingVerificationEmail: string | undefined,
  params: { email?: string } = {},
): TestStore {
  mockStore = makeStore(pendingVerificationEmail);
  const route = {
    key: 'VerifyEmail-1',
    name: 'VerifyEmail',
    params: { token: TOKEN, ...params },
  } as unknown as VerifyEmailRouteProp;
  render(
    <ThemeProvider defaultTheme='light'>
      <VerifyEmailScreen navigation={navigation} route={route} />
    </ThemeProvider>,
  );
  return mockStore;
}

beforeAll(() => {
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(async () => {
  await i18next.changeLanguage('en');
});

describe('a link for the address this device signed up with', () => {
  it('is verified bound to that address, and signs in', async () => {
    mockVerifyEmail.mockResolvedValueOnce(signedIn);
    const store = openLink(OWN);

    await waitFor(() => {
      expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
    });
    expect(mockVerifyEmail).toHaveBeenCalledWith({ email: OWN, token: TOKEN });
    expect(SecureStorage.setTokens).toHaveBeenCalledWith('access', 'refresh');
    expect(mockVerifyWithoutSignIn).not.toHaveBeenCalled();
  });

  it("binds to the device's address, never to an email the link names", async () => {
    mockVerifyEmail.mockResolvedValueOnce(signedIn);
    openLink(OWN, { email: 'sender@example.tn' });

    await waitFor(() => {
      expect(mockVerifyEmail).toHaveBeenCalledWith({ email: OWN, token: TOKEN });
    });
  });

  it('trims the stored address before binding to it', async () => {
    mockVerifyEmail.mockResolvedValueOnce(signedIn);
    openLink(`  ${OWN} `);

    await waitFor(() => {
      expect(mockVerifyEmail).toHaveBeenCalledWith({ email: OWN, token: TOKEN });
    });
  });
});

describe.each([
  ['en', en],
  ['ar', ar],
] as const)('in %s', (locale, bundle) => {
  beforeEach(async () => {
    await i18next.changeLanguage(locale);
  });

  it("someone else's link on a device waiting for its own: refused, and nothing signs in", async () => {
    // The server refuses a token bound to another address.
    mockVerifyEmail.mockRejectedValueOnce(invalidToken);
    const store = openLink(OWN);

    expect(await screen.findByText(bundle.verifyEmail.invalidOrExpired)).toBeTruthy();
    expect(store.getState().auth.flowState).toBe(AuthFlowState.REGISTRATION_PENDING);
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(mockVerifyWithoutSignIn).not.toHaveBeenCalled();
  });

  it.each([
    ['no address waiting', undefined],
    ['a blank stored address', '   '],
  ])(
    'with %s, the link verifies its address and the user signs in themselves',
    async (_what, pending) => {
      mockVerifyWithoutSignIn.mockResolvedValueOnce(undefined);
      const store = openLink(pending, { email: 'sender@example.tn' });

      await waitFor(() => {
        expect(mockNavigate).toHaveBeenCalledWith('Login');
      });
      expect(mockVerifyWithoutSignIn).toHaveBeenCalledWith(TOKEN);
      expect(mockVerifyEmail).not.toHaveBeenCalled();
      expect(SecureStorage.setTokens).not.toHaveBeenCalled();
      expect(store.getState().auth.isAuthenticated).toBe(false);
      expect(store.getState().auth.flowState).not.toBe(AuthFlowState.AUTHENTICATED);
      expect(showSuccessToast).toHaveBeenCalledWith(
        bundle.verifyEmail.verifiedTitle,
        bundle.auth.emailVerifiedToastBody,
      );
    },
  );

  it('a link that cannot be verified without an address waiting says so', async () => {
    mockVerifyWithoutSignIn.mockRejectedValueOnce(invalidToken);
    openLink(undefined);

    expect(await screen.findByText(bundle.verifyEmail.invalidOrExpired)).toBeTruthy();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});
