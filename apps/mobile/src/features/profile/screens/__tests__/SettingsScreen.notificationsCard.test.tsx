/**
 * Settings: the "Notifications" card's own states, over the real preferences
 * service and the real query cache (only the HTTP client is a fake).
 *
 * - first load: skeleton rows, never a bare spinner;
 * - cached: the rows at once on re-entry, and no second request inside the
 *   freshness window;
 * - failed read: a translated message with Retry, and Retry reads again;
 * - the Profile prefetch and Settings share one request;
 * - a failed master switch write goes back and says so;
 * - offline with nothing cached: the message and Retry, never a skeleton that
 *   cannot end; with the rows cached, the rows;
 * - the skeleton slot stays shown once revealed, when the saved-offers switch
 *   skeleton takes over from the rows skeleton.
 *
 * The phone is `fakeNotificationPhone` on iOS, so the Switch reads `value`.
 */

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen } from '@testing-library/react-native';
import React from 'react';
import { ActivityIndicator, StyleSheet } from 'react-native';
import type { ReactTestInstance } from 'react-test-renderer';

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

/** Shown when neither it nor an ancestor is at opacity 0 or hidden from a screen reader. */
function isShown(element: ReactTestInstance): boolean {
  for (let node: ReactTestInstance | null = element; node !== null; node = node.parent) {
    const props = node.props as {
      style?: Parameters<typeof StyleSheet.flatten>[0];
      accessibilityElementsHidden?: boolean;
    };
    if (StyleSheet.flatten(props.style)?.opacity === 0) return false;
    if (props.accessibilityElementsHidden === true) return false;
  }
  return true;
}

const hidden = { includeHiddenElements: true } as const;

describe('offline: the read pauses until a connection returns', () => {
  afterEach(() => onlineManager.setOnline(true));

  it('nothing cached: the message and Retry, not a skeleton that never ends', async () => {
    onlineManager.setOnline(false);
    renderSettings();

    await settle(() => expect(screen.getByText(en.settings.notificationsLoadFailed)).toBeTruthy());
    expect(screen.getByTestId('settings-notifications-retry')).toBeTruthy();
    expect(screen.queryByTestId('settings-notifications-skeleton', hidden)).toBeNull();
    expect(preferencesReads()).toBe(0);

    // Retry while still offline stays on the message.
    fireEvent.press(screen.getByTestId('settings-notifications-retry'));
    await settle(() => expect(screen.getByText(en.settings.notificationsLoadFailed)).toBeTruthy());

    act(() => onlineManager.setOnline(true));
    await settle(() => expect(master()).toBeTruthy());
    expect(screen.queryByText(en.settings.notificationsLoadFailed)).toBeNull();
  });

  it('rows cached: the rows, not the message', async () => {
    renderSettings();
    await settle(() => expect(screen.getByTestId('favorite-back-switch')).toBeTruthy());
    screen.unmount();

    onlineManager.setOnline(false);
    renderSettings();
    await act(async () => {
      await client.refetchQueries();
    });
    expect(master()).toBeTruthy();
    expect(screen.getByTestId('favorite-back-switch')).toBeTruthy();
    expect(screen.queryByText(en.settings.notificationsLoadFailed)).toBeNull();
  });
});

describe('the skeleton slot, over a wait with two reads (fake clock)', () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => {
    onlineManager.setOnline(true);
    jest.useRealTimers();
  });

  /** The Notifications card's slot: the rows skeleton, then the switch skeleton, then the switch. */
  const slotShown = (): boolean => {
    const skeleton =
      screen.queryByTestId('settings-notifications-skeleton', hidden) ??
      screen.queryByTestId('favorite-back-loading', hidden);
    if (skeleton !== null) return isShown(skeleton);
    return screen.queryByTestId('favorite-back-switch') !== null;
  };

  async function tick(ms: number) {
    await act(async () => {
      jest.advanceTimersByTime(ms);
      await Promise.resolve();
    });
  }

  it.each([400, 200])(
    'preferences at %i ms, consent at 900 ms: shown from 300 ms on, never blank again',
    async preferencesAt => {
      let answerPreferences!: (v: unknown) => void;
      let answerConsent!: (v: unknown) => void;
      preferences = () => new Promise(resolve => (answerPreferences = resolve));
      mockGet.mockImplementation((url: string) =>
        url === PREFERENCES_URL ? preferences() : new Promise(resolve => (answerConsent = resolve)),
      );
      renderSettings();

      const timeline: [number, boolean][] = [];
      for (let at = 0; at <= 1200; at += 50) {
        if (at > 0) await tick(50);
        if (at === preferencesAt) await act(async () => answerPreferences(reply(PREFS)));
        if (at === 900) await act(async () => answerConsent(consentReply));
        // The answer's render, before any later timer: the first frame after a hand-over.
        await tick(0);
        timeline.push([at, slotShown()]);
      }

      const firstShown = timeline.find(([, shown]) => shown)?.[0];
      expect(firstShown).toBe(300);
      expect(timeline.filter(([at, shown]) => at >= 300 && !shown)).toEqual([]);
      expect(screen.getByTestId('favorite-back-switch')).toBeTruthy();
    },
  );

  it('a new wait after the offline message counts its own 300 ms', async () => {
    onlineManager.setOnline(false);
    renderSettings();
    await tick(1000);
    expect(screen.getByText(en.settings.notificationsLoadFailed)).toBeTruthy();

    preferences = () => new Promise(() => undefined);
    await act(async () => onlineManager.setOnline(true));
    await tick(0);
    expect(screen.getByTestId('settings-notifications-skeleton', hidden)).toBeTruthy();
    expect(slotShown()).toBe(false);

    await tick(LOADING_STATE_DELAY_MS);
    expect(slotShown()).toBe(true);
  });
});
