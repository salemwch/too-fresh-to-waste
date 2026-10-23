/**
 * Heroes Wall consent switches.
 *
 * The wall is public: anyone on toofreshtowaste.com sees the people on it. So
 * the property that matters most is a negative one - nothing reaches the API
 * until the person has said yes to a dialog that names what becomes public.
 * The rest pins the state machine from .claude/work/heroes-wall.md:
 *
 *   off -> on, no photo          main switch, after the confirmation
 *   on, no photo <-> on, photo   photo switch, immediate
 *   on, * -> off                 main switch, immediate, clears the photo
 *   off + photo                  forbidden, never sent and never shown
 *
 * The seam is the HTTP client, not the hook or the service: the real
 * loyaltyService, leaderboardService, useLoyaltyAccount and useHeroWallConsent
 * all run, so the request bodies asserted here are the ones the app would send
 * and the rollback is the one the cache would really perform.
 *
 * That the component is reachable - rendered in the Profile tab's Privacy
 * card - is ProfileScreen.heroWall.test.tsx.
 */

import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';
import { Alert, Linking } from 'react-native';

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

// Focus refetch needs a navigator; the query itself is what is under test, so
// it runs as a plain useQuery (the pattern in features/voting/hooks/__tests__).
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

jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) =>
    fn({ auth: { isLoading: false, isAuthenticated: true } }),
}));

/*
 * Identity comes through useCurrentUser; useUserProfile runs for real on top
 * of it, so the photo helper is driven by the user's actual profileImage and
 * avatar rather than by a mocked answer.
 */
let mockUser: Record<string, unknown> = {};
jest.mock('@/features/auth/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: mockUser, isRefreshing: false, isFresh: true }),
}));

import { ThemeProvider } from '@/design-system/providers';
import { showAlert } from '@/utils/alert';

import { HeroWallSettings } from '../HeroWallSettings';

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const MAIN = 'Show me on the Heroes Wall';
const PHOTO = 'Show my photo';
const MAIN_HELPER =
  'Your first name (first word only), last initial, the city where you rescue food, bags saved and CO₂ avoided. Your photo only if you switch it on. You appear once you have rescued at least one bag. Anyone visiting toofreshtowaste.com can see it.';
const CONFIRM_BODY =
  'Your first name (first word only), last initial, the city where you rescue food, bags saved and CO₂ avoided will be public on toofreshtowaste.com. Your photo only if you switch it on. You appear once you have rescued at least one bag, and you can leave the wall at any time from here.';
const PHOTO_HELPER = 'Your profile photo instead of your initial.';
const NO_PHOTO_HELPER =
  'Add a profile photo to show it here. Until then the wall shows your initial.';
const SAVE_ERROR = "We couldn't save your choice. Check your connection and try again.";
const LOAD_ERROR = "We couldn't load this setting. Check your connection and try again.";

const SUPABASE_PHOTO = 'https://abcd1234.supabase.co/storage/v1/object/public/avatars/u1.jpg';
const GOOGLE_PHOTO = 'https://lh3.googleusercontent.com/a/ACg8ocK=s96-c';

/** Only the fields the switches read; the rest of the account is irrelevant here. */
const accountWith = (heroWall?: unknown) => ({
  _id: 'acc-1',
  userId: 'user-1',
  leaderboardConsent: { given: false, showRealName: false },
  ...(heroWall === undefined ? {} : { heroWall }),
});

const heroWall = (optedIn: boolean, showPhoto: boolean) => ({
  optedIn,
  showPhoto,
  optedInAt: optedIn ? '2026-10-15T09:00:00.000Z' : null,
  updatedAt: '2026-10-15T09:00:00.000Z',
});

const envelope = (data: unknown) => ({ data: { status: 200, message: 'OK', data } });

/*
 * A small fake of the backend: GET serves the stored account, PATCH stores the
 * consent the way HeroWallService does, normalising off + photo away. The
 * account is refetched after every save, so a fixed GET answer would undo
 * each change the moment it landed.
 */
let serverAccount: Record<string, unknown> = {};

