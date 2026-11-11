/**
 * SecurityScreen - the password form for a local account, and the "managed by
 * your provider" view for a Google, Facebook or Apple account, in fr and ar.
 *
 * Two edits break this without any check failing:
 *
 * - dropping `{ provider }` from one of the four provider strings, which puts a
 *   literal `{{provider}}` in front of an OAuth user;
 * - inverting the OAuth / local ternary, which shows a Google user a password
 *   form that `updatePassword` refuses (see .claude/rules/auth-scenarios.md),
 *   and hides the form from the one account that has a password.
 *
 * The only other suite touching this screen reads its source. This renders it.
 * The last describes check the screen's wiring of the two-step and
 * signed-in devices sections: only an account known to be local is asked for
 * its password from the start; a social account, or a stored user with no
 * authProvider, confirms first and is asked only if the server says so.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { KeyboardAvoidingView, StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { SecurityScreen } from '../SecurityScreen';

let mockUser: { authProvider?: string } | null = null;
jest.mock('@/features/auth/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mockUser, isRefreshing: false }),
}));

jest.mock('@/features/profile/services/userService', () => ({
  userService: { updatePassword: jest.fn() },
}));

// The two-step section below the password card has its own suite
// (TwoStepSection.test). Here: that the screen tells it whether to ask for a
// password, and that "Sign in again" is the app's sign-out. Its status stays
// loading unless a test answers it.
const mockGetStatus = jest.fn((): Promise<unknown> => new Promise(() => undefined));
const mockStartSetup = jest.fn();
jest.mock('@/features/profile/services/mfaSettingsService', () => ({
  mfaSettingsService: {
    getStatus: () => mockGetStatus(),
    startSetup: (password: string | undefined) => mockStartSetup(password),
  },
}));
// The devices section has its own suite (SignedInDevicesSection.test); here,
// one other device so its sign-out can be tapped.
const mockSignOut = jest.fn(
  (_sessionId: string, _password: string | undefined): Promise<void> =>
    new Promise(() => undefined),
);
jest.mock('@/features/profile/services/sessionsService', () => ({
  sessionsService: {
    list: () =>
      Promise.resolve([
        {
          sessionId: 'this-phone',
          deviceInfo: { platform: 'Android' },
          createdAt: '2026-11-01T08:00:00.000Z',
          lastActivityAt: '2026-11-11T08:00:00.000Z',
          expiresAt: '2026-12-11T08:00:00.000Z',
          isCurrentSession: true,
        },
        {
          sessionId: 'laptop',
          deviceInfo: { platform: 'Windows' },
          createdAt: '2026-11-02T08:00:00.000Z',
          lastActivityAt: '2026-11-10T08:00:00.000Z',
          expiresAt: '2026-12-10T08:00:00.000Z',
          isCurrentSession: false,
        },
      ]),
    signOut: (sessionId: string, password: string | undefined) => mockSignOut(sessionId, password),
    signOutOthers: jest.fn(),
  },
}));
jest.mock('@react-native-clipboard/clipboard', () => ({ setString: jest.fn() }));
// react-redux ships ESM Jest cannot load (see PrivacyScreen.deleteAccount.test).
const mockDispatch = jest.fn();
jest.mock('@/hooks/redux', () => ({ useAppDispatch: () => mockDispatch }));
jest.mock('@/features/auth/store/authSlice', () => ({
  logoutAsync: (params: unknown) => ({ type: 'auth/logout', meta: params }),
}));

type Bundle = typeof fr;

const fill = (template: string, values: Readonly<Record<string, string>>): string =>
  template.replace(/\{\{\s*(\w+)\s*\}\}/gu, (_match, name: string) => String(values[name]));

/** No argument: a stored user with no authProvider (an older build's restore). */
const renderScreen = (authProvider?: string) => {
  mockUser = authProvider === undefined ? {} : { authProvider };
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <ThemeProvider defaultTheme='light'>
        <SecurityScreen
          {...({ navigation: { goBack: jest.fn() } } as unknown as React.ComponentProps<
            typeof SecurityScreen
          >)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );
};

