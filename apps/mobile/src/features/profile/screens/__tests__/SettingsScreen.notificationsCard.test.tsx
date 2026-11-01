/**
 * Settings: the "Notifications" card's own states, over the real preferences
 * service and the real query cache (only the HTTP client is a fake).
 *
 * - first load: skeleton rows, never a bare spinner;
 * - cached: the rows at once on re-entry, and no second request inside the
 *   freshness window;
 * - failed read: a translated message with Retry, and Retry reads again;
 * - the Profile prefetch and Settings share one request;
 * - a failed master switch write goes back and says so.
 *
 * The phone is `fakeNotificationPhone` on iOS, so the Switch reads `value`.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import React from 'react';
import { ActivityIndicator } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import { LOADING_STATE_DELAY_MS } from '@/hooks/useShowAfterDelay';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

const PREFERENCES_URL = '/notifications/preferences';
const CONSENTS_URL = '/notifications/consents';

const mockGet = jest.fn();
const mockPatch = jest.fn();
const mockPut = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    patch: (...a: unknown[]) => mockPatch(...a),
    put: (...a: unknown[]) => mockPut(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

jest.mock('../../../notifications/services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => Promise.resolve(),
}));

let mockRole = 'consumer';
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: mockRole } } }),
}));

jest.mock('@react-navigation/native', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => effect(), [effect]);
    },
  };
});

const mockShowErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockShowErrorToast(...a),
}));
jest.mock('react-native-restart', () => ({ restart: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { givenPhone } from '@/test-utils/fakeNotificationPhone';

import { usePrefetchNotificationPreferences } from '../../hooks/useNotificationPreferences';
import { SettingsScreen } from '../SettingsScreen';

import type { NotificationPreferences } from '../../services/notificationPreferencesService';

const PREFS: NotificationPreferences = {
  globalPushEnabled: true,
  globalEmailEnabled: false,
  channels: { offers: { push: true, email: false, sms: false } },
};

const reply = (data: unknown) => ({ data: { data } });
const consentReply = reply({ favoriteBack: { status: 'granted', promptEligible: false } });

/** GET answers by URL; `preferences` decides the preferences read. */
let preferences: () => Promise<unknown>;
const preferencesReads = () => mockGet.mock.calls.filter(([url]) => url === PREFERENCES_URL).length;
const consentReads = () => mockGet.mock.calls.filter(([url]) => url === CONSENTS_URL).length;

let client: QueryClient;

function wrapper({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </ThemeProvider>
  );
}

const renderSettings = () =>
  render(<SettingsScreen {...({} as React.ComponentProps<typeof SettingsScreen>)} />, {
    wrapper,
  });

async function settle(check: () => void, tries = 30): Promise<void> {
  for (let i = 0; ; i++) {
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 10));
    });
    try {
      check();
      return;
    } catch (error) {
      if (i >= tries) throw error;
    }
  }
}

const master = () => screen.getByTestId('settings-push-switch');

beforeEach(async () => {
  jest.clearAllMocks();
  mockRole = 'consumer';
  givenPhone({ os: 'ios', state: 'granted' });
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  preferences = () => Promise.resolve(reply(PREFS));
  mockGet.mockImplementation((url: string) =>
    url === PREFERENCES_URL ? preferences() : Promise.resolve(consentReply),
  );
  await i18n.changeLanguage('en');
});
afterEach(() => client.clear());

/** Real time past the DESIGN.md §15.3 window in which a wait shows nothing. */
const pastLoadingDelay = () =>
  act(() => new Promise<void>(resolve => setTimeout(resolve, LOADING_STATE_DELAY_MS + 20)));

describe('first load', () => {
  it('shows nothing for 300 ms, then skeleton rows (not a spinner) until the preferences arrive', async () => {
    let answer!: (v: unknown) => void;
    preferences = () => new Promise(resolve => (answer = resolve));
    renderSettings();

    // Inside the window: the rows hold their place but are not shown or announced.
    expect(screen.queryByTestId('settings-notifications-skeleton')).toBeNull();
    expect(
      screen.getByTestId('settings-notifications-skeleton', { includeHiddenElements: true }),
    ).toBeTruthy();

    await pastLoadingDelay();
    expect(screen.getByTestId('settings-notifications-skeleton')).toBeTruthy();
    expect(screen.queryByTestId('settings-push-switch')).toBeNull();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);

    await act(async () => {
      answer(reply(PREFS));
    });
    await settle(() => expect(master()).toBeTruthy());
    expect(
      screen.queryByTestId('settings-notifications-skeleton', { includeHiddenElements: true }),
    ).toBeNull();
  });

  it('an answer inside 300 ms goes straight to the rows, never showing the skeleton', async () => {
    renderSettings();
    expect(screen.queryByTestId('settings-notifications-skeleton')).toBeNull();
    await settle(() => expect(master()).toBeTruthy());
    await pastLoadingDelay();
    expect(
      screen.queryByTestId('settings-notifications-skeleton', { includeHiddenElements: true }),
    ).toBeNull();
  });

  it('a consumer sees two skeleton rows (push and saved offers), anyone else one', async () => {
    preferences = () => new Promise(() => undefined);
    renderSettings();
    await pastLoadingDelay();
    expect(screen.getAllByTestId('settings-notifications-skeleton-row')).toHaveLength(2);
    screen.unmount();

    mockRole = 'merchant';
    renderSettings();
    await pastLoadingDelay();
    expect(screen.getAllByTestId('settings-notifications-skeleton-row')).toHaveLength(1);
  });
});