const serveAccount = (account: Record<string, unknown>) => {
  serverAccount = account;
  mockGet.mockImplementation((url: string) =>
    url === '/loyalty/account'
      ? Promise.resolve(envelope(serverAccount))
      : Promise.resolve(envelope({})),
  );
};

const storeConsent = (_url: string, body: { optedIn: boolean; showPhoto: boolean }) => {
  const stored = {
    optedIn: body.optedIn,
    showPhoto: body.optedIn && body.showPhoto,
    optedInAt: body.optedIn ? '2026-10-15T10:00:00.000Z' : null,
  };
  serverAccount = {
    ...serverAccount,
    heroWall: { ...stored, updatedAt: '2026-10-15T10:00:00.000Z' },
  };
  return Promise.resolve(envelope(stored));
};

/** From now on the account request never answers - so only the cache can change the screen. */
const hangAccountRefetch = () => {
  mockGet.mockImplementation((url: string) =>
    url === '/loyalty/account' ? new Promise(() => undefined) : Promise.resolve(envelope({})),
  );
};

const clients: QueryClient[] = [];

const renderSettings = () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  clients.push(queryClient);
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <HeroWallSettings />
      </ThemeProvider>
    </QueryClientProvider>,
  );
};

const mainSwitch = () => screen.getByRole('switch', { name: MAIN });
const photoSwitch = () => screen.getByRole('switch', { name: PHOTO });

/** Waits until the account has loaded, i.e. the main switch can be used. */
const waitForReady = async () => {
  await waitFor(() => expect(mainSwitch()).toBeEnabled());
};

/**
 * Lets anything already started run to completion. A mutation reaches the
 * network only after its async onMutate, so a negative assertion made straight
 * after a press would pass even if a request were on its way.
 */
const settle = async () => {
  await act(async () => {
    await new Promise(resolve => setTimeout(resolve, 50));
  });
};

type AlertButtons = Array<{ text?: string; style?: string; onPress?: () => void }>;
type AlertOptions = { cancelable?: boolean; onDismiss?: () => void };

/** The buttons of the last confirmation dialog. */
const lastDialogButtons = (alertSpy: jest.SpyInstance): AlertButtons => {
  const call = alertSpy.mock.calls.at(-1) as [string, string, AlertButtons] | undefined;
  if (call === undefined) throw new Error('no dialog was shown');
  return call[2];
};

const lastDialogOptions = (alertSpy: jest.SpyInstance): AlertOptions => {
  const call = alertSpy.mock.calls.at(-1) as [string, string, AlertButtons, AlertOptions];
  return call[3];
};

const pressDialogButton = (alertSpy: jest.SpyInstance, text: string) => {
  const button = lastDialogButtons(alertSpy).find(b => b.text === text);
  if (button === undefined) throw new Error(`no "${text}" button in the dialog`);
  act(() => {
    button.onPress?.();
  });
};

let alertSpy: jest.SpyInstance;
let openURLSpy: jest.SpyInstance;

beforeEach(() => {
  jest.clearAllMocks();
  mockUser = { firstName: 'Yassine', lastName: 'Ben Ali', profileImage: null, avatar: null };
  alertSpy = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  openURLSpy = jest.spyOn(Linking, 'openURL').mockResolvedValue(undefined);
  mockPatch.mockImplementation(storeConsent);
});

afterEach(async () => {
  alertSpy.mockRestore();
  openURLSpy.mockRestore();
  onlineManager.setOnline(true);
  clients.forEach(c => {
    void c.cancelQueries();
    c.clear();
  });
  clients.length = 0;
  await i18next.changeLanguage('en');
});

// ---------------------------------------------------------------------------
// Initial state
// ---------------------------------------------------------------------------

