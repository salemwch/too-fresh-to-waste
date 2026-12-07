/**
 * The first-save consent sheet, end to end from the save signal: the real
 * host, sheet, consent query and mutation run over the HTTP client; the phone
 * is `fakeNotificationPhone`, which answers only what react-native-permissions
 * 5.6.2 answers (on Android a check never says `blocked`).
 *
 * Owner decisions pinned here (PLAN.md, 2026-10-31): shown only when the
 * server says `promptEligible`; "Not now" and every dismissal are `not_now`;
 * "Don't allow" in Android's dialog just closes; the "Open settings" face only
 * when the phone was already blocking before "Yes"; "Next, your phone will
 * ask" only when Android's dialog will follow.
 */

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AccessibilityInfo, ActivityIndicator, Linking, Modal } from 'react-native';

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

let mockRole: string | undefined = 'consumer';
jest.mock('@/hooks/redux', () => ({
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: mockRole } } }),
}));

const mockErrorToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showErrorToast: (...a: unknown[]) => mockErrorToast(...a),
  ToastHost: () => null,
}));

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('../../services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

import { checkNotifications, requestNotifications } from 'react-native-permissions';

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { NotificationAndroidChannel } from '@foodwaste/shared';

import {
  channelsModule,
  givenPhone,
  type FakePhone,
  type PhoneOptions,
} from '@/test-utils/fakeNotificationPhone';

import { favoriteBackPrompt, type FocusReturn } from '../../services/favoriteBackPrompt';
import { FavoriteBackConsentHost } from '../FavoriteBackConsentHost';
import { FavoriteBackSheet, isSwipeDismiss } from '../FavoriteBackSheet';

const mockCheck = checkNotifications as jest.Mock;
const mockRequest = requestNotifications as jest.Mock;
const mockGetChannelState = channelsModule.getChannelState as jest.Mock;
const mockOpenChannelSettings = channelsModule.openChannelSettings as jest.Mock;

const copy = en.favoriteBack;
const consentReply = (status: string, promptEligible: boolean) => ({
  data: { data: { favoriteBack: { status, promptEligible } } },
});

let client: QueryClient;

function renderHost() {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <ThemeProvider defaultTheme='light'>
      <QueryClientProvider client={client}>
        <FavoriteBackConsentHost />
      </QueryClientProvider>
    </ThemeProvider>,
  );
}

/** An offer saved online, as useFavoriteToggle signals it. */
const save = (returnFocus?: FocusReturn) =>
  act(() => {
    favoriteBackPrompt.request(returnFocus);
  });

/** Phones Android can still show its dialog on. */
const ASKABLE: Record<string, PhoneOptions> = {
  'Android 14, never asked': { state: 'notAsked' },
  'Android 14, refused once': { state: 'refusedOnce' },
  'iOS, not decided': { os: 'ios', state: 'notAsked' },
};

/** Phones that block without a dialog, known before "Yes". */
const KNOWN_BLOCKED: Record<string, PhoneOptions> = {
  'Android 12, notifications off': { api: 31, state: 'refusedForGood' },
  'iOS, refused': { os: 'ios', state: 'refusedForGood' },
};

let phone: FakePhone;

async function openSheet(options: PhoneOptions = { state: 'notAsked' }) {
  phone = givenPhone(options);
  renderHost();
  save();
  await screen.findByText(copy.sheet.title);
}

/** Android 14, refused for good, and this app recorded it (a request answered blocked). */
function recordBlocked(): void {
  mmkvStorage.setString(PERMISSION_REQUEST_RECORD_KEY, 'blocked');
}

/**
 * Lets the answer's promise chain run (mutation, permission read, state) in
 * act, then checks. RNTL's waitFor polled only twice here before timing out:
 * the chain's state updates land outside its act.
 */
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

/**
 * The scrim sits beside the sheet, which is `accessibilityViewIsModal`: a screen
 * reader cannot reach it (Back and "Not now" are its ways out), so RNTL hides it.
 */
