/**
 * LoginScreen when a session has ended on its own.
 *
 * It used to show "Session expired. Please log in again." in the red form
 * error box, the slot for a wrong password, and the box stayed there until
 * the user signed in: the refresh that ended the session wrote it after the
 * screen had mounted and cleared its errors. The user did nothing wrong, so
 * it is now a short info toast that leaves on its own, and the form has no
 * error until a sign-in actually fails.
 */

import React from 'react';
import { render, screen } from '@testing-library/react-native';

import { ThemeProvider } from '@/design-system/providers';
import { AuthFlowState } from '@/features/auth/types';
import en from '@/i18n/locales/en.json';
import { showInfoToast } from '@/utils/toast';

import { LoginScreen } from '../LoginScreen';

/** Server switches (useFeatureFlags): all on; a test turns one off. */
const mockFlags = jest
  .requireActual<typeof import('@/test-utils/fixtures/featureFlags')>(
    '@/test-utils/fixtures/featureFlags',
  )
  .makeFeatureFlags();
jest.mock('@/hooks/useFeatureFlags', () => ({ useFeatureFlags: () => mockFlags }));

jest.mock('@react-native-google-signin/google-signin', () => ({
  GoogleSignin: { configure: jest.fn(), hasPlayServices: jest.fn(), signIn: jest.fn() },
  statusCodes: {},
  GoogleSigninButton: () => null,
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

jest.mock('@/utils/toast', () => ({
  ...jest.requireActual<typeof import('@/utils/toast')>('@/utils/toast'),
  showInfoToast: jest.fn(),
  showSuccessToast: jest.fn(),
}));

let mockAuth: Record<string, unknown> = {};

jest.mock('react-redux', () => {
  const useSelector = (selector: (s: unknown) => unknown) => selector({ auth: mockAuth });
  const dispatch = (action: unknown) => action;
  const useDispatch = () => dispatch;
  useSelector.withTypes = () => useSelector;
  useDispatch.withTypes = () => useDispatch;
  return { useDispatch, useSelector };
});

const auth = (flowState: AuthFlowState, error: string | null = null) => ({
  user: null,
  isAuthenticated: false,
  isLoading: false,
  error,
  flowState,
});

const ui = () => (
  <ThemeProvider defaultTheme='light'>
    <LoginScreen
      {...({ navigation: { navigate: jest.fn() } } as unknown as React.ComponentProps<
        typeof LoginScreen
      >)}
    />
  </ThemeProvider>
);

const toast = showInfoToast as jest.Mock;

describe('LoginScreen after a session ended on its own', () => {
  beforeEach(() => toast.mockClear());

  it('says so in a short info toast, not in the form error box', () => {
    mockAuth = auth(AuthFlowState.SESSION_EXPIRED);
    render(ui());

    expect(toast).toHaveBeenCalledTimes(1);
    expect(toast).toHaveBeenCalledWith(en.auth.sessionEndedTitle, en.auth.sessionEndedBody);
    // The red box it replaced (that key is deleted; the words are pinned here).
    expect(screen.queryByText('Session expired. Please log in again.')).toBeNull();
  });

  it('says it once, not again on every render', () => {
    mockAuth = auth(AuthFlowState.SESSION_EXPIRED);
    const view = render(ui());
    view.rerender(ui());
    view.rerender(ui());

    expect(toast).toHaveBeenCalledTimes(1);
  });

  it('says nothing after the user signed out themselves', () => {
    mockAuth = auth(AuthFlowState.UNAUTHENTICATED);
    render(ui());

    expect(toast).not.toHaveBeenCalled();
  });

  it('still shows a real sign-in failure in the form error box', () => {
    // A backend sentence, shown as sent (resolveAuthError).
    const wrongPassword = 'Incorrect email or password.';
    mockAuth = auth(AuthFlowState.UNAUTHENTICATED, wrongPassword);
    render(ui());

    expect(screen.getByText(wrongPassword)).toBeTruthy();
    expect(toast).not.toHaveBeenCalled();
  });
});
