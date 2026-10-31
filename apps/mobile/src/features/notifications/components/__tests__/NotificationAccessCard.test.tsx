/**
 * The in-context notification ask (NotificationAccessCard). The phone is
 * `fakeNotificationPhone` (only what react-native-permissions 5.6.2 answers:
 * on Android a check never says `blocked`); the server report and the app's
 * resume are the seams.
 */

import { NavigationContext } from '@react-navigation/native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { AppState, Linking, type AppStateStatus } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('../../services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), debug: jest.fn(), error: jest.fn() },
}));

import { checkNotifications, requestNotifications } from 'react-native-permissions';

import { PERMISSION_REQUEST_RECORD_KEY } from '@/features/notifications/services/notificationPermission';
import { mmkvStorage } from '@/storage/mmkv';
import { givenPhone, type PhoneOptions } from '@/test-utils/fakeNotificationPhone';

import { NotificationAccessCard } from '../NotificationAccessCard';

const mockCheck = checkNotifications as jest.Mock;
const TITLE = en.notificationAccess.order.title;
const BODY = en.notificationAccess.order.body;
const ALLOW = en.notificationAccess.allow;
const OPEN_SETTINGS = en.notificationAccess.openSettings;

let appStateListeners: ((s: AppStateStatus) => void)[] = [];
let openSettings: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mmkvStorage.remove(PERMISSION_REQUEST_RECORD_KEY);
  appStateListeners = [];
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_t, listener) => {
    appStateListeners.push(listener as (s: AppStateStatus) => void);
    return {
      remove: () => {
        appStateListeners = appStateListeners.filter(l => l !== listener);
      },
    } as ReturnType<typeof AppState.addEventListener>;
  });
  openSettings = jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});

/** Lets the permission reads and the dialog settle. */
async function settle(): Promise<void> {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
  });
}

async function renderCard(): Promise<void> {
  render(
    <ThemeProvider>
      <NotificationAccessCard testID='access' title={TITLE} body={BODY} />
    </ThemeProvider>,
  );
  await settle();
}

/**
 * The screen the card sits on, as React Navigation hands it down: only
 * `addListener('focus')` is read. The cast is safe for that reason alone.
 */
function renderCardOnScreen(): { focus: () => Promise<void> } {
  let focusListeners: (() => void)[] = [];
  const navigation = {
    addListener: (event: string, listener: () => void) => {
      if (event === 'focus') focusListeners.push(listener);
      return () => {
        focusListeners = focusListeners.filter(l => l !== listener);
      };
    },
  } as unknown as React.ContextType<typeof NavigationContext>;
  render(
    <NavigationContext.Provider value={navigation}>
      <ThemeProvider>
        <NotificationAccessCard testID='access' title={TITLE} body={BODY} />
      </ThemeProvider>
    </NavigationContext.Provider>,
  );
  return {
    focus: async () => {
      act(() => focusListeners.forEach(l => l()));
      await settle();
    },
  };
}

async function resume(): Promise<void> {
  act(() => appStateListeners.forEach(l => l('active')));
  await settle();
}

