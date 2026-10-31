/**
 * Settings: "Saved offers back in stock". The consent read and answer run
 * over the HTTP client (real service, query, mutation); the phone is
 * `fakeNotificationPhone` (only what react-native-permissions 5.6.2 answers:
 * on Android a check never says `blocked`); focus and resume are driven by
 * hand.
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

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('../../services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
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

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { givenPhone, type FakePhone, type PhoneOptions } from '@/test-utils/fakeNotificationPhone';

import { FavoriteBackSettingRow } from '../FavoriteBackSettingRow';

const mockCheck = checkNotifications as jest.Mock;
let phone: FakePhone;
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
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
  phone = givenPhone({ state: 'granted' });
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
/** The switch's state on either platform (Android's host takes `on` / `enabled`). */
const switchProps = () => {
  const p = theSwitch().props as {
    value?: boolean;
    on?: boolean;
    disabled?: boolean;
    enabled?: boolean;
  };
  return { value: p.value ?? p.on, disabled: p.enabled !== undefined ? !p.enabled : p.disabled };
};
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
      textVersion: 'settings-v1-en',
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

/** Phones that block with no dialog left: only the phone's settings help. */
const BLOCKED: Record<string, PhoneOptions> = {
  'Android 12, notifications off': { api: 31, state: 'refusedForGood' },
  'iOS, refused': { os: 'ios', state: 'refusedForGood' },
};
/** Phones Android can still ask. */
const ASKABLE: Record<string, PhoneOptions> = {
  'Android 14, never asked': { state: 'notAsked' },
  'Android 14, refused once': { state: 'refusedOnce' },
};
const recordBlocked = () => mmkvStorage.setString(PERMISSION_REQUEST_RECORD_KEY, 'blocked');

describe('turning it on while notifications are off for the app', () => {
  beforeEach(() => {
    mockGet.mockResolvedValue(reply('revoked'));
    mockPut.mockResolvedValue(reply('granted'));
  });

  it.each(Object.keys(ASKABLE))('asks Android, then reports the answer (%s)', async label => {
    phone = givenPhone({ ...ASKABLE[label]!, answer: 'allow' });
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));

    fireEvent(theSwitch(), 'valueChange', true);
    await settle(() => expect(mockReport).toHaveBeenCalledTimes(1));
    expect(phone.dialogs).toBe(1);
    await settle(() => expect(osOffNotice()).toBeNull());
  });

  it.each(Object.keys(BLOCKED))(
    'does not ask when the phone blocks (%s): the notice says where',
    async label => {
      phone = givenPhone(BLOCKED[label]!);
      renderRow({ offersPush: false });
      await settle(() => expect(switchProps().value).toBe(false));

      fireEvent(theSwitch(), 'valueChange', true);
      await settle(() => expect(osOffNotice()).toBeTruthy());
      expect(phone.dialogs).toBe(0);
      expect(screen.getByTestId('favorite-back-settings-open')).toBeTruthy();
    },
  );

  it('does not ask when notifications are already allowed', async () => {
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));
    fireEvent(theSwitch(), 'valueChange', true);
    await settle(() => expect(onOffersPushChange).toHaveBeenCalledWith(true));
    await act(async () => undefined);
    expect(phone.dialogs).toBe(0);
    expect(mockReport).not.toHaveBeenCalled();
  });

  it('does not ask when the write failed', async () => {
    phone = givenPhone({ state: 'notAsked' });
    mockPut.mockRejectedValue(new Error('500'));
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));
    fireEvent(theSwitch(), 'valueChange', true);
    await settle(() => expect(mockErrorToast).toHaveBeenCalled());
    expect(phone.dialogs).toBe(0);
  });

  it('turning it off asks nothing', async () => {
    phone = givenPhone({ state: 'notAsked' });
    mockGet.mockResolvedValue(reply('granted'));
    mockPut.mockResolvedValue(reply('revoked'));
    renderRow();
    await settle(() => expect(switchProps().value).toBe(true));
    fireEvent(theSwitch(), 'valueChange', false);
    await settle(() => expect(onOffersPushChange).toHaveBeenCalledWith(false));
    expect(phone.dialogs).toBe(0);
  });
});