describe('cached', () => {
  it('re-entry inside the freshness window renders at once and reads nothing again', async () => {
    renderSettings();
    await settle(() => expect(master()).toBeTruthy());
    expect(preferencesReads()).toBe(1);
    screen.unmount();

    renderSettings();
    expect(screen.queryByTestId('settings-notifications-skeleton')).toBeNull();
    expect((master().props as { value: boolean }).value).toBe(true);
    await settle(() => expect(screen.getByTestId('favorite-back-switch')).toBeTruthy());
    expect(preferencesReads()).toBe(1);
  });
});

describe('failed read', () => {
  it('shows the translated message with Retry, and Retry reads again', async () => {
    preferences = () => Promise.reject(new Error('timeout'));
    renderSettings();

    await settle(() => expect(screen.getByText(en.settings.notificationsLoadFailed)).toBeTruthy());
    expect(screen.queryByTestId('settings-push-switch')).toBeNull();
    expect(screen.queryByTestId('settings-notifications-skeleton')).toBeNull();
    expect(preferencesReads()).toBe(1);

    preferences = () => Promise.resolve(reply(PREFS));
    fireEvent.press(screen.getByTestId('settings-notifications-retry'));

    await settle(() => expect(master()).toBeTruthy());
    expect(preferencesReads()).toBe(2);
    expect(screen.queryByText(en.settings.notificationsLoadFailed)).toBeNull();
  });

  it('in Arabic, the message is the Arabic copy', async () => {
    await i18n.changeLanguage('ar');
    preferences = () => Promise.reject(new Error('timeout'));
    renderSettings();

    await settle(() => expect(screen.getByText(ar.settings.notificationsLoadFailed)).toBeTruthy());
    expect(screen.getByText(ar.common.retry)).toBeTruthy();
  });
});

describe('one request', () => {
  it('the Profile prefetch and Settings share one read of the preferences', async () => {
    const { result } = renderHook(() => usePrefetchNotificationPreferences(), { wrapper });
    act(() => result.current());
    await settle(() => expect(preferencesReads()).toBe(1));

    renderSettings();
    expect(screen.queryByTestId('settings-notifications-skeleton')).toBeNull();
    await settle(() => expect(screen.getByTestId('favorite-back-switch')).toBeTruthy());
    expect(preferencesReads()).toBe(1);
  });

  it('the saved-offers row reads the offers category from that same read, and fetches only the consent', async () => {
    preferences = () =>
      Promise.resolve(
        reply({ ...PREFS, channels: { offers: { push: false, email: false, sms: false } } }),
      );
    renderSettings();
    await settle(() =>
      expect((screen.getByTestId('favorite-back-switch').props as { value: boolean }).value).toBe(
        false,
      ),
    );
    expect(preferencesReads()).toBe(1);
    expect(consentReads()).toBe(1);
  });
});

describe('master switch write', () => {
  it('a failed write goes back and says so, translated', async () => {
    mockPatch.mockRejectedValue(new Error('500'));
    renderSettings();
    await settle(() => expect(master()).toBeTruthy());

    fireEvent(master(), 'valueChange', false);
    await settle(() =>
      expect(mockShowErrorToast).toHaveBeenCalledWith(en.settings.pushUpdateFailed),
    );
    expect((master().props as { value: boolean }).value).toBe(true);
  });

  it('a write that lands keeps the server answer, with no message', async () => {
    mockPatch.mockResolvedValue(reply({ ...PREFS, globalPushEnabled: false }));
    renderSettings();
    await settle(() => expect(master()).toBeTruthy());

    fireEvent(master(), 'valueChange', false);
    await settle(() => expect((master().props as { value: boolean }).value).toBe(false));
    expect(mockPatch).toHaveBeenCalledWith(PREFERENCES_URL, { globalPushEnabled: false });
    expect(mockShowErrorToast).not.toHaveBeenCalled();
  });
});
