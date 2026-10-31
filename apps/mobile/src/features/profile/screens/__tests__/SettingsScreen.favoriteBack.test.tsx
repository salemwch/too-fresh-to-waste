/**
 * Settings with the real "Saved offers back in stock" row: what Settings
 * passes it (the offers category, the master switch, a write in flight) and
 * what it does with the row's answer (mirrors the category). The row's own
 * states are in FavoriteBackSettingRow.test.tsx; here the seam is Settings.
 * The consent runs over the HTTP client; the preferences service and the
 * phone (`fakeNotificationPhone`, iOS so the Switch reads `value`) are fakes.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

const mockGetPreferences = jest.fn();
const mockUpdatePreferences = jest.fn();
jest.mock('../../services/notificationPreferencesService', () => ({
  notificationPreferencesService: {
    getPreferences: () => mockGetPreferences(),
    updatePreferences: (...a: unknown[]) => mockUpdatePreferences(...a),
  },
}));

const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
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

jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));

jest.mock('@react-navigation/native', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      useEffect(() => effect(), [effect]);
    },
  };
});

jest.mock('@/utils/runWhenIdle', () => ({
  runWhenIdle: (task: () => void) => {
    task();
    return () => undefined;
  },
}));

jest.mock('@/utils/toast', () => ({ showErrorToast: jest.fn() }));
jest.mock('react-native-restart', () => ({ restart: jest.fn() }));
jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { givenPhone } from '@/test-utils/fakeNotificationPhone';

import { SettingsScreen } from '../SettingsScreen';

import type { NotificationPreferences } from '../../services/notificationPreferencesService';

const consentReply = (status: string) => ({
  data: { data: { favoriteBack: { status, promptEligible: false } } },
});

const prefs = (
  offers: NotificationPreferences['channels']['offers'],
  globalPushEnabled = true,
): NotificationPreferences => ({
  globalPushEnabled,
  globalEmailEnabled: false,
  channels: offers === undefined ? {} : { offers },
});

let client: QueryClient;

function renderSettings() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <SettingsScreen {...({} as React.ComponentProps<typeof SettingsScreen>)} />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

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

const alerts = () =>
  screen.getByTestId('favorite-back-switch').props as { value: boolean; disabled: boolean };
const master = () => screen.getByTestId('settings-push-switch');

beforeEach(() => {
  jest.clearAllMocks();
  givenPhone({ os: 'ios', state: 'granted' });
  mockGet.mockResolvedValue(consentReply('granted'));
});
afterEach(() => client?.clear());

describe('what Settings passes the row', () => {
  it.each([
    ['on', { push: true, email: false, sms: false }, true],
    ['off', { push: false, email: false, sms: false }, false],
    ['missing (not off)', undefined, true],
  ] as const)('the offers category %s', async (_label, offers, on) => {
    mockGetPreferences.mockResolvedValue(prefs(offers));
    renderSettings();
    await settle(() => expect(alerts().value).toBe(on));
  });

  it('the master switch off: the row is off and disabled', async () => {
    mockGetPreferences.mockResolvedValue(prefs({ push: true, email: false, sms: false }, false));
    renderSettings();
    await settle(() => expect(alerts().disabled).toBe(true));
    expect(alerts().value).toBe(false);
  });

  it('a master switch write in flight: the row waits', async () => {
    mockGetPreferences.mockResolvedValue(prefs({ push: true, email: false, sms: false }));
    mockUpdatePreferences.mockReturnValue(new Promise(() => undefined));
    renderSettings();
    await settle(() => expect(alerts().disabled).toBe(false));

    fireEvent(master(), 'valueChange', true);
    await settle(() => expect(alerts().disabled).toBe(true));
  });
});

describe("what Settings does with the row's answer", () => {
  it('mirrors the category the server set: turned on, it stays on', async () => {
    mockGet.mockResolvedValue(consentReply('revoked'));
    mockPut.mockResolvedValue(consentReply('granted'));
    mockGetPreferences.mockResolvedValue(prefs({ push: false, email: false, sms: false }));
    renderSettings();
    await settle(() => expect(alerts().value).toBe(false));

    fireEvent(screen.getByTestId('favorite-back-switch'), 'valueChange', true);
    await settle(() => expect(mockPut).toHaveBeenCalled());
    // After the row lets go of the value it chose, it reads Settings' mirror.
    await settle(() => expect(alerts().value).toBe(true));
    await act(async () => undefined);
    expect(alerts().value).toBe(true);
  });

  it('a failed master switch write rolls back only the master switch, not the mirrored category', async () => {
    mockGet.mockResolvedValue(consentReply('revoked'));
    mockGetPreferences.mockResolvedValue(prefs({ push: false, email: false, sms: false }));
    renderSettings();
    await settle(() => expect(alerts().value).toBe(false));

    // The alerts answer is in flight while the master switch is written.
    let grant!: (v: unknown) => void;
    mockPut.mockReturnValueOnce(new Promise(resolve => (grant = resolve)));
    fireEvent(screen.getByTestId('favorite-back-switch'), 'valueChange', true);
    let failMaster!: (e: Error) => void;
    mockUpdatePreferences.mockReturnValueOnce(new Promise((_r, reject) => (failMaster = reject)));
    fireEvent(master(), 'valueChange', false);

    await act(async () => {
      grant(consentReply('granted'));
    });
    await act(async () => {
      failMaster(new Error('500'));
    });

    await settle(() => expect((master().props as { value: boolean }).value).toBe(true));
    await settle(() => expect(alerts().value).toBe(true));
  });
});