const scrim = () => screen.getByTestId('favorite-back-scrim', { includeHiddenElements: true });

const putBodies = () => mockPut.mock.calls.map(call => call[1] as Record<string, unknown>);

beforeEach(() => {
  jest.clearAllMocks();
  mockRole = 'consumer';
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
  givenPhone({ state: 'notAsked' });
  mockGet.mockResolvedValue(consentReply('unknown', true));
  mockPut.mockResolvedValue(consentReply('granted', false));
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});
afterEach(() => {
  client?.clear();
  onlineManager.setOnline(true);
});

describe('when the sheet opens', () => {
  it('reads nothing until an offer is saved', () => {
    renderHost();
    expect(mockGet).not.toHaveBeenCalled();
    expect(screen.queryByText(copy.sheet.title)).toBeNull();
  });

  it('opens after a save when the server says it may ask', async () => {
    await openSheet();
    expect(mockGet).toHaveBeenCalledTimes(1);
    expect(screen.getByText(copy.sheet.promisePrice)).toBeTruthy();
    expect(screen.getByText(copy.sheet.promiseFew)).toBeTruthy();
    expect(screen.getByText(copy.sheet.promiseNight)).toBeTruthy();
    expect(screen.getByText(copy.sheet.settingsNote)).toBeTruthy();
  });

  it.each([
    ['unknown, snoozed', 'unknown', false],
    ['granted', 'granted', false],
    ['revoked', 'revoked', false],
  ])('stays closed when not eligible (%s)', async (_label, status, eligible) => {
    mockGet.mockResolvedValue(consentReply(status, eligible));
    renderHost();
    save();
    await settle(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText(copy.sheet.title)).toBeNull();
  });

  it('stays closed when the consent read fails: no prompt rather than a wrong one', async () => {
    mockGet.mockRejectedValue(new Error('500'));
    renderHost();
    save();
    await settle(() => expect(mockGet).toHaveBeenCalled());
    await act(async () => undefined);
    expect(screen.queryByText(copy.sheet.title)).toBeNull();
  });

  it('is not shown a second time in the same sign-in', async () => {
    await openSheet();
    // The "not now" does not land, so the server still says eligible.
    mockPut.mockRejectedValueOnce(new Error('offline'));
    fireEvent.press(screen.getByTestId('favorite-back-not-now'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());

    save();
    await act(async () => undefined);
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockGet).toHaveBeenCalledTimes(1);
  });

  it.each(['merchant', 'admin', 'moderator', undefined])(
    'a %s saving an offer is never asked, and the consent is not read',
    async role => {
      mockRole = role;
      renderHost();
      save();
      await act(async () => undefined);
      await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
      expect(mockGet).not.toHaveBeenCalled();
    },
  );

  describe('a late answer (slow network)', () => {
    const at = (ms: number) => jest.spyOn(Date, 'now').mockReturnValue(ms);
    afterEach(() => jest.spyOn(Date, 'now').mockRestore());

    it('opens when the reads land 5 s after the save', async () => {
      const now = at(1_000_000);
      let answer!: (v: unknown) => void;
      mockGet.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
      renderHost();
      save();
      now.mockReturnValue(1_000_000 + 5000);
      await act(async () => {
        answer(consentReply('unknown', true));
      });
      await screen.findByText(copy.sheet.title);
    });

    it('stays closed when they land later: it would open over another screen', async () => {
      const now = at(1_000_000);
      let answer!: (v: unknown) => void;
      mockGet.mockReturnValueOnce(new Promise(resolve => (answer = resolve)));
      renderHost();
      save();
      now.mockReturnValue(1_000_000 + 5001);
      await act(async () => {
        answer(consentReply('unknown', true));
      });
      await settle(() => expect(mockCheck).toHaveBeenCalled());
      await act(async () => undefined);
      expect(screen.queryByText(copy.sheet.title)).toBeNull();

      // Not counted as shown: the next save, on time, may ask.
      now.mockReturnValue(2_000_000);
      save();
      await screen.findByText(copy.sheet.title);
    });
  });
});