describe('Heroes Wall - initial state', () => {
  it('shows both switches off when the account has no heroWall at all', async () => {
    // An account served by a backend that predates the field.
    serveAccount(accountWith());
    renderSettings();
    await waitForReady();

    expect(mainSwitch()).not.toBeChecked();
    // Off means the photo switch is not offered, so it cannot be on either.
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
  });

  it('hides the photo switch while the main switch is off', async () => {
    serveAccount(accountWith(heroWall(false, false)));
    renderSettings();
    await waitForReady();

    expect(mainSwitch()).not.toBeChecked();
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
  });

  it('never shows a stored off + photo as a photo switch', async () => {
    // The forbidden state, should anything ever store it.
    serveAccount(accountWith(heroWall(false, true)));
    renderSettings();
    await waitForReady();

    expect(mainSwitch()).not.toBeChecked();
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
  });

  it('shows the photo switch, with its stored value, while the main switch is on', async () => {
    serveAccount(accountWith(heroWall(true, true)));
    renderSettings();
    await waitForReady();

    expect(mainSwitch()).toBeChecked();
    expect(photoSwitch()).toBeChecked();
  });

  it('says exactly what is shown, and when, as the switch hint and beneath it', async () => {
    serveAccount(accountWith(heroWall(true, false)));
    renderSettings();
    await waitForReady();

    // The native Switch inside each row is decoration and hidden from screen
    // readers; otherwise TalkBack would stop on every row twice.
    expect(screen.getAllByRole('switch')).toHaveLength(2);
    expect(mainSwitch().props['accessibilityHint']).toBe(MAIN_HELPER);
    // The visible line repeats it for sighted readers (hidden from screen
    // readers, which already have it as the hint).
    expect(screen.getByText(MAIN_HELPER, { includeHiddenElements: true })).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Loading and load failure
// ---------------------------------------------------------------------------

describe('Heroes Wall - before the account has loaded', () => {
  it('disables the switch and ignores presses while the account is loading', async () => {
    hangAccountRefetch();
    renderSettings();

    // Rendered (so this cannot pass on an empty screen) but not operable.
    expect(mainSwitch()).toBeDisabled();
    fireEvent.press(mainSwitch());

    await settle();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPatch).not.toHaveBeenCalled();
  });

  it('says the setting could not be loaded, and loads it again on retry', async () => {
    mockGet.mockImplementation((url: string) =>
      url === '/loyalty/account'
        ? Promise.reject(new Error('Network Error'))
        : Promise.resolve(envelope({})),
    );
    renderSettings();

    expect(await screen.findByText(LOAD_ERROR)).toBeTruthy();
    expect(mainSwitch()).toBeDisabled();

    serveAccount(accountWith(heroWall(true, false)));
    fireEvent.press(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(mainSwitch()).toBeChecked());
    expect(mainSwitch()).toBeEnabled();
    expect(screen.queryByText(LOAD_ERROR)).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Joining: confirmation first
// ---------------------------------------------------------------------------

describe('Heroes Wall - joining', () => {
  beforeEach(() => {
    serveAccount(accountWith(heroWall(false, false)));
  });

  it('asks first, naming what becomes public, and sends nothing before the answer', async () => {
    renderSettings();
    await waitForReady();

    fireEvent.press(mainSwitch());

    expect(alertSpy).toHaveBeenCalledTimes(1);
    const [title, body] = alertSpy.mock.calls[0] as [string, string];
    expect(title).toBe('Join the Heroes Wall?');
    expect(body).toBe(CONFIRM_BODY);
    expect(lastDialogButtons(alertSpy).map(b => b.text)).toEqual(['Not now', 'Join the wall']);

    await settle();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mainSwitch()).not.toBeChecked();
  });

  it('on "Join the wall", sends optedIn true without the photo and turns the switch on', async () => {
    renderSettings();
    await waitForReady();

    fireEvent.press(mainSwitch());
    pressDialogButton(alertSpy, 'Join the wall');

    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
        optedIn: true,
        showPhoto: false,
      }),
    );
    expect(mockPatch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mainSwitch()).toBeChecked());
    expect(photoSwitch()).not.toBeChecked();
  });

  it('on "Not now", leaves the switch off and sends nothing', async () => {
    renderSettings();
    await waitForReady();

    fireEvent.press(mainSwitch());
    pressDialogButton(alertSpy, 'Not now');

    await settle();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mainSwitch()).not.toBeChecked();
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
  });

  it('lets the dialog be dismissed without an answer, which is a no', async () => {
    // Android back / tap outside: no button runs, so nothing may be sent.
    renderSettings();
    await waitForReady();
    fireEvent.press(mainSwitch());

    expect(lastDialogOptions(alertSpy).cancelable).toBe(true);
    act(() => {
      lastDialogOptions(alertSpy).onDismiss?.();
    });
    await settle();
    expect(mockPatch).not.toHaveBeenCalled();
    expect(mainSwitch()).not.toBeChecked();
  });
});

describe('Heroes Wall - a double tap on the off switch', () => {
  beforeEach(() => {
    serveAccount(accountWith(heroWall(false, false)));
  });

  it('opens one confirmation, not two', async () => {
    renderSettings();
    await waitForReady();

    // Both presses land before the native dialog has appeared.
    fireEvent.press(mainSwitch());
    fireEvent.press(mainSwitch());

    expect(alertSpy).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['"Not now"', (spy: jest.SpyInstance) => pressDialogButton(spy, 'Not now')],
    [
      'a dismissal',
      (spy: jest.SpyInstance) =>
        act(() => {
          lastDialogOptions(spy).onDismiss?.();
        }),
    ],
  ])('asks again after %s', async (_case, close) => {
    renderSettings();
    await waitForReady();

    fireEvent.press(mainSwitch());
    close(alertSpy);
    fireEvent.press(mainSwitch());

    expect(alertSpy).toHaveBeenCalledTimes(2);
    await settle();
    expect(mockPatch).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// Leaving and the photo switch: immediate
// ---------------------------------------------------------------------------

describe('Heroes Wall - leaving', () => {
  it('turns off at once, without a dialog, and takes the photo with it', async () => {
    serveAccount(accountWith(heroWall(true, true)));
    renderSettings();
    await waitForReady();

    fireEvent.press(mainSwitch());

    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
        optedIn: false,
        showPhoto: false,
      }),
    );
    expect(mockPatch).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(mainSwitch()).not.toBeChecked());
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
  });
});

describe('Heroes Wall - photo switch', () => {
  it.each([
    ['off to on', false, true],
    ['on to off', true, false],
  ])('goes %s at once, staying on the wall', async (_case, from, to) => {
    serveAccount(accountWith(heroWall(true, from)));
    renderSettings();
    await waitForReady();

    fireEvent.press(photoSwitch());

    expect(alertSpy).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
        optedIn: true,
        showPhoto: to,
      }),
    );
    expect(mockPatch).toHaveBeenCalledTimes(1);
    await waitFor(() =>
      to ? expect(photoSwitch()).toBeChecked() : expect(photoSwitch()).not.toBeChecked(),
    );
    expect(mainSwitch()).toBeChecked();
  });

  /*
   * The helper must promise only what the website will render: the photo the
   * backend picks (first https of profileImage, avatar), and only on a host the
   * web's image optimiser accepts. The URL rules themselves are
   * utils/__tests__/heroWallPhoto.test.ts; these prove the switch uses them.
   */
  it.each([
    ['no photo at all', { profileImage: null, avatar: null }, NO_PHOTO_HELPER],
    ['a blank profile image', { profileImage: '   ', avatar: undefined }, NO_PHOTO_HELPER],
    ['a Supabase profile photo', { profileImage: SUPABASE_PHOTO, avatar: null }, PHOTO_HELPER],
    ['only a Google legacy avatar', { profileImage: null, avatar: GOOGLE_PHOTO }, PHOTO_HELPER],
    [
      'a photo on a host the web cannot show',
      { profileImage: 'https://cdn.example.com/u1.jpg', avatar: null },
      NO_PHOTO_HELPER,
    ],
    [
      'an http photo',
      { profileImage: 'http://abcd.supabase.co/storage/v1/object/public/a.jpg', avatar: null },
      NO_PHOTO_HELPER,
    ],
  ])('with %s, explains the photo accordingly', async (_case, photo, helper) => {
    mockUser = { firstName: 'Yassine', lastName: 'Ben Ali', ...photo };
    serveAccount(accountWith(heroWall(true, false)));
    renderSettings();
    await waitForReady();

    expect(photoSwitch().props['accessibilityHint']).toBe(helper);
    // The switch still works without a photo: the wall shows the initial meanwhile.
    expect(photoSwitch()).toBeEnabled();
  });
});