describe('NotificationAccessCard', () => {
  it.each<[string, PhoneOptions]>([
    ['Android 14, never asked', { state: 'notAsked' }],
    ['Android 14, refused once', { state: 'refusedOnce' }],
    ['iOS, never asked', { os: 'ios', state: 'notAsked' }],
  ])('askable (%s): the why and "Allow notifications", no dialog until tapped', async (_l, o) => {
    const phone = givenPhone(o);
    await renderCard();
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.getByText(BODY)).toBeTruthy();
    expect(screen.getByText(ALLOW)).toBeTruthy();
    expect(screen.queryByText(OPEN_SETTINGS)).toBeNull();
    expect(phone.dialogs).toBe(0);
    expect(phone.rationales).toBe(0);
  });

  it('a tap asks Android once, reports the answer, and the card goes once allowed', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
    await renderCard();
    fireEvent.press(screen.getByTestId('access-allow'));
    await settle();
    expect(phone.dialogs).toBe(1);
    expect(mockReport).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId('access')).toBeNull();
  });

  it('a second tap while the dialog is up shows no second dialog', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
    phone.holdDialog = true;
    await renderCard();
    fireEvent.press(screen.getByTestId('access-allow'));
    fireEvent.press(screen.getByTestId('access-allow'));
    await settle();
    phone.closeDialog();
    await settle();
    expect(phone.dialogs).toBe(1);
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it('two taps landing before the button re-renders still ask once', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
    phone.holdDialog = true;
    await renderCard();
    const allow = screen.getByTestId('access-allow');
    // One act: React has not re-rendered the disabled button between the taps.
    act(() => {
      fireEvent.press(allow);
      fireEvent.press(allow);
    });
    await settle();
    phone.closeDialog();
    await settle();
    expect(requestNotifications).toHaveBeenCalledTimes(1);
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it('a first refusal keeps the card as it was, says nothing more and asks no more by itself', async () => {
    const phone = givenPhone({ state: 'notAsked', answer: 'deny' });
    await renderCard();
    const before = JSON.stringify(screen.toJSON());
    fireEvent.press(screen.getByTestId('access-allow'));
    await settle();
    expect(phone.dialogs).toBe(1);
    expect(mockReport).toHaveBeenCalledTimes(1);
    // The same card, word for word: no "you said no", no second prompt.
    expect(JSON.stringify(screen.toJSON())).toBe(before);

    await resume();
    expect(phone.dialogs).toBe(1);
    expect(screen.getByText(ALLOW)).toBeTruthy();
  });

  it('a refusal in the repeat dialog turns the button into "Open settings"', async () => {
    const phone = givenPhone({ state: 'refusedOnce', answer: 'deny' });
    await renderCard();
    fireEvent.press(screen.getByTestId('access-allow'));
    await settle();
    expect(phone.dialogs).toBe(1);
    expect(screen.getByText(OPEN_SETTINGS)).toBeTruthy();
    expect(screen.queryByText(ALLOW)).toBeNull();
  });

  it.each<[string, PhoneOptions, (() => void) | undefined]>([
    ['Android 12, notifications off', { api: 31, state: 'refusedForGood' }, undefined],
    [
      'Android 14, refused for good',
      { state: 'refusedForGood' },
      () => mmkvStorage.setString(PERMISSION_REQUEST_RECORD_KEY, 'blocked'),
    ],
    ['iOS, refused', { os: 'ios', state: 'refusedForGood' }, undefined],
  ])('blocked (%s): "Open settings" opens the phone settings, no dialog', async (_l, o, prep) => {
    const phone = givenPhone(o);
    prep?.();
    await renderCard();
    expect(screen.getByText(TITLE)).toBeTruthy();
    expect(screen.queryByText(ALLOW)).toBeNull();
    fireEvent.press(screen.getByTestId('access-open-settings'));
    expect(openSettings).toHaveBeenCalledTimes(1);
    expect(phone.dialogs).toBe(0);
  });

  it('a failure to open the settings is logged, not shown', async () => {
    givenPhone({ api: 31, state: 'refusedForGood' });
    openSettings.mockRejectedValueOnce(new Error('no activity'));
    await renderCard();
    fireEvent.press(screen.getByTestId('access-open-settings'));
    await settle();
    expect(screen.getByText(OPEN_SETTINGS)).toBeTruthy();
  });

  it('turned on in the phone settings: gone on the return to the app', async () => {
    const phone = givenPhone({ api: 31, state: 'refusedForGood' });
    await renderCard();
    expect(screen.getByTestId('access')).toBeTruthy();
    phone.state = 'granted';
    await resume();
    expect(screen.queryByTestId('access')).toBeNull();
  });

  it('allowed from another screen (Settings): gone when its screen is back in focus', async () => {
    const phone = givenPhone({ state: 'notAsked' });
    const { focus } = renderCardOnScreen();
    await settle();
    expect(screen.getByText(ALLOW)).toBeTruthy();

    // The driver allows notifications from the Settings row, then comes back to the jobs tab.
    phone.state = 'granted';
    await focus();
    expect(screen.queryByTestId('access')).toBeNull();
  });

  it('blocked from another screen: "Open settings" when its screen is back in focus', async () => {
    const phone = givenPhone({ api: 31, state: 'granted' });
    const { focus } = renderCardOnScreen();
    await settle();
    expect(screen.queryByTestId('access')).toBeNull();

    phone.state = 'refusedForGood';
    await focus();
    expect(screen.getByText(OPEN_SETTINGS)).toBeTruthy();
  });

  it.each<[string, PhoneOptions]>([
    ['allowed', { state: 'granted' }],
    ['allowed, Android 12', { api: 31, state: 'granted' }],
    ['no notification permission', { state: 'notAsked', unsupported: true }],
  ])('%s: nothing', async (_l, o) => {
    givenPhone(o);
    await renderCard();
    expect(screen.queryByTestId('access')).toBeNull();
  });

  it('an unreadable permission shows nothing rather than a guess', async () => {
    givenPhone({ state: 'notAsked' });
    mockCheck.mockRejectedValueOnce(new Error('native'));
    await renderCard();
    expect(screen.queryByTestId('access')).toBeNull();
  });
});
