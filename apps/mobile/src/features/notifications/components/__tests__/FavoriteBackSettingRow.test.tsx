/**
 * Settings: "Saved offers back in stock". The consent read and answer run
 * over the HTTP client (real service, query, mutation); the phone is
 * `fakeNotificationPhone` (only what react-native-permissions 5.6.2 answers:
 * on Android a check never says `blocked`), with the app's NotificationChannels
 * module behind the real wrapper; focus and resume are driven by hand.
 */

import {
  QueryClient,
  QueryClientProvider,
  focusManager,
  notifyManager,
  onlineManager,
} from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { ActivityIndicator, AppState, Linking, type AppStateStatus } from 'react-native';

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

jest.mock('@/native/NotificationChannels', () =>
  jest.requireActual('@/test-utils/fakeNotificationPhone').channelsWrapper(),
);

jest.mock('@react-native-community/netinfo', () => ({
  addEventListener: jest.fn(() => jest.fn()),
}));

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('../../services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

let mockRole: string | undefined = 'consumer';
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: mockRole } } }),
}));

/** Screen focus, driven by the test: each `focus()` runs every registered effect again. */
const mockFocusEffects = new Map<object, () => void | (() => void)>();
jest.mock('@react-navigation/native', () => {
  const { useEffect, useRef } = jest.requireActual<typeof import('react')>('react');
  return {
    useFocusEffect: (effect: () => void | (() => void)) => {
      const site = useRef({}).current;
      mockFocusEffects.set(site, effect);
      useEffect(() => effect(), [effect]);
    },
  };
});
const focus = () => mockFocusEffects.forEach(effect => effect());

const mockErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockErrorToast(...a),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { checkNotifications } from 'react-native-permissions';

import { NotificationAndroidChannel } from '@foodwaste/shared';

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { LOADING_STATE_DELAY_MS } from '@/hooks/useShowAfterDelay';
import { Freshness } from '@/lib/react-query/freshness';
import { initializePlatformManagers } from '@/lib/react-query/platformSetup';
import { mmkvStorage } from '@/storage/mmkv';
import {
  channelsModule,
  givenPhone,
  type FakePhone,
  type PhoneOptions,
} from '@/test-utils/fakeNotificationPhone';

import { FavoriteBackSettingRow } from '../FavoriteBackSettingRow';

/*
 * Query results reach the row at once instead of on TanStack's setTimeout(0)
 * batch, so a read that lands just after a test's last act (the channel read
 * follows the permission read) renders inside it, not after it.
 */
notifyManager.setScheduler(callback => callback());

const mockCheck = checkNotifications as jest.Mock;
const mockGetChannelState = channelsModule.getChannelState as jest.Mock;
const mockOpenChannelSettings = channelsModule.openChannelSettings as jest.Mock;
let phone: FakePhone;
const reply = (status: string) => ({
  data: { data: { favoriteBack: { status, promptEligible: false } } },
});