describe('"Next, your phone will ask..."', () => {
  it.each(Object.keys(ASKABLE))('shows when Android can still ask (%s)', async label => {
    await openSheet(ASKABLE[label]);
    expect(screen.getByText(copy.sheet.nextStep)).toBeTruthy();
  });

  it.each(Object.keys(KNOWN_BLOCKED))('is hidden when the phone blocks (%s)', async label => {
    await openSheet(KNOWN_BLOCKED[label]);
    expect(screen.queryByText(copy.sheet.nextStep)).toBeNull();
  });

  it('is hidden on Android 14 once a request answered blocked (the check alone says "denied")', async () => {
    recordBlocked();
    await openSheet({ state: 'refusedForGood' });
    expect(screen.queryByText(copy.sheet.nextStep)).toBeNull();
  });

  it.each<[string, PhoneOptions]>([
    ['allowed', { state: 'granted' }],
    ['no notification permission', { state: 'notAsked', unsupported: true }],
  ])('is hidden when %s', async (_label, options) => {
    await openSheet(options);
    expect(screen.queryByText(copy.sheet.nextStep)).toBeNull();
  });
});

describe('"Yes, tell me"', () => {
  it('records granted from the sheet in its language, then closes when notifications are already allowed', async () => {
    await openSheet({ state: 'granted' });
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());

    expect(putBodies()).toEqual([
      { decision: 'granted', source: 'first_save_sheet', textVersion: 'sheet-b-v2-en' },
    ]);
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it.each<[string, PhoneOptions]>([
    ['first dialog, Allow', { state: 'notAsked', answer: 'allow' }],
    ["first dialog, Don't allow", { state: 'notAsked', answer: 'deny' }],
    ['repeat dialog, Allow', { state: 'refusedOnce', answer: 'allow' }],
    ["repeat dialog, Don't allow", { state: 'refusedOnce', answer: 'deny' }],
    ["iOS dialog, Don't allow", { os: 'ios', state: 'notAsked', answer: 'deny' }],
  ])('asks Android when it can, and closes whatever the answer: %s', async (_label, options) => {
    await openSheet(options);
    fireEvent.press(screen.getByTestId('favorite-back-yes'));

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(phone.dialogs).toBe(1);
    // No settings screen after a refusal in the dialog.
    expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull();
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  async function expectBlockedFace(): Promise<void> {
    await screen.findByText(copy.sheet.blockedTitle);
    expect(screen.getByText(copy.osOff.body)).toBeTruthy();
    expect(screen.getByText(copy.osOff.hint)).toBeTruthy();
    expect(phone.dialogs).toBe(0);
    await settle(() => expect(mockReport).toHaveBeenCalledTimes(1));

    fireEvent.press(screen.getByTestId('favorite-back-open-settings'));
    expect(Linking.openSettings).toHaveBeenCalledTimes(1);
    await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
  }

  it.each(Object.keys(KNOWN_BLOCKED))(
    'shows the "Open settings" face without asking when the phone was already blocking (%s)',
    async label => {
      await openSheet(KNOWN_BLOCKED[label]);
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await expectBlockedFace();
      expect(mockRequest).not.toHaveBeenCalled();
    },
  );

  it('shows it without asking on Android 14 once a request answered blocked', async () => {
    recordBlocked();
    await openSheet({ state: 'refusedForGood' });
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await expectBlockedFace();
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('shows it when Android answers without a dialog (refused for good before this app recorded it)', async () => {
    await openSheet({ state: 'refusedForGood' });
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await expectBlockedFace();
    expect(mockRequest).toHaveBeenCalledTimes(1);
  });

  it('just closes on a device without notification permission: no notice, no settings', async () => {
    await openSheet({ state: 'notAsked', unsupported: true });
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull();
    expect(screen.queryByText(copy.osOff.body)).toBeNull();
  });

  describe('allowed, but the Offers channel is off on the phone (Android)', () => {
    async function expectChannelFace(): Promise<void> {
      await screen.findByText(copy.sheet.blockedTitle);
      expect(screen.getByText(copy.channelOff.body)).toBeTruthy();
      expect(screen.getByText(copy.channelOff.hint)).toBeTruthy();
      // The app-wide notice and its "Open settings" would say the wrong thing.
      expect(screen.queryByText(copy.osOff.body)).toBeNull();
      expect(screen.queryByText(copy.osOff.openSettings)).toBeNull();
      expect(screen.getByText(copy.channelOff.openSettings)).toBeTruthy();
    }

    it.each<[string, PhoneOptions]>([
      [
        'already allowed, the channel turned off',
        { state: 'granted', offersChannel: { importance: 'none' } },
      ],
      [
        'already allowed, its group blocked (API 28+)',
        { state: 'granted', offersChannel: { importance: 'default', groupBlocked: true } },
      ],
      [
        "allowed in Android's dialog, the channel turned off",
        { state: 'notAsked', answer: 'allow', offersChannel: { importance: 'none' } },
      ],
    ])(
      '%s: the channel notice and "Open phone settings" (the channel page)',
      async (_l, options) => {
        await openSheet(options);
        fireEvent.press(screen.getByTestId('favorite-back-yes'));
        await expectChannelFace();
        expect(putBodies().map(b => b['decision'])).toEqual(['granted']);

        fireEvent.press(screen.getByTestId('favorite-back-open-settings'));
        await settle(() =>
          expect(mockOpenChannelSettings).toHaveBeenCalledWith(NotificationAndroidChannel.OFFERS),
        );
        expect(Linking.openSettings).not.toHaveBeenCalled();
        await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
      },
    );

    it.each([
      ['answers false', () => mockOpenChannelSettings.mockResolvedValueOnce(false)],
      [
        'throws',
        () => mockOpenChannelSettings.mockRejectedValueOnce(new Error('SecurityException')),
      ],
    ])("falls back to the app's settings when the channel page %s", async (_l, given) => {
      given();
      await openSheet({ state: 'granted', offersChannel: { importance: 'none' } });
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await expectChannelFace();

      fireEvent.press(screen.getByTestId('favorite-back-open-settings'));
      await settle(() => expect(Linking.openSettings).toHaveBeenCalledTimes(1));
    });

    it('"Done" closes it without a "not now"', async () => {
      await openSheet({ state: 'granted', offersChannel: { importance: 'none' } });
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await expectChannelFace();

      fireEvent.press(screen.getByTestId('favorite-back-done'));
      await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
      expect(putBodies().map(b => b['decision'])).toEqual(['granted']);
    });

    it.each<[string, PhoneOptions, (() => void) | undefined]>([
      ['the channel as the app made it', { state: 'granted' }, undefined],
      [
        'the channel importance LOW (still shown)',
        { state: 'granted', offersChannel: { importance: 'low' } },
        undefined,
      ],
      [
        'the channel missing (cannot tell)',
        { state: 'granted', offersChannel: 'missing' },
        undefined,
      ],
      [
        'the channel read fails',
        { state: 'granted', offersChannel: { importance: 'none' } },
        () => mockGetChannelState.mockRejectedValueOnce(new Error('native')),
      ],
      [
        "Don't allow in Android's dialog (the whole app is off: nothing more to show)",
        { state: 'notAsked', answer: 'deny', offersChannel: { importance: 'none' } },
        undefined,
      ],
      ['iOS', { os: 'ios', state: 'granted' }, undefined],
    ])('just closes when %s', async (_l, options, given) => {
      await openSheet(options);
      given?.();
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
      await act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });
      expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull();
      expect(screen.queryByText(copy.channelOff.body)).toBeNull();
    });

    it('the app-wide block wins: a phone already blocking shows the app notice, not the channel one', async () => {
      await openSheet({ api: 31, state: 'refusedForGood', offersChannel: { importance: 'none' } });
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await screen.findByText(copy.sheet.blockedTitle);
      expect(screen.getByText(copy.osOff.body)).toBeTruthy();
      expect(screen.queryByText(copy.channelOff.body)).toBeNull();
    });
  });

  it('"Done" and a dismissal of the blocked face close it without a "not now"', async () => {
    await openSheet(KNOWN_BLOCKED['Android 12, notifications off']);
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await screen.findByText(copy.sheet.blockedTitle);

    fireEvent.press(scrim());
    await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
    expect(putBodies().map(b => b['decision'])).toEqual(['granted']);
  });

  it('closes without waiting for the save, and a failed save says so, pointing at Settings', async () => {
    await openSheet({ state: 'granted' });
    let fail!: (e: Error) => void;
    mockPut.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));

    // The PUT is still in flight: the sheet is already gone.
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockPut).toHaveBeenCalledTimes(1);
    expect(mockErrorToast).not.toHaveBeenCalled();

    await act(async () => {
      fail(new Error('500'));
    });
    await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(copy.answerFailedLater));
    expect(mockErrorToast).toHaveBeenCalledTimes(1);
  });

  it('offline, closes at once and says the choice was not saved', async () => {
    await openSheet({ state: 'granted' });
    onlineManager.setOnline(false);
    mockPut.mockRejectedValueOnce(new Error('Network Error'));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(copy.answerFailedLater));
  });

  it('shows no toast once signed out (the host unmounted) while saving', async () => {
    await openSheet({ state: 'granted' });
    let fail!: (e: Error) => void;
    mockPut.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    screen.unmount();

    await act(async () => {
      fail(new Error('canceled'));
    });
    await act(async () => undefined);
    expect(mockErrorToast).not.toHaveBeenCalled();
  });

  describe('a "yes" that is not saved: closes first, then says so', () => {
    /** Whether the sheet was still up at each toast (a toast under it would be hidden). */
    let sheetUpAtToast: boolean[];
    beforeEach(() => {
      sheetUpAtToast = [];
      mockErrorToast.mockImplementation(() => {
        sheetUpAtToast.push(
          screen.queryByTestId('favorite-back-sheet', { includeHiddenElements: true }) !== null,
        );
      });
    });

    async function expectClosedThenToast(): Promise<void> {
      await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(copy.answerFailedLater));
      expect(mockErrorToast).toHaveBeenCalledTimes(1);
      expect(sheetUpAtToast).toEqual([false]);
      // Never left on "You're signed up" for a choice that was not saved.
      expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull();
      expect(screen.queryByText(copy.sheet.title)).toBeNull();
    }

    const pause = () =>
      act(async () => {
        await new Promise(resolve => setTimeout(resolve, 30));
      });

    it('a phone already blocking, the save failing while the phone steps run', async () => {
      await openSheet(KNOWN_BLOCKED['Android 12, notifications off']);
      const realCheck = mockCheck.getMockImplementation()!;
      let release!: () => void;
      const stepsHeld = new Promise<void>(resolve => (release = resolve));
      mockCheck.mockImplementationOnce(async (...args: unknown[]) => {
        await stepsHeld;
        return realCheck(...args);
      });
      mockPut.mockRejectedValueOnce(new Error('500'));
      fireEvent.press(screen.getByTestId('favorite-back-yes'));

      await settle(() => expect(mockPut).toHaveBeenCalledTimes(1));
      await pause();
      expect(mockErrorToast).not.toHaveBeenCalled();

      await act(async () => release());
      await expectClosedThenToast();
      // The report states the phone's real permission whatever the save did.
      expect(mockReport).toHaveBeenCalledTimes(1);
    });

    it("the channel off, the save failing while Android's dialog is up", async () => {
      await openSheet({
        state: 'notAsked',
        answer: 'allow',
        offersChannel: { importance: 'none' },
      });
      phone.holdDialog = true;
      mockPut.mockRejectedValueOnce(new Error('500'));
      fireEvent.press(screen.getByTestId('favorite-back-yes'));

      await settle(() => expect(mockRequest).toHaveBeenCalledTimes(1));
      await settle(() => expect(mockPut).toHaveBeenCalledTimes(1));
      await pause();
      expect(mockErrorToast).not.toHaveBeenCalled();

      await act(async () => phone.closeDialog());
      await expectClosedThenToast();
      expect(screen.queryByText(copy.channelOff.body)).toBeNull();
      expect(mockReport).toHaveBeenCalledTimes(1);
    });

    it.each<[string, PhoneOptions, string]>([
      ['the blocked face', { api: 31, state: 'refusedForGood' }, copy.osOff.body],
      [
        'the channel face',
        { state: 'granted', offersChannel: { importance: 'none' } },
        copy.channelOff.body,
      ],
    ])('the save failing later, while %s is showing', async (_label, options, body) => {
      await openSheet(options);
      let fail!: (e: Error) => void;
      mockPut.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await screen.findByText(body);
      expect(mockErrorToast).not.toHaveBeenCalled();

      await act(async () => {
        fail(new Error('500'));
      });
      await expectClosedThenToast();
      expect(screen.queryByText(body)).toBeNull();
    });

    it('shows no toast when signed out after the sheet closed', async () => {
      await openSheet({ state: 'granted' });
      let fail!: (e: Error) => void;
      mockPut.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
      screen.unmount();

      await act(async () => {
        fail(new Error('canceled'));
      });
      await pause();
      expect(mockErrorToast).not.toHaveBeenCalled();
    });

    it('shows no toast when signed out while a face is showing', async () => {
      await openSheet({ api: 31, state: 'refusedForGood' });
      let fail!: (e: Error) => void;
      mockPut.mockReturnValueOnce(new Promise((_r, reject) => (fail = reject)));
      fireEvent.press(screen.getByTestId('favorite-back-yes'));
      await screen.findByText(copy.osOff.body);
      screen.unmount();

      await act(async () => {
        fail(new Error('canceled'));
      });
      await pause();
      expect(mockErrorToast).not.toHaveBeenCalled();
    });
  });

  it('sends one answer however often it is pressed while saving', async () => {
    await openSheet({ state: 'granted' });
    let release!: (v: unknown) => void;
    mockPut.mockReturnValueOnce(new Promise(resolve => (release = resolve)));

    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    fireEvent.press(screen.getByTestId('favorite-back-not-now'));
    // Back and the scrim wait too: closing now would hide whether it was saved.
    fireEvent.press(scrim());

    await act(async () => {
      release(consentReply('granted', false));
    });
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(putBodies().map(b => b['decision'])).toEqual(['granted']);
  });
});