/** No `{{provider}}` (or any placeholder) in text or in an input placeholder. */
const expectNoPlaceholderLeft = () => {
  expect(screen.queryAllByText(/\{\{/u)).toHaveLength(0);
  expect(screen.queryAllByPlaceholderText(/\{\{/u)).toHaveLength(0);
};

afterEach(async () => {
  mockUser = null;
  jest.clearAllMocks();
  mockGetStatus.mockImplementation(() => new Promise(() => undefined));
  await i18n.changeLanguage('en');
});

describe.each([
  ['fr', fr],
  ['ar', ar as unknown as Bundle],
] as const)('SecurityScreen in %s', (locale, t) => {
  const s = t.profile.securityScreen;

  beforeEach(async () => {
    await i18n.changeLanguage(locale);
  });

  describe('a local account', () => {
    it('gets the password form, with its own subtitle and placeholders', () => {
      renderScreen('local');

      expect(screen.getByText(s.subtitle)).toBeTruthy();
      expect(screen.getByPlaceholderText(s.currentPlaceholder).props['editable']).toBe(true);
      expect(screen.getByPlaceholderText(s.newPlaceholder).props['editable']).toBe(true);
      expect(screen.getByPlaceholderText(s.confirmPlaceholder).props['editable']).toBe(true);
      expect(screen.getByText(t.profile.saveChanges)).toBeTruthy();
      expect(screen.getByText(t.common.cancel)).toBeTruthy();
      expectNoPlaceholderLeft();
    });

    it('is not told that a provider manages its sign-in', () => {
      renderScreen('local');

      expect(screen.queryByText(fill(s.oauthSignedIn, { provider: 'Google' }))).toBeNull();
      expect(screen.queryByText(t.common.goBack)).toBeNull();
    });
  });

  describe.each([
    ['google', 'Google'],
    ['facebook', 'Facebook'],
    ['apple', 'Apple'],
  ] as const)('an account signed in through %s', (authProvider, provider) => {
    it('is told, by provider name, that it has no password here', () => {
      renderScreen(authProvider);

      expect(screen.getByText(fill(s.oauthSubtitle, { provider }))).toBeTruthy();
      expect(screen.getByText(fill(s.oauthSignedIn, { provider }))).toBeTruthy();
      expect(screen.getByText(fill(s.oauthDescription, { provider }))).toBeTruthy();
      expectNoPlaceholderLeft();
    });

    it('sees three locked fields saying why, and no way to save a password', () => {
      renderScreen(authProvider);

      const locked = screen.getAllByPlaceholderText(fill(s.notAvailableFor, { provider }));
      expect(locked).toHaveLength(3);
      for (const field of locked) expect(field.props['editable']).toBe(false);

      expect(screen.queryByText(s.subtitle)).toBeNull();
      expect(screen.queryByPlaceholderText(s.currentPlaceholder)).toBeNull();
      expect(screen.queryByText(t.profile.saveChanges)).toBeNull();
      expect(screen.getByText(t.common.goBack)).toBeTruthy();
    });
  });
});

describe('the two-step section', () => {
  const two = en.profile.twoStep;

  beforeEach(() => {
    mockGetStatus.mockResolvedValue({ isEnabled: false, backupCodesRemaining: 0 });
  });

  it('a local account is asked for its password before setup starts', async () => {
    renderScreen('local');

    fireEvent.press(await screen.findByText(two.turnOn));

    expect(screen.getByTestId('two-step-password')).toBeTruthy();
    expect(mockStartSetup).not.toHaveBeenCalled();
  });

  it.each(['google', 'facebook', 'apple'])(
    'a %s account starts setup with no password',
    async p => {
      mockStartSetup.mockReturnValue(new Promise(() => undefined));
      renderScreen(p);

      fireEvent.press(await screen.findByText(two.turnOn));

      await waitFor(() => expect(mockStartSetup).toHaveBeenCalledWith(undefined));
      expect(screen.queryByTestId('two-step-password')).toBeNull();
    },
  );

  it('a stored user with no authProvider starts setup with no password', async () => {
    mockStartSetup.mockReturnValue(new Promise(() => undefined));
    renderScreen();

    fireEvent.press(await screen.findByText(two.turnOn));

    await waitFor(() => expect(mockStartSetup).toHaveBeenCalledWith(undefined));
    expect(screen.queryByTestId('two-step-password')).toBeNull();
  });

  it('"Sign in again" signs out through the app sign-out', async () => {
    mockStartSetup.mockRejectedValue(
      Object.assign(new Error('403'), {
        response: { status: 403, data: { code: 'RECENT_SIGN_IN_REQUIRED' } },
      }),
    );
    renderScreen('google');

    fireEvent.press(await screen.findByText(two.turnOn));
    fireEvent.press(await screen.findByText(two.signInAgain));

    expect(mockDispatch).toHaveBeenCalledWith({ type: 'auth/logout', meta: {} });
  });
});

describe('the signed-in devices section', () => {
  const d = en.profile.devices;

  it("is on the screen, with the account's devices", async () => {
    renderScreen('local');

    expect(screen.getByTestId('devices-section')).toBeTruthy();
    expect(await screen.findByTestId('device-laptop')).toBeTruthy();
    expect(screen.getByText(d.thisDevice)).toBeTruthy();
  });

  it('a local account is asked for its password on the sign-out step', async () => {
    renderScreen('local');

    fireEvent.press(await screen.findByTestId('device-sign-out-laptop'));

    expect(screen.getByTestId('devices-step-password')).toBeTruthy();
    expect(mockSignOut).not.toHaveBeenCalled();
  });

  it.each([
    ['a google account', 'google'],
    ['a stored user with no authProvider', undefined],
  ] as const)('%s confirms with no password field, and sends none', async (_name, authProvider) => {
    renderScreen(authProvider);

    fireEvent.press(await screen.findByTestId('device-sign-out-laptop'));

    expect(screen.queryByTestId('devices-step-password')).toBeNull();
    fireEvent.press(screen.getByTestId('devices-step-confirm'));
    await waitFor(() => expect(mockSignOut).toHaveBeenCalledWith('laptop', undefined));
  });

  /*
   * iOS does not resize the window for the keyboard, so the password fields
   * of both steps would sit under it. Jest runs as iOS (Platform.OS).
   */
  it('keeps the password fields above the keyboard on iOS', () => {
    renderScreen('local');

    const avoiding = screen.UNSAFE_getByType(KeyboardAvoidingView);
    expect(avoiding.props['behavior']).toBe('padding');
    expect(StyleSheet.flatten(avoiding.props['style'])).toMatchObject({ flex: 1 });
    // The whole screen, so the scroll view inside it shrinks above the keyboard.
    expect(screen.getByTestId('security-keyboard-avoiding')).toBeTruthy();
  });
});
