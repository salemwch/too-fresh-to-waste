/**
 * Settings: "Saved offers back in stock". The consent read and answer run
 * over the HTTP client (real service, query, mutation); the phone is
 * react-native-permissions; focus and resume are driven by hand.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AppState, Linking, type AppStateStatus } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

const mockGet = jest.fn();
const mockPut = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...a: unknown[]) => mockGet(...a),
    put: (...a: unknown[]) => mockPut(...a),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

jest.mock('react-native-permissions', () => ({
  checkNotifications: jest.fn(),
  requestNotifications: jest.fn(),
  RESULTS: {
    UNAVAILABLE: 'unavailable',
    BLOCKED: 'blocked',
    DENIED: 'denied',
    GRANTED: 'granted',
    LIMITED: 'limited',
  },
}));

let mockRole: string | undefined = 'consumer';
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: mockRole } } }),
}));

/** Screen focus, driven by the test: each `focus()` runs the registered effect again. */
let mockFocusEffect: (() => void | (() => void)) | null = null;
jest.mock('@react-navigation/native', () => {
  const { useEffect } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      mockFocusEffect = effect;
      useEffect(() => effect(), [effect]);
    },
  };
});

const mockErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockErrorToast(...a),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { checkNotifications } from 'react-native-permissions';

import { FavoriteBackSettingRow } from '../FavoriteBackSettingRow';

const mockCheck = checkNotifications as jest.MockedFunction<typeof checkNotifications>;
const os = (status: string) =>
  ({ status, settings: {} }) as unknown as Awaited<ReturnType<typeof checkNotifications>>;
const reply = (status: string) => ({
  data: { data: { favoriteBack: { status, promptEligible: false } } },
});

let appStateListeners: ((s: AppStateStatus) => void)[] = [];
let client: QueryClient;
const onOffersPushChange = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'consumer';
  mockFocusEffect = null;
  appStateListeners = [];
  mockGet.mockResolvedValue(reply('granted'));
  mockCheck.mockResolvedValue(os('granted'));
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, listener) => {
    appStateListeners.push(listener as (s: AppStateStatus) => void);
    return {
      remove: () => {
        appStateListeners = appStateListeners.filter(l => l !== listener);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
});
afterEach(() => client?.clear());

interface Props {
  pushEnabled?: boolean;
  offersPush?: boolean | undefined;
  busy?: boolean;
}

function renderRow(props: Props = {}) {
  const { pushEnabled = true, busy = false } = props;
  // Not a destructuring default: an explicit `undefined` (a missing key) must stay undefined.
  const offersPush = 'offersPush' in props ? props.offersPush : true;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <FavoriteBackSettingRow
          pushEnabled={pushEnabled}
          offersPush={offersPush}
          busy={busy}
          onOffersPushChange={onOffersPushChange}
        />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

/** Lets reads and writes settle inside act (see FavoriteBackConsentHost.test.tsx). */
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

const theSwitch = () => screen.getByTestId('favorite-back-switch');
const switchProps = () => theSwitch().props as { value: boolean; disabled: boolean };
const osOffNotice = () => screen.queryByText(en.favoriteBack.osOff.body);

describe('who sees it', () => {
  it('a consumer sees the row with its copy', async () => {
    renderRow();
    await settle(() => expect(theSwitch()).toBeTruthy());
    expect(screen.getByText(en.settings.favoriteBackTitle)).toBeTruthy();
    expect(screen.getByText(en.settings.favoriteBackDescription)).toBeTruthy();
  });

  it.each(['driver', 'merchant', 'admin', undefined])(
    'a %s has no row and reads no consent',
    async role => {
      mockRole = role;
      renderRow();
      await act(async () => undefined);
      expect(screen.queryByText(en.settings.favoriteBackTitle)).toBeNull();
      expect(mockGet).not.toHaveBeenCalled();
    },
  );
});

describe('on or off', () => {
  it.each([
    // consent, offers category, master switch -> shown on, disabled
    ['granted', true, true, true, false],
    ['granted', undefined, true, true, false], // a missing key is not `false`
    ['granted', false, true, false, false],
    ['unknown', true, true, false, false],
    ['revoked', true, true, false, false],
    ['revoked', false, true, false, false],
    ['granted', true, false, false, true], // master off: disabled, shown off
    ['unknown', undefined, false, false, true],
  ] as const)(
    'consent %s, category %s, master %s -> on %s, disabled %s',
    async (status, offersPush, pushEnabled, on, disabled) => {
      mockGet.mockResolvedValue(reply(status));
      renderRow({ offersPush, pushEnabled });
      await settle(() => expect(theSwitch()).toBeTruthy());
      expect(switchProps().value).toBe(on);
      expect(switchProps().disabled).toBe(disabled);
    },
  );

  it('is disabled while another Settings write is in flight', async () => {
    renderRow({ busy: true });
    await settle(() => expect(switchProps().disabled).toBe(true));
  });
});

describe('the consent read', () => {
  it('shows a spinner, not a switch, while loading', () => {
    mockGet.mockReturnValue(new Promise(() => undefined));
    renderRow();
    expect(screen.getByTestId('favorite-back-loading')).toBeTruthy();
    expect(screen.queryByTestId('favorite-back-switch')).toBeNull();
  });

  it('shows Retry, not a switch, when the read fails, and the switch once it works', async () => {
    mockGet.mockRejectedValueOnce(new Error('500'));
    renderRow();
    await settle(() => expect(screen.getByTestId('favorite-back-retry')).toBeTruthy());
    expect(screen.queryByTestId('favorite-back-switch')).toBeNull();

    fireEvent.press(screen.getByTestId('favorite-back-retry'));
    await settle(() => expect(switchProps().value).toBe(true));
  });
});

describe('toggling', () => {
  it('turning it on records granted from Settings and mirrors the category', async () => {
    mockGet.mockResolvedValue(reply('revoked'));
    mockPut.mockResolvedValue(reply('granted'));
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));

    fireEvent(theSwitch(), 'valueChange', true);
    expect(switchProps().value).toBe(true); // at once

    await settle(() => expect(onOffersPushChange).toHaveBeenCalledWith(true));
    expect(mockPut).toHaveBeenCalledWith('/notifications/consents/favorite-back', {
      decision: 'granted',
      source: 'settings',
      textVersion: 'settings-v1',
    });
  });

  it('turning it off records revoked', async () => {
    mockPut.mockResolvedValue(reply('revoked'));
    renderRow();
    await settle(() => expect(switchProps().value).toBe(true));

    fireEvent(theSwitch(), 'valueChange', false);
    await settle(() => expect(onOffersPushChange).toHaveBeenCalledWith(false));
    expect(mockPut.mock.calls[0]?.[1]).toEqual(
      expect.objectContaining({ decision: 'revoked', source: 'settings' }),
    );
    await settle(() => expect(switchProps().value).toBe(false));
  });

  it('goes back with a translated toast when the write fails', async () => {
    mockGet.mockResolvedValue(reply('revoked'));
    mockPut.mockRejectedValue(new Error('500'));
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));

    fireEvent(theSwitch(), 'valueChange', true);
    expect(switchProps().value).toBe(true);

    await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(en.favoriteBack.answerFailed));
    await settle(() => expect(switchProps().value).toBe(false));
    expect(onOffersPushChange).not.toHaveBeenCalled();
  });
});

