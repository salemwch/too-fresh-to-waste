/**
 * The Heroes Wall switches are reachable: they live in the Profile tab's
 * Privacy card.
 *
 * They were first built on the Privacy screen, which nothing navigates to - no
 * `navigate('Privacy')`, no deep link - so nobody could ever have used them.
 * A green suite for a component says nothing about whether a person can get to
 * it; this file is the check that they can. The component's own behaviour is
 * components/__tests__/HeroWallSettings.test.tsx.
 *
 * It also pins a property that only shows up here, where the gamification
 * query is mounted alongside the account: a failed account load must surface
 * its error and retry even while gamification is still loading.
 *
 * And the tier badge, in the reader's language: the API sends the tier in
 * lower case ("gold"), which the badge used to print as is.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

import type { ReactTestInstance } from 'react-test-renderer';

const mockGet = jest.fn();
const mockPatch = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    patch: (...a: unknown[]) => mockPatch(...a),
    post: jest.fn(),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

jest.mock('@/utils/alert', () => ({
  showAlert: jest.fn(),
  showSuccessAlert: jest.fn(),
  showErrorAlert: jest.fn(),
}));

jest.mock('@/lib/react-query', () => ({
  useQueryWithFocus: (
    key: readonly string[],
    fn: () => Promise<unknown>,
    opts?: Record<string, unknown>,
  ) => {
    const { useQuery } = jest.requireActual('@tanstack/react-query');
    return useQuery({ queryKey: key, queryFn: fn, ...opts });
  },
}));

/** The signed-in role the screen reads from the store. */
let mockRole: string | undefined;

jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isLoading: false, isAuthenticated: true, user: { role: mockRole } } }),
}));

jest.mock('@/features/auth/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({
    user: {
      firstName: 'Yassine',
      lastName: 'Ben Ali',
      email: 'yassine@example.com',
      role: 'consumer',
      profileImage: null,
      avatar: null,
    },
    isRefreshing: false,
    isFresh: true,
  }),
}));

// Everything below is the rest of the Profile tab, not under test here.
jest.mock('@/features/auth/store/authSlice', () => ({ logoutAsync: jest.fn() }));
jest.mock('@/features/donations', () => ({ DonationImpactCard: () => null }));
jest.mock('@/services/BiometricAuth', () => ({
  BiometricAuth: {
    isSupported: jest.fn().mockResolvedValue({ success: false, biometricType: null }),
    authenticate: jest.fn(),
    getBiometricTypeName: () => 'Biometrics',
  },
  BiometricType: { NONE: 'none' },
}));
jest.mock('@/services/SecureStorage', () => ({
  SecureStorage: {
    isBiometricEnabled: jest.fn().mockResolvedValue(false),
    setBiometricEnabled: jest.fn(),
  },
}));
jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { ProfileScreen } from '../ProfileScreen';

const MAIN = 'Show me on the Heroes Wall';
const PHOTO = 'Show my photo';
const LOAD_ERROR = "We couldn't load this setting. Check your connection and try again.";

const envelope = (data: unknown) => ({ data: { status: 200, message: 'OK', data } });

const account = {
  _id: 'acc-1',
  userId: 'user-1',
  availablePoints: 120,
  currentTier: 'Bronze',
  leaderboardConsent: { given: true, showRealName: false },
  heroWall: { optedIn: false, showPhoto: false, optedInAt: null, updatedAt: null },
};

const clients: QueryClient[] = [];
let lastNavigation: { navigate: jest.Mock; addListener: jest.Mock } | undefined;

const renderProfile = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  const navigation = { navigate: jest.fn(), addListener: jest.fn(() => jest.fn()) };
  lastNavigation = navigation;
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <ProfileScreen navigation={navigation as never} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
};

/**
 * The smallest element holding both the Privacy card's title and the Heroes
 * Wall switch: the card itself, if the switch is in it.
 */
const privacyCard = (): ReactTestInstance => {
  let node: ReactTestInstance | null = screen.getByText('Privacy');
  while (node !== null && within(node).queryByRole('switch', { name: MAIN }) === null) {
    node = node.parent;
  }
  if (node === null) throw new Error('the Heroes Wall switch is not in the Privacy card');
  return node;
};

let alertSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = undefined;
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
});

afterEach(() => {
  alertSpy.mockRestore();
  clients.forEach(c => {
    void c.cancelQueries();
    c.clear();
  });
  clients.length = 0;
});