describe('notifications off for the app while the consent is granted', () => {
  it.each(Object.keys(BLOCKED))('blocked: the notice and "Open settings" (%s)', async label => {
    phone = givenPhone(BLOCKED[label]!);
    renderRow();
    await settle(() => expect(osOffNotice()).toBeTruthy());
    expect(screen.queryByTestId('favorite-back-settings-allow')).toBeNull();

    fireEvent.press(screen.getByTestId('favorite-back-settings-open'));
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
  });

  it('blocked on Android 14 once a request answered blocked (the check alone says "denied")', async () => {
    recordBlocked();
    phone = givenPhone({ state: 'refusedForGood' });
    renderRow();
    await settle(() => expect(screen.getByTestId('favorite-back-settings-open')).toBeTruthy());
  });

  it.each(Object.keys(ASKABLE))(
    'Android can still ask: "Allow notifications" asks, reports, and the notice leaves (%s)',
    async label => {
      phone = givenPhone({ ...ASKABLE[label]!, answer: 'allow' });
      renderRow();
      await settle(() => expect(osOffNotice()).toBeTruthy());
      expect(screen.queryByTestId('favorite-back-settings-open')).toBeNull();
      expect(screen.getByText(en.favoriteBack.osOff.allow)).toBeTruthy();

      fireEvent.press(screen.getByTestId('favorite-back-settings-allow'));
      await settle(() => expect(osOffNotice()).toBeNull());
      expect(phone.dialogs).toBe(1);
      expect(mockReport).toHaveBeenCalledTimes(1);
      expect(Linking.openSettings).not.toHaveBeenCalled();
    },
  );

  it('a refusal in the repeat dialog turns "Allow notifications" into "Open settings"', async () => {
    phone = givenPhone({ state: 'refusedOnce', answer: 'deny' });
    renderRow();
    await settle(() => expect(screen.getByTestId('favorite-back-settings-allow')).toBeTruthy());

    fireEvent.press(screen.getByTestId('favorite-back-settings-allow'));
    await settle(() => expect(screen.getByTestId('favorite-back-settings-open')).toBeTruthy());
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it('shows no notice on a device without notification permission', async () => {
    phone = givenPhone({ state: 'notAsked', unsupported: true });
    renderRow();
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    await act(async () => undefined);
    expect(osOffNotice()).toBeNull();
  });

  it('shows no notice when the phone allows them', async () => {
    renderRow();
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    expect(osOffNotice()).toBeNull();
  });

  it.each(['unknown', 'revoked'])(
    'shows no notice and reads nothing when consent is %s',
    async s => {
      mockGet.mockResolvedValue(reply(s));
      phone = givenPhone(BLOCKED['Android 12, notifications off']!);
      renderRow();
      await settle(() => expect(theSwitch()).toBeTruthy());
      expect(osOffNotice()).toBeNull();
      expect(mockCheck).not.toHaveBeenCalled();
    },
  );

  it('leaves when the user turns them on in the phone and comes back', async () => {
    phone = givenPhone(BLOCKED['Android 12, notifications off']!);
    renderRow();
    await settle(() => expect(osOffNotice()).toBeTruthy());

    phone.state = 'granted';
    act(() => appStateListeners.forEach(l => l('active')));
    await settle(() => expect(osOffNotice()).toBeNull());
  });

  it('leaves when the user turns the alerts off', async () => {
    phone = givenPhone(BLOCKED['Android 12, notifications off']!);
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

    phone.state = 'refusedOnce';
    act(() => {
      mockFocusEffect?.();
    });
    await settle(() => expect(osOffNotice()).toBeTruthy());
  });
});
