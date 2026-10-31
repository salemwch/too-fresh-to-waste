/**
 * The first-save consent sheet, end to end from the save signal: the real
 * host, sheet, consent query and mutation run over the HTTP client; the phone
 * is react-native-permissions.
 *
 * Owner decisions pinned here (PLAN.md, 2026-10-31): shown only when the
 * server says `promptEligible`; "Not now" and every dismissal are `not_now`;
 * "Don't allow" in Android's dialog just closes; the "Open settings" face only
 * when the phone was already blocking before "Yes"; "Next, your phone will
 * ask" only when Android's dialog will follow.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';
import { Linking, Modal } from 'react-native';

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

import { favoriteBackPrompt } from '../../services/favoriteBackPrompt';
import { FavoriteBackConsentHost } from '../FavoriteBackConsentHost';
import { FavoriteBackSheet, isSwipeDismiss } from '../FavoriteBackSheet';

const mockCheck = checkNotifications as jest.MockedFunction<typeof checkNotifications>;
const mockRequest = requestNotifications as jest.MockedFunction<typeof requestNotifications>;
const os = (status: string) =>
  ({ status, settings: {} }) as unknown as Awaited<ReturnType<typeof checkNotifications>>;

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
const save = () =>
  act(() => {
    favoriteBackPrompt.request();
  });

async function openSheet(osStatus = 'denied') {
  mockCheck.mockResolvedValue(os(osStatus));
  renderHost();
  save();
  await screen.findByText(copy.sheet.title);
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
  mockGet.mockResolvedValue(consentReply('unknown', true));
  mockPut.mockResolvedValue(consentReply('granted', false));
  jest.spyOn(Linking, 'openSettings').mockResolvedValue(undefined);
});
afterEach(() => client?.clear());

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
    await settle(() => expect(mockGet.mock.calls.length + mockCheck.mock.calls.length).toBe(2));
    await act(async () => undefined);
    expect(screen.queryByText(copy.sheet.title)).toBeNull();
  });
});

describe('"Next, your phone will ask..."', () => {
  it('shows when Android can still ask', async () => {
    await openSheet('denied');
    expect(screen.getByText(copy.sheet.nextStep)).toBeTruthy();
  });

  it.each(['granted', 'limited', 'blocked', 'unavailable'])(
    'is hidden when Android will not ask (%s)',
    async status => {
      await openSheet(status);
      expect(screen.queryByText(copy.sheet.nextStep)).toBeNull();
    },
  );
});

describe('"Yes, tell me"', () => {
  it('records granted from the sheet, then closes when notifications are already allowed', async () => {
    await openSheet('granted');
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(putBodies()).toEqual([
      { decision: 'granted', source: 'first_save_sheet', textVersion: 'sheet-b-v1' },
    ]);
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['allowed', 'granted'],
    ['refused ("Don\'t allow")', 'blocked'],
  ])('asks Android when it can, and closes whatever the answer: %s', async (_label, answer) => {
    await openSheet('denied');
    mockRequest.mockResolvedValue(os(answer));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));

    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockRequest).toHaveBeenCalledTimes(1);
    // No settings screen after a fresh refusal.
    expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull();
    expect(mockReport).toHaveBeenCalledTimes(1);
  });

  it.each(['blocked', 'unavailable'])(
    'shows the "Open settings" face when the phone was already blocking (%s)',
    async status => {
      await openSheet(status);
      fireEvent.press(screen.getByTestId('favorite-back-yes'));

      await screen.findByText(copy.sheet.blockedTitle);
      expect(screen.getByText(copy.osOff.body)).toBeTruthy();
      expect(screen.getByText(copy.osOff.hint)).toBeTruthy();
      expect(mockRequest).not.toHaveBeenCalled();
      expect(mockReport).toHaveBeenCalledTimes(1);

      fireEvent.press(screen.getByTestId('favorite-back-open-settings'));
      expect(Linking.openSettings).toHaveBeenCalledTimes(1);
      await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
    },
  );

  it('"Done" and a dismissal of the blocked face close it without a "not now"', async () => {
    await openSheet('blocked');
    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await screen.findByText(copy.sheet.blockedTitle);

    fireEvent.press(scrim());
    await settle(() => expect(screen.queryByText(copy.sheet.blockedTitle)).toBeNull());
    expect(putBodies().map(b => b['decision'])).toEqual(['granted']);
  });

  it('keeps the sheet open with a translated toast when saving fails, and lets the user try again', async () => {
    await openSheet('granted');
    mockPut.mockRejectedValueOnce(new Error('500'));
    fireEvent.press(screen.getByTestId('favorite-back-yes'));

    await settle(() => expect(mockErrorToast).toHaveBeenCalledWith(copy.answerFailed));
    expect(screen.getByText(copy.sheet.title)).toBeTruthy();
    expect(mockRequest).not.toHaveBeenCalled();
    expect(mockReport).not.toHaveBeenCalled();

    fireEvent.press(screen.getByTestId('favorite-back-yes'));
    await settle(() => expect(screen.queryByText(copy.sheet.title)).toBeNull());
    expect(mockPut).toHaveBeenCalledTimes(2);
  });

  it('sends one answer however often it is pressed while saving', async () => {
    await openSheet('granted');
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
      { decision: 'not_now', source: 'first_save_sheet', textVersion: 'sheet-b-v1' },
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
    await openSheet('granted');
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

describe('the sheet while an answer is being saved', () => {
  it('cannot be dismissed by the scrim or Android Back', () => {
    const onDismiss = jest.fn();
    const noop = () => undefined;
    render(
      <ThemeProvider defaultTheme='light'>
        <FavoriteBackSheet
          visible
          face='ask'
          canAsk={false}
          pending
          onYes={noop}
          onNotNow={noop}
          onDismiss={onDismiss}
          onOpenSettings={noop}
          onDone={noop}
        />
      </ThemeProvider>,
    );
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