describe('Profile tab - Heroes Wall', () => {
  beforeEach(() => {
    let stored = account;
    mockGet.mockImplementation((url: string) =>
      url === '/loyalty/account'
        ? Promise.resolve(envelope(stored))
        : Promise.resolve(envelope({})),
    );
    mockPatch.mockImplementation((_url: string, body: { optedIn: boolean; showPhoto: boolean }) => {
      stored = { ...stored, heroWall: { ...stored.heroWall, ...body } };
      return Promise.resolve(envelope({ ...body, optedInAt: null }));
    });
  });

  it('renders the switch in the Privacy card, beside the real-name switch', async () => {
    renderProfile();

    await waitFor(() => expect(screen.getByRole('switch', { name: MAIN })).toBeEnabled());
    const card = privacyCard();
    // The same card as the existing real-name consent, and not the whole
    // screen: the Preferences card's Settings row is outside it.
    expect(within(card).getByText('Use my real name')).toBeTruthy();
    expect(within(card).queryByText('Settings')).toBeNull();
    expect(within(card).getByRole('link', { name: 'See the wall' })).toBeTruthy();
  });

  it('asks before joining there, and joins on "Join the wall"', async () => {
    renderProfile();
    await waitFor(() => expect(screen.getByRole('switch', { name: MAIN })).toBeEnabled());

    fireEvent.press(within(privacyCard()).getByRole('switch', { name: MAIN }));

    expect(alertSpy).toHaveBeenCalledTimes(1);
    expect(alertSpy.mock.calls[0]?.[0]).toBe('Join the Heroes Wall?');
    expect(mockPatch).not.toHaveBeenCalled();

    const buttons = alertSpy.mock.calls[0]?.[2] as Array<{ text: string; onPress?: () => void }>;
    act(() => {
      buttons.find(b => b.text === 'Join the wall')?.onPress?.();
    });

    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
        optedIn: true,
        showPhoto: false,
      }),
    );
    await waitFor(() => expect(screen.getByRole('switch', { name: MAIN })).toBeChecked());
    expect(within(privacyCard()).getByRole('switch', { name: PHOTO })).toBeTruthy();
  });
});

describe('Profile tab - a failed account load', () => {
  it('shows the error and retry while gamification is still loading', async () => {
    // Gamification never answers; the account fails. The switches depend on
    // the account alone, so its failure must not wait behind the other query.
    mockGet.mockImplementation((url: string) =>
      url === '/loyalty/account'
        ? Promise.reject(new Error('Network Error'))
        : new Promise(() => undefined),
    );
    renderProfile();

    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeTruthy();
    expect(screen.getByRole('switch', { name: MAIN })).toBeDisabled();
  });
});

describe('Profile tab - the tier badge', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each([
    ['fr', fr.loyalty.tiers.gold],
    ['ar', ar.loyalty.tiers.gold],
  ])('in %s, names the tier the API sent in lower case', async (locale, label) => {
    await i18n.changeLanguage(locale);
    mockGet.mockImplementation((url: string) =>
      url === '/loyalty/account'
        ? Promise.resolve(envelope({ ...account, currentTier: 'gold' }))
        : Promise.resolve(envelope({})),
    );
    renderProfile();

    expect(label).not.toBe('Gold');
    expect(await screen.findByText(label)).toBeTruthy();
    expect(screen.queryByText(/^gold$/iu)).toBeNull();
  });
});

describe('Profile tab - the Settings row', () => {
  it('starts the notification preferences read before Settings opens', async () => {
    mockGet.mockImplementation((url: string) =>
      url === '/loyalty/account'
        ? Promise.resolve(envelope(account))
        : Promise.resolve(envelope({})),
    );
    renderProfile();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy());

    fireEvent.press(screen.getByRole('button', { name: 'Settings' }));

    expect(lastNavigation?.navigate).toHaveBeenCalledWith('Settings');
    await waitFor(() =>
      expect(
        mockGet.mock.calls.filter(([url]) => url === '/notifications/preferences'),
      ).toHaveLength(1),
    );
  });

  /** Fires the Profile tab's focus listener, as the tab navigator does. */
  const focusProfile = () => {
    const focusCall = lastNavigation?.addListener.mock.calls.find(([event]) => event === 'focus');
    if (focusCall === undefined) throw new Error('ProfileScreen registered no focus listener');
    act(() => (focusCall[1] as () => void)());
  };
  const getsOf = (url: string) => mockGet.mock.calls.filter(([called]) => called === url);

  it.each([
    ['consumer', 1],
    ['merchant', 0],
    ['admin', 0],
    [undefined, 0],
  ])('on focus, a %s gets the Settings reads ahead (consents: %i)', async (role, consents) => {
    mockRole = role;
    const replies: Record<string, unknown> = {
      '/loyalty/account': account,
      '/notifications/consents': { favoriteBack: { status: 'unknown', promptEligible: false } },
    };
    mockGet.mockImplementation((url: string) => Promise.resolve(envelope(replies[url] ?? {})));
    renderProfile();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Settings' })).toBeTruthy());

    focusProfile();

    await waitFor(() => expect(getsOf('/notifications/preferences')).toHaveLength(1));
    expect(getsOf('/notifications/consents')).toHaveLength(consents);

    // A second focus inside the freshness window reads nothing again.
    focusProfile();
    await act(async () => {});
    expect(getsOf('/notifications/preferences')).toHaveLength(1);
    expect(getsOf('/notifications/consents')).toHaveLength(consents);
  });
});