// ---------------------------------------------------------------------------
// Failure: the switch goes back, the person is told in words
// ---------------------------------------------------------------------------

describe('Heroes Wall - a failed save', () => {
  it('puts the switch back and shows a translated error', async () => {
    serveAccount(accountWith(heroWall(true, true)));
    renderSettings();
    await waitForReady();

    /*
     * The refetch after the failure never answers, so the only thing that can
     * put the switch back is the rollback itself. Without this the server's
     * copy would restore it and the test would pass with no rollback at all.
     */
    hangAccountRefetch();
    let rejectPatch: (e: Error) => void = () => undefined;
    mockPatch.mockImplementation(
      () =>
        new Promise((_resolve, reject) => {
          rejectPatch = reject;
        }),
    );

    fireEvent.press(mainSwitch());
    // Optimistic: off at once, photo gone with it.
    await waitFor(() => expect(mainSwitch()).not.toBeChecked());
    expect(screen.queryByRole('switch', { name: PHOTO })).toBeNull();
    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));

    await act(async () => {
      rejectPatch(new Error('Request failed with status code 500'));
      await Promise.resolve();
    });

    await waitFor(() => expect(mainSwitch()).toBeChecked());
    expect(photoSwitch()).toBeChecked();
    expect(showAlert).toHaveBeenCalledWith('Heroes Wall', SAVE_ERROR, undefined, { type: 'error' });
  });

  it('fails fast offline instead of waiting with the switch flipped', async () => {
    serveAccount(accountWith(heroWall(true, false)));
    renderSettings();
    await waitForReady();

    /*
     * Offline, a mutation in the default network mode pauses: no request, no
     * error, and the optimistic switch stays flipped until the network
     * returns. This one is sent anyway, fails, rolls back and says so.
     */
    hangAccountRefetch();
    mockPatch.mockRejectedValue(new Error('Network Error'));
    act(() => {
      onlineManager.setOnline(false);
    });

    fireEvent.press(photoSwitch());

    await waitFor(() =>
      expect(showAlert).toHaveBeenCalledWith('Heroes Wall', SAVE_ERROR, undefined, {
        type: 'error',
      }),
    );
    expect(mockPatch).toHaveBeenCalledWith('/loyalty/hero-wall', {
      optedIn: true,
      showPhoto: true,
    });
    await waitFor(() => expect(photoSwitch()).not.toBeChecked());
    expect(photoSwitch()).toBeEnabled();
  });

  it('disables both switches while a change is in flight', async () => {
    serveAccount(accountWith(heroWall(true, false)));
    renderSettings();
    await waitForReady();

    mockPatch.mockImplementation(() => new Promise(() => undefined));
    fireEvent.press(photoSwitch());

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(photoSwitch()).toBeDisabled();
    expect(mainSwitch()).toBeDisabled();
    // A second press cannot race the first one's rollback.
    fireEvent.press(mainSwitch());
    fireEvent.press(photoSwitch());
    await settle();
    expect(alertSpy).not.toHaveBeenCalled();
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// The link to the wall
// ---------------------------------------------------------------------------

describe('Heroes Wall - "See the wall"', () => {
  it.each([
    ['en', 'en'],
    ['fr', 'fr'],
    ['ar', 'ar'],
    // A language the site does not have falls back to English.
    ['de', 'en'],
  ])('in %s, opens the wall in %s', async (language, siteLocale) => {
    await act(async () => {
      await i18next.changeLanguage(language);
    });
    serveAccount(accountWith());
    renderSettings();
    // Named in the reader's language: the real bundles are loaded here, so an
    // English name would only be found in English.
    await waitFor(() =>
      expect(
        screen.getByRole('switch', { name: i18next.t('profile.heroWallShowMe') }),
      ).toBeEnabled(),
    );

    fireEvent.press(screen.getByRole('link', { name: i18next.t('profile.heroWallSeeWall') }));

    expect(openURLSpy).toHaveBeenCalledWith(`https://toofreshtowaste.com/${siteLocale}/heroes`);
  });
});