describe('the phone blocks notifications while the consent is granted', () => {
  it.each(['blocked', 'denied', 'unavailable'])(
    'shows the notice and "Open settings" (%s)',
    async status => {
      mockCheck.mockResolvedValue(os(status));
      renderRow();
      await settle(() => expect(osOffNotice()).toBeTruthy());

      fireEvent.press(screen.getByTestId('favorite-back-settings-open'));
      expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    },
  );

  it('shows no notice when the phone allows them', async () => {
    renderRow();
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    expect(osOffNotice()).toBeNull();
  });

  it.each(['unknown', 'revoked'])(
    'shows no notice and reads nothing when consent is %s',
    async s => {
      mockGet.mockResolvedValue(reply(s));
      mockCheck.mockResolvedValue(os('blocked'));
      renderRow();
      await settle(() => expect(theSwitch()).toBeTruthy());
      expect(osOffNotice()).toBeNull();
      expect(mockCheck).not.toHaveBeenCalled();
    },
  );

  it('leaves when the user turns them on in the phone and comes back', async () => {
    mockCheck.mockResolvedValue(os('blocked'));
    renderRow();
    await settle(() => expect(osOffNotice()).toBeTruthy());

    mockCheck.mockResolvedValue(os('granted'));
    act(() => appStateListeners.forEach(l => l('active')));
    await settle(() => expect(osOffNotice()).toBeNull());
  });

  it('leaves when the user turns the alerts off', async () => {
    mockCheck.mockResolvedValue(os('blocked'));
    mockPut.mockResolvedValue(reply('revoked'));
    renderRow();
    await settle(() => expect(osOffNotice()).toBeTruthy());

    fireEvent(theSwitch(), 'valueChange', false);
    await settle(() => expect(osOffNotice()).toBeNull());
  });

  it('does not re-read on leaving the app', async () => {
    renderRow();
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    const reads = mockCheck.mock.calls.length;

    act(() => appStateListeners.forEach(l => l('background')));
    await act(async () => undefined);
    expect(mockCheck).toHaveBeenCalledTimes(reads);
  });

  it('appears when they were turned off while away, on screen focus', async () => {
    renderRow();
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    expect(osOffNotice()).toBeNull();

    mockCheck.mockResolvedValue(os('blocked'));
    act(() => {
      mockFocusEffect?.();
    });
    await settle(() => expect(osOffNotice()).toBeTruthy());
  });
});
