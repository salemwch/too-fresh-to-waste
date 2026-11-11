/**
 * MFAVerificationScreen - what a failed two-step code tells the user.
 *
 * The screen showed "Invalid verification code" for every failure, so an
 * expired, used or locked challenge (which no code can fix: the user must sign
 * in again) and a server outage both read as a mistyped code. Since Google
 * sign-in also lands here (owner decision 2026-11-09), the challenge is the
 * same opaque single-use token either way; the screen only reads the code the
 * backend sends.
 *
 * Driven through a real auth store and the real verify thunk, with only the
 * HTTP call mocked, in en and ar.
 */

import { configureStore } from '@reduxjs/toolkit';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';
import { SecureStorage } from '@/services/SecureStorage';
import { showAlert, showErrorAlert, showSuccessAlert } from '@/utils/alert';

import authReducer, { setFlowState } from '../../store/authSlice';
import { AuthFlowState } from '../../types';
import { MFAVerificationScreen } from '../MFAVerificationScreen';

import type {
  MFAVerificationRouteProp,
  MFAVerificationScreenNavigationProp,
} from '@/navigation/types';

const mockVerifyMFA = jest.fn();
jest.mock('../../services/authService', () => ({
  authService: { verifyMFA: (...args: unknown[]) => mockVerifyMFA(...args) },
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
jest.mock('@/utils/errorHandler', () => ({ ErrorHandler: { handle: jest.fn() } }));
jest.mock('@/utils/alert', () => ({
  showAlert: jest.fn(),
  showErrorAlert: jest.fn(),
  showSuccessAlert: jest.fn(),
}));

const mockNavigate = jest.fn();
const navigation = { navigate: mockNavigate } as unknown as MFAVerificationScreenNavigationProp;
const route = {
  key: 'MFAVerification-1', // gitleaks:allow - a React Navigation route key, not a credential
  name: 'MFAVerification',
  params: { mfaToken: 'opaque-mfa', userId: 'u-42' },
} as MFAVerificationRouteProp;

/** A failed /auth/mfa/verify, as authService throws it: the backend's own
 * sentence in the request language, and its catalog code. */
const backendError = (errorCode: string) => ({
  type: 'CLIENT_ERROR',
  message: `backend sentence for ${errorCode}`,
  errorCode,
});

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

function renderScreen(): TestStore {
  mockStore = makeStore();
  // Where a sign-in that asked for the code leaves the app.
  mockStore.dispatch(setFlowState(AuthFlowState.MFA_REQUIRED));
  render(
    <ThemeProvider defaultTheme='light'>
      <MFAVerificationScreen navigation={navigation} route={route} />
    </ThemeProvider>,
  );
  return mockStore;
}

/** Types the six digits; the last one submits on its own. */
function typeCode(code = '123456'): void {
  [...code].forEach((digit, index) => {
    fireEvent.changeText(screen.getByTestId(`mfa-code-input-${index}`), digit);
  });
}

const mockShowAlert = showAlert as jest.Mock;
const mockShowErrorAlert = showErrorAlert as jest.Mock;

beforeAll(() => {
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

beforeEach(() => {
  jest.clearAllMocks();
});

afterEach(async () => {
  await i18next.changeLanguage('en');
});

const LOCALES = [
  ['en', en],
  ['ar', ar],
] as const;

describe.each(LOCALES)('MFAVerificationScreen failures in %s', (locale, bundle) => {
  beforeEach(async () => {
    await i18next.changeLanguage(locale);
  });

  it('sends the challenge from the route with the typed code', async () => {
    mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_CODE_INVALID'));
    renderScreen();

    typeCode('654321');

    await waitFor(() => {
      expect(mockVerifyMFA).toHaveBeenCalledWith({ mfaToken: 'opaque-mfa', code: '654321' });
    });
  });

  it('a wrong code says so and lets the user type again', async () => {
    mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_CODE_INVALID'));
    renderScreen();

    typeCode();

    await waitFor(() => {
      expect(mockShowErrorAlert).toHaveBeenCalledWith(
        bundle.mfa.verifyFailedTitle,
        bundle.mfa.invalidVerification,
      );
    });
    expect(mockShowAlert).not.toHaveBeenCalled();
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(screen.getByTestId('mfa-code-input-0').props['value']).toBe('');
  });

  it('a server outage says the service is down, not that the code is wrong', async () => {
    mockVerifyMFA.mockRejectedValueOnce(backendError('SERVICE_UNAVAILABLE'));
    renderScreen();

    typeCode();

    await waitFor(() => {
      expect(mockShowErrorAlert).toHaveBeenCalledWith(
        bundle.mfa.verifyFailedTitle,
        bundle.auth.errorServerUnavailable,
      );
    });
    expect(screen.getByText(bundle.auth.errorServerUnavailable)).toBeTruthy();
  });

  it('an expired, used or locked challenge says to sign in again, and offers it', async () => {
    mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_SESSION_EXPIRED'));
    const store = renderScreen();

    typeCode();

    await waitFor(() => {
      expect(mockShowAlert).toHaveBeenCalledTimes(1);
    });
    expect(mockShowErrorAlert).not.toHaveBeenCalled();

    const [title, message, buttons] = mockShowAlert.mock.calls[0] as [
      string,
      string,
      { text: string; onPress?: () => void }[],
    ];
    expect(title).toBe(bundle.mfa.verifyFailedTitle);
    expect(message).toBe(bundle.mfa.errorSessionExpired);
    expect(buttons).toHaveLength(1);
    expect(buttons[0]?.text).toBe(bundle.mfa.signInAgain);
    expect(mockNavigate).not.toHaveBeenCalled();

    buttons[0]?.onPress?.();

    expect(mockNavigate).toHaveBeenCalledWith('Login');
    // The login screen must not open under this screen's failure.
    expect(store.getState().auth.error).toBeUndefined();
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
  });

  it('stores no tokens and stays signed out on any failure', async () => {
    mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_SESSION_EXPIRED'));
    const store = renderScreen();

    typeCode();

    await waitFor(() => {
      expect(mockShowAlert).toHaveBeenCalled();
    });
    expect(SecureStorage.setTokens).not.toHaveBeenCalled();
    expect(store.getState().auth.isAuthenticated).toBe(false);
  });
});

describe.each(LOCALES)(
  'MFAVerificationScreen backup code and keyboards in %s',
  (locale, bundle) => {
    beforeEach(async () => {
      await i18next.changeLanguage(locale);
    });

    it('two-step turned off since the code was asked: says so and offers to sign in again', async () => {
      mockVerifyMFA.mockRejectedValueOnce(backendError('MFA_NOT_ENABLED'));
      const store = renderScreen();

      typeCode();

      await waitFor(() => {
        expect(mockShowAlert).toHaveBeenCalledTimes(1);
      });
      expect(mockShowErrorAlert).not.toHaveBeenCalled();
      const [title, message, buttons] = mockShowAlert.mock.calls[0] as [
        string,
        string,
        { text: string; onPress?: () => void }[],
      ];
      expect(title).toBe(bundle.mfa.verifyFailedTitle);
      expect(message).toBe(bundle.mfa.errorNoLongerOn);
      expect(buttons.map(b => b.text)).toEqual([bundle.mfa.signInAgain]);

      buttons[0]?.onPress?.();
      expect(mockNavigate).toHaveBeenCalledWith('Login');
      expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    });

    it('digits from an Arabic keyboard fill the boxes and are sent as ASCII', async () => {
      mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_CODE_INVALID'));
      renderScreen();

      typeCode('١٢٣٤٥٦');

      await waitFor(() => {
        expect(mockVerifyMFA).toHaveBeenCalledWith({ mfaToken: 'opaque-mfa', code: '123456' });
      });
    });

    it('a backup code: typed in lower case with a dash, sent as the server reads it', async () => {
      mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_CODE_INVALID'));
      renderScreen();

      fireEvent.press(screen.getByText(bundle.mfa.useBackupCode));
      expect(screen.getByText(bundle.mfa.backupDescription)).toBeTruthy();
      expect(screen.queryByTestId('mfa-code-input-0')).toBeNull();

      fireEvent.changeText(screen.getByTestId('mfa-backup-code-input'), 'ab3d-ef7h');
      fireEvent.press(screen.getByTestId('mfa-submit-button'));

      await waitFor(() => {
        expect(mockVerifyMFA).toHaveBeenCalledWith({ mfaToken: 'opaque-mfa', code: 'AB3DEF7H' });
      });
      // A wrong backup code empties the field for the next try.
      await waitFor(() => {
        expect(mockShowErrorAlert).toHaveBeenCalledWith(
          bundle.mfa.verifyFailedTitle,
          bundle.mfa.invalidVerification,
        );
      });
      expect(screen.getByTestId('mfa-backup-code-input').props['value']).toBe('');
    });

    it('a backup code with Arabic-Indic digits is read as ASCII', async () => {
      mockVerifyMFA.mockRejectedValueOnce(backendError('VERIFICATION_CODE_INVALID'));
      renderScreen();

      fireEvent.press(screen.getByText(bundle.mfa.useBackupCode));
      fireEvent.changeText(screen.getByTestId('mfa-backup-code-input'), 'ab3d ٤٥٦٧');
      fireEvent.press(screen.getByTestId('mfa-submit-button'));

      await waitFor(() => {
        expect(mockVerifyMFA).toHaveBeenCalledWith({ mfaToken: 'opaque-mfa', code: 'AB3D4567' });
      });
    });

    it('six digits are not a backup code: not sent, the field says what it needs', () => {
      renderScreen();

      fireEvent.press(screen.getByText(bundle.mfa.useBackupCode));
      fireEvent.changeText(screen.getByTestId('mfa-backup-code-input'), '123456');
      fireEvent.press(screen.getByTestId('mfa-submit-button'));

      expect(mockVerifyMFA).not.toHaveBeenCalled();
      expect(screen.getByText(bundle.mfa.invalidBackupCode)).toBeTruthy();
    });

    it('back to the app code: the six boxes return, empty', () => {
      renderScreen();

      fireEvent.press(screen.getByText(bundle.mfa.useBackupCode));
      fireEvent.changeText(screen.getByTestId('mfa-backup-code-input'), 'AB3D');
      fireEvent.press(screen.getByText(bundle.mfa.useAppCode));

      expect(screen.queryByTestId('mfa-backup-code-input')).toBeNull();
      expect(screen.getByTestId('mfa-code-input-0').props['value']).toBe('');
      expect(screen.getByText(bundle.mfa.description)).toBeTruthy();
    });
  },
);

describe('MFAVerificationScreen back to login', () => {
  it('after the confirmation, leaves the challenge: signed out, on Login', () => {
    const store = renderScreen();

    fireEvent.press(screen.getByText(en.mfa.backToLogin));

    expect(mockShowAlert).toHaveBeenCalledTimes(1);
    const buttons = mockShowAlert.mock.calls[0]?.[2] as { text: string; onPress?: () => void }[];
    const yes = buttons.find(button => button.text === en.common.yes);
    expect(mockNavigate).not.toHaveBeenCalled();
    expect(store.getState().auth.flowState).toBe(AuthFlowState.MFA_REQUIRED);

    yes?.onPress?.();

    expect(mockNavigate).toHaveBeenCalledWith('Login');
    expect(store.getState().auth.flowState).toBe(AuthFlowState.UNAUTHENTICATED);
    expect(store.getState().auth.isAuthenticated).toBe(false);
  });

  it('"No" keeps the user on the code screen, challenge intact', () => {
    const store = renderScreen();

    fireEvent.press(screen.getByText(en.mfa.backToLogin));
    const buttons = mockShowAlert.mock.calls[0]?.[2] as { text: string; onPress?: () => void }[];
    buttons.find(button => button.text === en.common.no)?.onPress?.();

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(store.getState().auth.flowState).toBe(AuthFlowState.MFA_REQUIRED);
  });
});

describe('MFAVerificationScreen copy', () => {
  it.each([
    ['mfa.errorSessionExpired', en.mfa.errorSessionExpired, fr.mfa.errorSessionExpired],
    ['mfa.signInAgain', en.mfa.signInAgain, fr.mfa.signInAgain],
  ])('%s differs per locale, so the locale assertions are not vacuous', (_key, enText, frText) => {
    expect(typeof enText).toBe('string');
    expect(frText).not.toBe(enText);
  });

  it('a verified code still signs in (stores the tokens, no error alert)', async () => {
    mockVerifyMFA.mockResolvedValueOnce({
      success: true,
      tokens: { accessToken: 'at', refreshToken: 'rt', expiresIn: 900 },
      user: { userId: 'u-42', role: 'consumer' },
    });
    const store = renderScreen();

    typeCode();

    await waitFor(() => {
      expect(showSuccessAlert).toHaveBeenCalledTimes(1);
    });
    expect(SecureStorage.setTokens).toHaveBeenCalledWith('at', 'rt');
    expect(store.getState().auth.isAuthenticated).toBe(true);
    expect(mockShowErrorAlert).not.toHaveBeenCalled();
  });
});