/** A PUT the test answers when it chooses. */
interface Deferred {
  promise: Promise<unknown>;
  resolve: (value: unknown) => void;
  reject: (error: Error) => void;
}
function deferred(): Deferred {
  let resolve!: Deferred['resolve'];
  let reject!: Deferred['reject'];
  const promise = new Promise<unknown>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let appStateListeners: ((s: AppStateStatus) => void)[] = [];
let client: QueryClient;
const onOffersPushChange = jest.fn();

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'consumer';
  mockFocusEffects.clear();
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
  it('shows nothing for 300 ms, then a switch skeleton (no spinner, no switch) while loading', async () => {
    mockGet.mockReturnValue(new Promise(() => undefined));
    renderRow();
    expect(screen.queryByTestId('favorite-back-loading')).toBeNull();
    expect(
      screen.getByTestId('favorite-back-loading', { includeHiddenElements: true }),
    ).toBeTruthy();

    await act(() => new Promise<void>(resolve => setTimeout(resolve, LOADING_STATE_DELAY_MS + 20)));
    expect(screen.getByTestId('favorite-back-loading')).toBeTruthy();
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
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

  describe('offline (the read pauses until a connection returns)', () => {
    afterEach(() => onlineManager.setOnline(true));

    it('nothing known: Retry, not a skeleton that never ends; the switch once back online', async () => {
      onlineManager.setOnline(false);
      renderRow();
      await settle(() => expect(screen.getByTestId('favorite-back-retry')).toBeTruthy());
      expect(
        screen.queryByTestId('favorite-back-loading', { includeHiddenElements: true }),
      ).toBeNull();
      expect(mockGet).not.toHaveBeenCalled();

      act(() => onlineManager.setOnline(true));
      await settle(() => expect(switchProps().value).toBe(true));
    });

    it('a consent already known stays on screen', async () => {
      renderRow();
      await settle(() => expect(switchProps().value).toBe(true));
      act(() => onlineManager.setOnline(false));
      await act(async () => {
        await client.refetchQueries();
      });
      expect(switchProps().value).toBe(true);
      expect(screen.queryByTestId('favorite-back-retry')).toBeNull();
    });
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

  /*
   * One tap at a time (the Heroes Wall pattern): a second tap while the PUT
   * is in flight could land its rollback over the first one's answer.
   */
  it.each([
    ['lands', (a: Deferred) => a.resolve(reply('granted'))],
    ['fails', (a: Deferred) => a.reject(new Error('500'))],
  ] as const)(
    'is disabled while the answer is saving, and enabled again once it %s',
    async (_l, settleAnswer) => {
      mockGet.mockResolvedValue(reply('revoked'));
      const answer = deferred();
      mockPut.mockReturnValue(answer.promise);
      renderRow({ offersPush: false });
      await settle(() => expect(switchProps().disabled).toBe(false));

      fireEvent(theSwitch(), 'valueChange', true);
      await settle(() => expect(mockPut).toHaveBeenCalledTimes(1));
      expect(switchProps().disabled).toBe(true);

      await act(async () => settleAnswer(answer));
      await settle(() => expect(switchProps().disabled).toBe(false));
    },
  );

  it.each([
    ['lands', (a: Deferred) => a.resolve(reply('revoked'))],
    ['fails', (a: Deferred) => a.reject(new Error('500'))],
  ] as const)(
    'an answer that %s after the row has gone tells nobody (no toast, no mirror)',
    async (_l, settleAnswer) => {
      const answer = deferred();
      mockPut.mockReturnValue(answer.promise);
      const { unmount } = renderRow();
      await settle(() => expect(switchProps().value).toBe(true));

      fireEvent(theSwitch(), 'valueChange', false);
      await settle(() => expect(mockPut).toHaveBeenCalledTimes(1));
      unmount();
      await act(async () => settleAnswer(answer));
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      expect(mockErrorToast).not.toHaveBeenCalled();
      expect(onOffersPushChange).not.toHaveBeenCalled();
    },
  );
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

  it.each(Object.keys(ASKABLE))(
    'asks at once, beside the save, not after the network answers (%s)',
    async label => {
      phone = givenPhone({ ...ASKABLE[label]!, answer: 'allow' });
      const answer = deferred();
      mockPut.mockReturnValue(answer.promise);
      renderRow({ offersPush: false });
      await settle(() => expect(switchProps().value).toBe(false));

      fireEvent(theSwitch(), 'valueChange', true);
      await settle(() => expect(phone.dialogs).toBe(1));
      await settle(() => expect(mockReport).toHaveBeenCalledTimes(1));
      expect(onOffersPushChange).not.toHaveBeenCalled(); // the PUT is still out

      await act(async () => answer.resolve(reply('granted')));
      await settle(() => expect(onOffersPushChange).toHaveBeenCalledWith(true));
      expect(phone.dialogs).toBe(1);
    },
  );

  it('a failed save still asked; the toast comes once, after the dialog has closed', async () => {
    phone = givenPhone({ state: 'notAsked', answer: 'allow' });
    phone.holdDialog = true;
    mockPut.mockRejectedValue(new Error('500'));
    renderRow({ offersPush: false });
    await settle(() => expect(switchProps().value).toBe(false));

    fireEvent(theSwitch(), 'valueChange', true);
    await settle(() => expect(mockPut).toHaveBeenCalledTimes(1));
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    // The PUT has failed; the dialog is still open: no toast under it.
    expect(mockErrorToast).not.toHaveBeenCalled();

    await act(async () => phone.closeDialog());
    await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(en.favoriteBack.answerFailed));
    await settle(() => expect(switchProps().value).toBe(false));
    expect(mockErrorToast).toHaveBeenCalledTimes(1);
    expect(phone.dialogs).toBe(1);
    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(onOffersPushChange).not.toHaveBeenCalled();
  });

  it.each([
    ['Android can still ask', { state: 'notAsked' }],
    ['the phone blocks', { os: 'ios', state: 'refusedForGood' }],
  ] as [string, PhoneOptions][])(
    'no notice while the answer is saving: the consent is not saved yet (%s)',
    async (_l, options) => {
      phone = givenPhone({ ...options, answer: 'deny' });
      phone.holdDialog = true;
      const answer = deferred();
      mockPut.mockReturnValue(answer.promise);
      renderRow({ offersPush: false });
      await settle(() => expect(switchProps().value).toBe(false));
      const readsBefore = mockCheck.mock.calls.length;

      fireEvent(theSwitch(), 'valueChange', true);
      // The cached consent turns granted at once, so the row reads the permission now.
      await settle(() => expect(mockCheck.mock.calls.length).toBeGreaterThan(readsBefore + 1));
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      expect(osOffNotice()).toBeNull();
      expect(screen.queryByTestId('favorite-back-settings-allow')).toBeNull();
      expect(screen.queryByTestId('favorite-back-settings-open')).toBeNull();

      await act(async () => {
        phone.closeDialog();
        answer.resolve(reply('granted'));
      });
      await settle(() => expect(osOffNotice()).toBeTruthy());
    },
  );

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
    act(() => focus());
    await settle(() => expect(osOffNotice()).toBeTruthy());
  });
});

