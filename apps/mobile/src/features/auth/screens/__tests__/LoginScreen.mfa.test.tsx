/**
 * LoginScreen, password sign-in on an account with a two-step code.
 *
 * The screen already navigated to MFAVerification on a challenge, but the
 * thunk threw on the missing `tokens` first, so that line never ran. Driven
 * through a real auth store and the real loginAsync, with only the HTTP call
 * mocked, so the hand-off is proved end to end.
 */

import { configureStore } from '@reduxjs/toolkit';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import { SecureStorage } from '@/services/SecureStorage';
import { showSuccessToast } from '@/utils/toast';

import authReducer from '../../store/authSlice';
import { AuthFlowState } from '../../types';
import { LoginScreen } from '../LoginScreen';

const mockFlags = jest
  .requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
    '@/test-utils/fixtures/featureFlags',
  )
  .makeFeatureFlags();
jest.mock('@/hooks/useFeatureFlags', () => ({ useFeatureFlags: () => mockFlags }));

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: { configure: jest.fn(), hasPlayServices: jest.fn(), signIn: jest.fn() },
  statusCodes: {},
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 24, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@react-navigation/native', () => ({
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn(), addListener: () => () => {} }),
  useFocusEffect: () => undefined,
  useRoute: () => ({ params: {} }),
}));

const mockLogin = jest.fn();
jest.mock('../../services/authService', () => ({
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
jest.mock('@/utils/backgroundStorage', () => ({
  backgroundStorage: { execute: (_name: string, fn: () => Promise<void>) => fn() },
}));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn(), showInfoToast: jest.fn() }));

const makeStore = () => configureStore({ reducer: { auth: authReducer } });
type TestStore = ReturnType<typeof makeStore>;

// react-redux ships ESM that this Jest setup does not transform, so the app's
// typed hooks are bound to a real store here, subscribed the way react-redux
// subscribes: a dispatch re-renders the screen.
let mockStore: TestStore;
jest.mock('@/hooks/redux', () => {
  const { useSyncExternalStore } = jest.requireActual<typeof import('react')>('react');
  return {
    useAppDispatch: () => mockStore.dispatch,
    useAppSelector: (selector: (state: ReturnType<TestStore['getState']>) => unknown) =>
      useSyncExternalStore(mockStore.subscribe, () => selector(mockStore.getState())),
  };
});

const mockNavigate = jest.fn();
const user = { userId: 'u-42', email: 'a@b.com', role: 'consumer', firstName: 'Amel' };

async function submitLogin(answer: unknown): Promise<TestStore> {
  mockStore = makeStore();
  mockLogin.mockResolvedValueOnce(answer);
  render(
    <ThemeProvider defaultTheme='light'>
      <LoginScreen
        {...({ navigation: { navigate: mockNavigate } } as unknown as React.ComponentProps<
          typeof LoginScreen
        >)}
      />
    </ThemeProvider>,
  );
  fireEvent.changeText(screen.getByTestId('login-email-input'), 'a@b.com');
  fireEvent.changeText(screen.getByTestId('login-password-input'), 'Abcdefghij1!');
  await act(async () => {
    fireEvent.press(screen.getByTestId('login-submit-button'));
  });
  return mockStore;
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('LoginScreen with a two-step code', () => {
  it('opens MFAVerification with the challenge, stores no tokens and says no welcome', async () => {
    const store = await submitLogin({
      success: true,
      requiresMFA: true,
      mfaToken: 'opaque-mfa',
      user,
    });

    await waitFor(() => {
      expect(mockNavigate).toHaveBeenCalledWith('MFAVerification', {
        mfaToken: 'opaque-mfa',
        userId: 'u-42',
      });
    });
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(showSuccessToast).not.toHaveBeenCalled();
    expect(store.getState().auth.isAuthenticated).toBe(false);
    expect(store.getState().auth.flowState).toBe(AuthFlowState.MFA_REQUIRED);
  });

  it('a normal password login is unchanged: tokens stored, signed in, welcomed', async () => {
    const store = await submitLogin({
      success: true,
      tokens: { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 },
      user,
    });

    await waitFor(() => {
      expect(showSuccessToast).toHaveBeenCalledTimes(1);
    });
    expect(SecureStorage.setTokens).toHaveBeenCalledWith('at', 'rt');
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(store.getState().auth.flowState).toBe(AuthFlowState.AUTHENTICATED);
  });
});