describe('focus on close (DESIGN.md §13.5)', () => {
  const heart = { current: { heart: true } } as unknown as FocusReturn;

  it.each([
    ['"Not now"', () => fireEvent.press(screen.getByTestId('favorite-back-not-now'))],
    ['"Yes" (allowed)', () => fireEvent.press(screen.getByTestId('favorite-back-yes'))],
  ])('goes back to the heart that was tapped: %s', async (_label, answer) => {
    const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    givenPhone({ state: 'granted' });
    renderHost();
    save(heart);
    await screen.findByText(copy.sheet.title);
    focus.mockClear();

    answer();
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(focus).toHaveBeenCalledWith(heart.current, 'focus');
  });

  it('moves nothing when the save named no heart', async () => {
    await openSheet({ state: 'granted' });
    const focus = jest.spyOn(AccessibilityInfo, 'sendAccessibilityEvent');
    focus.mockClear();
    fireEvent.press(screen.getByTestId('favorite-back-not-now'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(focus).not.toHaveBeenCalled();
  });
});

describe('"Not now" and every way of closing the question', () => {
  // Each finds its target once and fires twice: a second tap, or Back after a tap.
  const closeBy: Record<string, () => void> = {
    'Not now': () => {
      const button = screen.getByTestId('favorite-back-not-now');
      fireEvent.press(button);
      fireEvent.press(button);
    },
    'the scrim': () => {
      const target = scrim();
      fireEvent.press(target);
      fireEvent.press(target);
    },
    'Android Back': () => {
      const modal = screen.UNSAFE_getByType(Modal).props as { onRequestClose: () => void };
      act(() => {
        modal.onRequestClose();
        modal.onRequestClose();
      });
    },
  };

  it.each(Object.keys(closeBy))('%s sends not_now once and closes', async how => {
    await openSheet();
    closeBy[how]!();

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(putBodies()).toEqual([
      { decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-b-v2-en' },
    ]);
    expect(mockRequest).not.toHaveBeenCalled();
  });

  it('closes even when "not now" cannot be saved (only logged)', async () => {
    await openSheet();
    mockPut.mockRejectedValueOnce(new Error('offline'));
    fireEvent.press(screen.getByTestId('favorite-back-not-now'));

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockErrorToast).not.toHaveBeenCalled();
  });
});

describe('a tap of the same frame', () => {
  it('sends one "yes" for two taps before the sheet re-renders', async () => {
    await openSheet({ state: 'granted' });
    // The Button's own handler, called twice before React re-renders it disabled.
    const onYes = (
      screen.UNSAFE_getAllByProps({ testID: 'favorite-back-yes' })[0]!.props as {
        onPress: () => void;
      }
    ).onPress;
    act(() => {
      onYes();
      onYes();
    });
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockPut).toHaveBeenCalledTimes(1);
  });
});

describe("the sheet while the phone's steps after yes run", () => {
  const renderPending = (onYes = jest.fn(), onDismiss = jest.fn()) => {
    const noop = () => undefined;
    render(
      <ThemeProvider defaultTheme='light'>
        <FavoriteBackSheet
          visible
          face='ask'
          canAsk={false}
          pending
          onYes={onYes}
          onNotNow={noop}
          onDismiss={onDismiss}
          onOpenSettings={noop}
          onDone={noop}
        />
      </ThemeProvider>,
    );
    return { onYes, onDismiss };
  };

  it('ignores a second "Yes" and draws no spinner: the save runs in the background', () => {
    const { onYes } = renderPending();
    const yes = screen.getByTestId('favorite-back-yes', { includeHiddenElements: true });
    fireEvent.press(yes);
    expect(onYes).not.toHaveBeenCalled();
    expect(yes.props['accessibilityState']).toEqual(
      expect.objectContaining({ disabled: true, busy: false }),
    );
    expect(screen.UNSAFE_queryAllByType(ActivityIndicator)).toHaveLength(0);
    expect(screen.getByText(copy.sheet.yes, { includeHiddenElements: true })).toBeTruthy();
  });

  it('cannot be dismissed by the scrim or Android Back', () => {
    const { onDismiss } = renderPending();
    fireEvent.press(scrim());
    act(() => {
      (screen.UNSAFE_getByType(Modal).props as { onRequestClose: () => void }).onRequestClose();
    });
    expect(onDismiss).not.toHaveBeenCalled();
  });
});

describe('a swipe down on the handle', () => {
  it.each([
    [81, 0, true],
    [80, 0, false],
    [10, 0.6, true],
    [10, 0.5, false],
    [-120, 2, false],
    [0, 1, false],
  ])('dy %d, vy %d -> closes: %s', (dy, vy, closes) => {
    expect(isSwipeDismiss(dy, vy)).toBe(closes);
  });
});