describe('the Offers channel turned off on the phone (Android, notifications allowed)', () => {
  const channelNotice = () => screen.queryByText(en.favoriteBack.channelOff.body);
  const channelReads = () => mockGetChannelState.mock.calls.length;
  /** Lets the row's reads settle when nothing on screen is expected to change. */
  const quiet = async () => {
    await settle(() => expect(mockCheck).toHaveBeenCalled());
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });
  };

  it.each([
    ['turned off', { importance: 'none' }],
    ['its group blocked (API 28+)', { importance: 'default', groupBlocked: true }],
  ] as const)(
    '%s: the notice, its reason and "Open phone settings"; the switch stays on',
    async (_l, channel) => {
      phone = givenPhone({ state: 'granted', offersChannel: channel });
      renderRow();
      await settle(() => expect(channelNotice()).toBeTruthy());
      expect(screen.getByText(en.favoriteBack.channelOff.hint)).toBeTruthy();
      expect(screen.getByText(en.favoriteBack.channelOff.openSettings)).toBeTruthy();
      expect(osOffNotice()).toBeNull();
      expect(switchProps().value).toBe(true);
      expect(mockPut).not.toHaveBeenCalled();
    },
  );

  it.each([
    ['as the app made it', { state: 'granted' }],
    ['importance LOW (still shown)', { state: 'granted', offersChannel: { importance: 'low' } }],
    ['importance MIN (still shown)', { state: 'granted', offersChannel: { importance: 'min' } }],
    ['missing (cannot tell)', { state: 'granted', offersChannel: 'missing' }],
    ['Android 7.1, no channels', { api: 25, state: 'granted' }],
  ] as [string, PhoneOptions][])('%s: no notice', async (_l, options) => {
    phone = givenPhone(options);
    renderRow();
    await settle(() => expect(channelReads()).toBeGreaterThan(0));
    await quiet();
    expect(channelNotice()).toBeNull();
  });

  it('opens the channel page, asks no permission and changes nothing', async () => {
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    renderRow();
    await settle(() => expect(channelNotice()).toBeTruthy());

    fireEvent.press(screen.getByTestId('favorite-back-channel-open'));
    await settle(() =>
      expect(channelsModule.openChannelSettings).toHaveBeenCalledWith(
        NotificationAndroidChannel.OFFERS,
      ),
    );
    expect(Linking.openSettings).not.toHaveBeenCalled();
    expect(phone.dialogs).toBe(0);
    expect(mockPut).not.toHaveBeenCalled();
  });

  it('leaves after the user turns the channel back on and returns: one read per resume', async () => {
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    renderRow();
    await settle(() => expect(channelNotice()).toBeTruthy());
    const before = channelReads();

    phone.offersChannel = { importance: 'default' };
    act(() => appStateListeners.forEach(l => l('active')));
    await settle(() => expect(channelNotice()).toBeNull());
    expect(channelReads()).toBe(before + 1);
  });

  it('a resume while a read is still running joins it instead of reading again', async () => {
    renderRow();
    await quiet();
    const before = channelReads();
    let answer!: (reading: { state: string }) => void;
    mockGetChannelState.mockImplementationOnce(() => new Promise(resolve => (answer = resolve)));

    act(() => appStateListeners.forEach(l => l('active')));
    act(() => appStateListeners.forEach(l => l('active')));
    await act(async () => answer({ state: 'enabled' }));
    await quiet();
    expect(channelReads()).toBe(before + 1);
  });

  it('does not re-read the channel on leaving the app', async () => {
    renderRow();
    await settle(() => expect(channelReads()).toBeGreaterThan(0));
    const before = channelReads();
    act(() => appStateListeners.forEach(l => l('background')));
    await act(async () => undefined);
    expect(channelReads()).toBe(before);
  });

  it('appears when the channel was turned off while away, on screen focus', async () => {
    renderRow();
    await settle(() => expect(channelReads()).toBeGreaterThan(0));
    await quiet();
    expect(channelNotice()).toBeNull();

    phone.offersChannel = { importance: 'none' };
    act(() => focus());
    await settle(() => expect(channelNotice()).toBeTruthy());
  });

  it('reads once when the screen opens (the first focus is the mount)', async () => {
    renderRow();
    await quiet();
    expect(channelReads()).toBe(1);
  });

  it('a reading that says the whole app is off never shows it (the permission read can lag behind it on resume)', async () => {
    // The permission read still says allowed; the channel read already sees the app-wide block.
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    mockGetChannelState.mockResolvedValueOnce({
      state: 'disabled',
      reason: 'channel',
      appEnabled: false,
    });
    renderRow();
    await settle(() => expect(channelReads()).toBeGreaterThan(0));
    await quiet();
    expect(channelNotice()).toBeNull();
    expect(osOffNotice()).toBeNull();
  });

  it.each([
    ['answers false', () => mockOpenChannelSettings.mockResolvedValueOnce(false)],
    [
      'throws (an OEM page refused the caller)',
      () => mockOpenChannelSettings.mockRejectedValueOnce(new Error('SecurityException')),
    ],
  ])("falls back to the app's settings when the module %s", async (_l, given) => {
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    given();
    renderRow();
    await settle(() => expect(channelNotice()).toBeTruthy());

    fireEvent.press(screen.getByTestId('favorite-back-channel-open'));
    await settle(() => expect(Linking.openSettings).toHaveBeenCalledTimes(1));
  });

  describe('with TanStack focus wired to AppState, as the app does (platformSetup.ts)', () => {
    let cleanupManagers: () => void;
    let clock: jest.SpyInstance<number, []> | undefined;
    beforeEach(() => {
      cleanupManagers = initializePlatformManagers();
    });
    afterEach(() => {
      clock?.mockRestore();
      clock = undefined;
      cleanupManagers();
      focusManager.setFocused(undefined);
    });

    it('one native read per resume, also when the last reading has gone stale', async () => {
      phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
      renderRow();
      await settle(() => expect(channelNotice()).toBeTruthy());
      await quiet();
      const before = channelReads();

      act(() => appStateListeners.forEach(l => l('background')));
      const later = Date.now() + Freshness.SHORT + 1;
      clock = jest.spyOn(Date, 'now').mockReturnValue(later);
      phone.offersChannel = { importance: 'default' };
      act(() => appStateListeners.forEach(l => l('active')));
      await settle(() => expect(channelNotice()).toBeNull());
      await quiet();
      expect(channelReads()).toBe(before + 1);
    });
  });

  it('a failed read shows no notice', async () => {
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    mockGetChannelState.mockRejectedValueOnce(new Error('native'));
    renderRow();
    await settle(() => expect(channelReads()).toBe(1));
    await quiet();
    expect(channelNotice()).toBeNull();
  });

  it('notifications off for the whole app: the app notice only, the channel unread', async () => {
    phone = givenPhone({ api: 31, state: 'refusedForGood', offersChannel: { importance: 'none' } });
    renderRow();
    await settle(() => expect(osOffNotice()).toBeTruthy());
    await quiet();
    expect(channelNotice()).toBeNull();
    expect(channelReads()).toBe(0);
  });

  it('iOS: nothing read, nothing shown', async () => {
    phone = givenPhone({ os: 'ios', state: 'granted' });
    renderRow();
    await quiet();
    expect(channelReads()).toBe(0);
    expect(channelNotice()).toBeNull();
  });

  it.each([
    ['the consent is revoked', reply('revoked'), { pushEnabled: true, offersPush: true }],
    ['the offers category is off', reply('granted'), { pushEnabled: true, offersPush: false }],
    ['the master switch is off', reply('granted'), { pushEnabled: false, offersPush: true }],
  ] as const)('no notice when %s (the switch is off)', async (_l, consent, props) => {
    phone = givenPhone({ state: 'granted', offersChannel: { importance: 'none' } });
    mockGet.mockResolvedValue(consent);
    renderRow(props);
    await settle(() => expect(theSwitch()).toBeTruthy());
    await act(async () => {
      await new Promise(resolve => setTimeout(resolve, 30));
    });
    expect(switchProps().value).toBe(false);
    expect(channelNotice()).toBeNull();
  });
});
