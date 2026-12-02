/**
 * AuthProvider's session check on page load (GET /auth/me), for a session the
 * backend rejects.
 *
 * It must end the session (endSession), never mark a user sign-out (logout):
 * a sign-out sets isLoggingOut, which tells AuthGuard to stand aside, and the
 * protected page would keep rendering for nobody. A 403 straight from
 * /auth/me never passes through the refresh, so this is the only place it
 * becomes "suspended". And the ended session's cached data must go.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { act, render, waitFor } from '@testing-library/react';
import { BroadcastChannel as NodeBroadcastChannel } from 'node:worker_threads';
import { AxiosError, type InternalAxiosRequestConfig } from 'axios';

import { useAuthStore } from '@/lib/auth';
import { resetSessionChannelForTests } from '@/lib/session-channel';
import { authService } from '@/services/auth.service';

import { AuthProvider } from '../auth-provider';

jest.mock('next/navigation', () => ({ usePathname: () => '/fr/merchant/dashboard' }));
jest.mock('@/lib/api-client', () => ({ performRefreshOnce: jest.fn() }));
jest.mock('@/services/auth.service', () => ({ authService: { getProfile: jest.fn() } }));

const getProfile = authService.getProfile as jest.MockedFunction<typeof authService.getProfile>;

/** A refusal shaped as the backend sends it: status, stable code, message. */
const refused = (status: number, code?: string) =>
  new AxiosError('Refused', 'ERR_BAD_REQUEST', undefined, null, {
    data: { status, ...(code ? { code } : {}), message: 'Refused.' },
    status,
    statusText: '',
    headers: {},
    config: {} as InternalAxiosRequestConfig,
  });

const renderProvider = () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(['orders'], [{ id: 'previous-user-order' }]);
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider locale='fr' messages={{}}>
        <AuthProvider>
          <p>page</p>
        </AuthProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return queryClient;
};

beforeEach(() => {
  getProfile.mockReset();
  useAuthStore.setState({
    user: null,
    isAuthenticated: false,
    isLoading: true,
    isLoggingOut: false,
    sessionEndReason: null,
    isUnreachable: false,
    sessionCheckRequest: 0,
  });
});

it.each([
  [401, undefined, 'expired'],
  [403, 'ACCOUNT_INACTIVE', 'suspended'],
] as const)(
  'a %i %s on the check ends the session as %s, without a sign-out',
  async (status, code, reason) => {
    getProfile.mockRejectedValue(refused(status, code));
    renderProvider();

    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe(reason));
    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(false);
    expect(state.isLoading).toBe(false);
    // Not a user sign-out, so AuthGuard still sends this page to sign in.
    expect(state.isLoggingOut).toBe(false);
  },
);

it('drops the ended session’s cached data', async () => {
  getProfile.mockRejectedValue(refused(401));
  const queryClient = renderProvider();

  await waitFor(() => expect(queryClient.getQueryData(['orders'])).toBeUndefined());
});

describe('a check that cannot reach the server', () => {
  it.each([
    ['no answer at all', new AxiosError('Network Error', 'ERR_NETWORK')],
    // A 403 without our code (an app-version gate, a proxy) says nothing
    // about the session; only ACCOUNT_INACTIVE does (classifySessionFailure).
    ['a bare 403', refused(403)],
    ['a 503', refused(503)],
    ['a 500', refused(500)],
  ])('%s: marks the check unreachable and ends nothing', async (_case, error) => {
    getProfile.mockRejectedValue(error);
    const queryClient = renderProvider();

    await waitFor(() => expect(useAuthStore.getState().isUnreachable).toBe(true));
    const state = useAuthStore.getState();
    // Nothing says the session is over, so nothing is ended or cleared:
    // AuthGuard shows a retry panel instead of sending anyone to sign in.
    expect(state.sessionEndReason).toBeNull();
    expect(state.isLoading).toBe(false);
    expect(queryClient.getQueryData(['orders'])).toBeDefined();
  });

  it('checks again when asked, and recovers once the server answers', async () => {
    getProfile.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().isUnreachable).toBe(true));

    getProfile.mockResolvedValueOnce({
      data: { data: { userId: 'u1', email: 'm@example.tn', role: 'merchant' } },
    } as never);
    act(() => useAuthStore.getState().requestSessionCheck());

    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    expect(useAuthStore.getState().isUnreachable).toBe(false);
    expect(getProfile).toHaveBeenCalledTimes(2);
  });

  it('a re-check the server refuses ends the session after all', async () => {
    getProfile.mockRejectedValueOnce(new AxiosError('Network Error', 'ERR_NETWORK'));
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().isUnreachable).toBe(true));

    getProfile.mockRejectedValueOnce(refused(401));
    act(() => useAuthStore.getState().requestSessionCheck());

    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('expired'));
    expect(useAuthStore.getState().isUnreachable).toBe(false);
  });
});

describe('another tab', () => {
  const CHANNEL = 'tftw:session';
  let otherTab: NodeBroadcastChannel;
  let heardByOtherTab: unknown[];

  beforeEach(() => {
    resetSessionChannelForTests();
    Object.assign(globalThis, { BroadcastChannel: NodeBroadcastChannel });
    otherTab = new NodeBroadcastChannel(CHANNEL);
    heardByOtherTab = [];
    otherTab.onmessage = (event: unknown) => heardByOtherTab.push((event as MessageEvent).data);
  });

  afterEach(() => {
    otherTab.close();
    resetSessionChannelForTests();
    Reflect.deleteProperty(globalThis, 'BroadcastChannel');
  });

  const signedIn = async () => {
    getProfile.mockResolvedValue({
      data: { data: { userId: 'u1', email: 'm@example.tn', role: 'merchant' } },
    } as never);
    const queryClient = renderProvider();
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    return queryClient;
  };

  it('signing out there ends the session here at once, and drops its data', async () => {
    const queryClient = await signedIn();

    otherTab.postMessage({ type: 'ended', reason: 'signed-out' });

    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('signed-out'));
    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    // Not a sign-out in this tab, so AuthGuard here sends the page to sign in.
    expect(useAuthStore.getState().isLoggingOut).toBe(false);
    await waitFor(() => expect(queryClient.getQueryData(['orders'])).toBeUndefined());
    // Not echoed back: the tab that ended it already knows.
    await new Promise(resolve => setTimeout(resolve, 30));
    expect(heardByOtherTab).toEqual([]);
  });

  it('signing in there makes this tab check its session again', async () => {
    await signedIn();
    getProfile.mockClear();

    otherTab.postMessage({ type: 'started' });

    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
  });

  it('a refresh there re-reads the user here, without ending anything on failure', async () => {
    await signedIn();
    getProfile.mockClear();
    getProfile.mockRejectedValueOnce(refused(401));

    otherTab.postMessage({ type: 'refreshed' });

    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1), { timeout: 2500 });
    // The cookies may still be settling: a refusal here is not the end.
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
  });

  it('ignores anything that is not one of our messages', async () => {
    await signedIn();

    otherTab.postMessage({ type: 'ended', reason: 'because I said so' });
    otherTab.postMessage({ type: 'logout-everyone' });
    await new Promise(resolve => setTimeout(resolve, 30));

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });
});

describe('a signed-in tab coming back into view', () => {
  // What the channel cannot reach: a tab that missed its message, a browser
  // without one, a session ended on another device or by an admin. The tab
  // asks the server again when it is looked at, without leaving the page.
  const USER = { userId: 'u1', email: 'm@example.tn', role: 'merchant' };
  const SOMEONE_ELSE = { userId: 'u2', email: 'other@example.tn', role: 'consumer' };
  const GAP_MS = 30_000;
  const realLocation = window.location;
  let now: number;
  let clock: jest.SpyInstance;
  let reload: jest.Mock;

  beforeEach(() => {
    now = 1_000_000;
    clock = jest.spyOn(Date, 'now').mockImplementation(() => now);
    // The fresh page load an account switch asks for, which jsdom cannot do.
    reload = jest.fn();
    Object.defineProperty(window, 'location', {
      configurable: true,
      value: { ...realLocation, reload },
    });
  });

  afterEach(() => {
    clock.mockRestore();
    Reflect.deleteProperty(document, 'visibilityState');
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation });
  });

  /** A GET /auth/me that answers only when the test says so. */
  const heldAnswer = () => {
    let answer: (value: unknown) => void = () => undefined;
    let refuse: (error: unknown) => void = () => undefined;
    getProfile.mockImplementationOnce(
      () =>
        new Promise((resolve, reject) => {
          answer = resolve;
          refuse = reject;
        }) as never,
    );
    return {
      answer: (value: unknown) => answer(value),
      refuse: (error: unknown) => refuse(error),
    };
  };

  const settle = () => act(() => new Promise(resolve => setTimeout(resolve, 30)));

  const signedIn = async () => {
    getProfile.mockResolvedValue({ data: { data: USER } } as never);
    const queryClient = renderProvider();
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    getProfile.mockClear();
    return queryClient;
  };

  /** Long enough away that the last confirmation no longer counts. */
  const awayPastTheGap = () => {
    now += GAP_MS;
  };

  const tabBecomes = (state: DocumentVisibilityState) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: state });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
  };

  const pageShown = (persisted: boolean) => {
    act(() => {
      window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted }));
    });
  };

  it('asks the server again, and keeps its fresh copy of the user', async () => {
    await signedIn();
    getProfile.mockResolvedValueOnce({
      data: { data: { ...USER, email: 'new@example.tn' } },
    } as never);

    awayPastTheGap();
    tabBecomes('visible');

    await waitFor(() => expect(useAuthStore.getState().user?.email).toBe('new@example.tn'));
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it.each([
    ['a 401', 401, undefined, 'expired'],
    ['a 403 ACCOUNT_INACTIVE', 403, 'ACCOUNT_INACTIVE', 'suspended'],
  ] as const)(
    '%s while it was away ends the session here as %s, and drops its data',
    async (_case, status, code, reason) => {
      const queryClient = await signedIn();
      getProfile.mockRejectedValueOnce(refused(status, code));

      awayPastTheGap();
      tabBecomes('visible');

      await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe(reason));
      expect(useAuthStore.getState().isAuthenticated).toBe(false);
      // Not a sign-out in this tab, so AuthGuard sends a protected page to sign in.
      expect(useAuthStore.getState().isLoggingOut).toBe(false);
      await waitFor(() => expect(queryClient.getQueryData(['orders'])).toBeUndefined());
    },
  );

  it.each([
    ['no answer at all', new AxiosError('Network Error', 'ERR_NETWORK')],
    ['a bare 403', refused(403)],
    ['a 503', refused(503)],
    ['a 429', refused(429)],
  ])('%s changes nothing: still signed in, page and data kept', async (_case, error) => {
    const queryClient = await signedIn();
    getProfile.mockRejectedValueOnce(error);

    awayPastTheGap();
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
    await settle();

    const state = useAuthStore.getState();
    expect(state.isAuthenticated).toBe(true);
    // Not the retry panel either: the page was on screen and stays there.
    expect(state.isUnreachable).toBe(false);
    expect(state.sessionEndReason).toBeNull();
    expect(queryClient.getQueryData(['orders'])).toBeDefined();
  });

  it('back within 30 seconds of the last check: no request', async () => {
    await signedIn();

    now += GAP_MS - 1;
    tabBecomes('visible');
    await settle();
    expect(getProfile).not.toHaveBeenCalled();

    now += 1;
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
  });

  it('right after a sign-in, coming back within 30 seconds asks nothing', async () => {
    getProfile.mockRejectedValueOnce(refused(401));
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('expired'));
    getProfile.mockClear();

    // What useAuth().login does with the server's answer.
    act(() => {
      useAuthStore.getState().setAuthenticated(true);
      useAuthStore.getState().setUser(USER as never);
    });
    now += GAP_MS - 1;
    tabBecomes('visible');
    await settle();

    expect(getProfile).not.toHaveBeenCalled();
  });

  it('a tab going out of view asks nothing', async () => {
    await signedIn();

    awayPastTheGap();
    tabBecomes('hidden');
    await settle();

    expect(getProfile).not.toHaveBeenCalled();
  });

  it('coming back twice while the first check is out makes one request', async () => {
    await signedIn();
    const held = heldAnswer();

    awayPastTheGap();
    tabBecomes('visible');
    tabBecomes('visible');
    // The auth service loads on demand (no axios for anonymous visitors), so
    // the request leaves a tick later; the second return still shares it.
    await settle();
    expect(getProfile).toHaveBeenCalledTimes(1);

    await act(async () => held.answer({ data: { data: USER } }));
  });

  it('checks again on a later return, 30 seconds after the last check', async () => {
    await signedIn();

    awayPastTheGap();
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
    await settle();

    // Counted from that check, not from the sign-in.
    now += GAP_MS - 1;
    tabBecomes('visible');
    await settle();
    expect(getProfile).toHaveBeenCalledTimes(1);

    now += 1;
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(2));
  });

  it('during an outage, switching back and forth asks at most every 30 seconds', async () => {
    await signedIn();
    getProfile.mockRejectedValue(new AxiosError('Network Error', 'ERR_NETWORK'));

    awayPastTheGap();
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
    await settle();

    // An unanswered check still counts: no request per switch while it is down.
    tabBecomes('hidden');
    tabBecomes('visible');
    await settle();
    expect(getProfile).toHaveBeenCalledTimes(1);

    awayPastTheGap();
    tabBecomes('visible');
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(2));
  });

  it('a clock set back does not stop the checks', async () => {
    await signedIn();

    now -= 10 * 60_000;
    tabBecomes('visible');

    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
  });

  it('a restore or a requested check while one is out shares it: one GET /auth/me', async () => {
    await signedIn();
    const held = heldAnswer();

    awayPastTheGap();
    tabBecomes('visible');
    pageShown(true);
    act(() => useAuthStore.getState().requestSessionCheck());
    await settle();
    expect(getProfile).toHaveBeenCalledTimes(1);

    await act(async () => held.answer({ data: { data: USER } }));
    await settle();
    expect(getProfile).toHaveBeenCalledTimes(1);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('another account in the answer reloads the page, merging nothing', async () => {
    await signedIn();
    // Someone else signed in, in another tab, while this one was asleep.
    getProfile.mockResolvedValueOnce({ data: { data: SOMEONE_ELSE } } as never);

    awayPastTheGap();
    tabBecomes('visible');

    await waitFor(() => expect(reload).toHaveBeenCalledTimes(1));
    // Nothing of the new account was patched over the old one.
    expect(useAuthStore.getState().user).toEqual(USER);
  });

  it('an answer that comes back after the session ended does not sign it back in', async () => {
    await signedIn();
    const held = heldAnswer();

    awayPastTheGap();
    tabBecomes('visible');
    act(() => useAuthStore.getState().endSession('signed-out', { fromAnotherTab: true }));
    await act(async () => held.answer({ data: { data: USER } }));
    await settle();

    expect(useAuthStore.getState().isAuthenticated).toBe(false);
    expect(useAuthStore.getState().user).toBeNull();
  });

  it('an answer for the session before, arriving in the next, changes nothing', async () => {
    await signedIn();
    const held = heldAnswer();

    awayPastTheGap();
    tabBecomes('visible');
    act(() => useAuthStore.getState().endSession('signed-out', { fromAnotherTab: true }));
    act(() => {
      useAuthStore.getState().setAuthenticated(true);
      useAuthStore.getState().setUser(SOMEONE_ELSE as never);
    });
    // The old session's own profile: not this session's, so not a switch either.
    await act(async () => held.answer({ data: { data: USER } }));
    await settle();

    expect(useAuthStore.getState().user).toEqual(SOMEONE_ELSE);
    expect(reload).not.toHaveBeenCalled();
  });

  it('a refusal meant for the session before does not end the next one', async () => {
    await signedIn();
    const held = heldAnswer();

    awayPastTheGap();
    tabBecomes('visible');
    // That session ends and a new one starts before the answer is back.
    act(() => useAuthStore.getState().endSession('signed-out', { fromAnotherTab: true }));
    act(() => {
      useAuthStore.getState().setAuthenticated(true);
      useAuthStore.getState().setUser(SOMEONE_ELSE as never);
    });
    await act(async () => held.refuse(refused(403, 'ACCOUNT_INACTIVE')));
    await settle();

    expect(useAuthStore.getState().isAuthenticated).toBe(true);
    expect(useAuthStore.getState().sessionEndReason).toBeNull();
    expect(reload).not.toHaveBeenCalled();
  });

  it('a page restored from the back/forward cache asks at once, whatever the gap', async () => {
    await signedIn();

    // A normal page load is not a restore.
    pageShown(false);
    await settle();
    expect(getProfile).not.toHaveBeenCalled();

    // Within the gap on purpose: the snapshot can be of any age.
    pageShown(true);
    await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1));
  });

  it('a signed-out tab asks nothing', async () => {
    getProfile.mockRejectedValueOnce(refused(401));
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('expired'));
    getProfile.mockClear();

    awayPastTheGap();
    tabBecomes('visible');
    pageShown(true);
    await settle();

    expect(getProfile).not.toHaveBeenCalled();
  });

  describe('with the other tabs listening', () => {
    let otherTab: NodeBroadcastChannel;
    let heardByOtherTab: unknown[];

    beforeEach(() => {
      resetSessionChannelForTests();
      Object.assign(globalThis, { BroadcastChannel: NodeBroadcastChannel });
      otherTab = new NodeBroadcastChannel('tftw:session');
      heardByOtherTab = [];
      otherTab.onmessage = (event: unknown) => heardByOtherTab.push((event as MessageEvent).data);
    });

    afterEach(() => {
      otherTab.close();
      resetSessionChannelForTests();
      Reflect.deleteProperty(globalThis, 'BroadcastChannel');
    });

    it('tells them once that the session ended here', async () => {
      await signedIn();
      getProfile.mockRejectedValueOnce(refused(401));

      awayPastTheGap();
      tabBecomes('visible');

      await waitFor(() => expect(heardByOtherTab).toEqual([{ type: 'ended', reason: 'expired' }]));
    });

    it('a session the refresh already ended is not announced twice', async () => {
      await signedIn();
      getProfile.mockImplementationOnce(async () => {
        // What the API client does when this 401's refresh is refused.
        useAuthStore.getState().endSession('expired');
        throw refused(401);
      });

      awayPastTheGap();
      tabBecomes('visible');
      await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('expired'));
      await settle();

      expect(heardByOtherTab).toEqual([{ type: 'ended', reason: 'expired' }]);
    });

    it('a re-read after their refresh counts as a check: no second one on return', async () => {
      await signedIn();
      awayPastTheGap();

      otherTab.postMessage({ type: 'refreshed' });
      await waitFor(() => expect(getProfile).toHaveBeenCalledTimes(1), { timeout: 2500 });
      await settle();
      tabBecomes('visible');
      await settle();

      expect(getProfile).toHaveBeenCalledTimes(1);
    });

    it.each([
      ['a sign-in there', { type: 'started' }],
      ['a refresh there', { type: 'refreshed' }],
    ])('%s that put another account in the cookies reloads this page', async (_case, message) => {
      await signedIn();
      getProfile.mockResolvedValueOnce({ data: { data: SOMEONE_ELSE } } as never);

      otherTab.postMessage(message);

      await waitFor(() => expect(reload).toHaveBeenCalledTimes(1), { timeout: 2500 });
      expect(useAuthStore.getState().user).toEqual(USER);
    });
  });
});

/**
 * The proactive refresh: every 13 minutes while signed in, through the same
 * `performRefreshOnce` mutex the 401 interceptor uses. Loaded on demand since
 * 2026-10-27 (the signed-out home page no longer carries axios), so the tick
 * awaits the module before it refreshes.
 */
describe('proactive token refresh', () => {
  const performRefreshOnce = jest.requireMock<{ performRefreshOnce: jest.Mock }>(
    '@/lib/api-client',
  ).performRefreshOnce;
  const THIRTEEN_MINUTES = 13 * 60 * 1000;

  /** The refresh tick AuthProvider registered, called by hand instead of waiting. */
  function refreshTick(setIntervalSpy: jest.SpyInstance): () => Promise<void> {
    const call = setIntervalSpy.mock.calls.find(([, delay]) => delay === THIRTEEN_MINUTES);
    if (!call) throw new Error('no 13-minute interval registered');
    return call[0] as () => Promise<void>;
  }

  let setIntervalSpy: jest.SpyInstance;
  beforeEach(() => {
    performRefreshOnce.mockReset();
    setIntervalSpy = jest.spyOn(window, 'setInterval');
  });
  afterEach(() => setIntervalSpy.mockRestore());

  const signIn = async () => {
    getProfile.mockResolvedValue({
      data: { data: { userId: 'u1', email: 'm@example.tn', role: 'merchant' } },
    } as never);
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
  };

  it('refreshes through the shared mutex on each 13-minute tick while signed in', async () => {
    await signIn();
    const tick = refreshTick(setIntervalSpy);

    await act(() => tick());
    await act(() => tick());

    expect(performRefreshOnce).toHaveBeenCalledTimes(2);
  });

  it('survives a refresh that fails, and tries again on the next tick', async () => {
    await signIn();
    const tick = refreshTick(setIntervalSpy);
    performRefreshOnce.mockRejectedValueOnce(new Error('offline'));

    await act(() => tick());
    await act(() => tick());

    expect(performRefreshOnce).toHaveBeenCalledTimes(2);
    expect(useAuthStore.getState().isAuthenticated).toBe(true);
  });

  it('registers no refresh while signed out', async () => {
    getProfile.mockRejectedValue(refused(401));
    renderProvider();
    await waitFor(() => expect(useAuthStore.getState().sessionEndReason).toBe('expired'));

    expect(setIntervalSpy.mock.calls.some(([, delay]) => delay === THIRTEEN_MINUTES)).toBe(false);
  });

  it('stops refreshing when the session ends', async () => {
    const clearIntervalSpy = jest.spyOn(window, 'clearInterval');
    await signIn();
    const id = setIntervalSpy.mock.results.find(
      (_result, index) => setIntervalSpy.mock.calls[index]?.[1] === THIRTEEN_MINUTES,
    )?.value as unknown;

    act(() => useAuthStore.setState({ isAuthenticated: false, user: null }));

    expect(clearIntervalSpy).toHaveBeenCalledWith(id);
    clearIntervalSpy.mockRestore();
  });

  it('stops refreshing when the provider unmounts (a full sign-out navigation)', async () => {
    const clearIntervalSpy = jest.spyOn(window, 'clearInterval');
    getProfile.mockResolvedValue({
      data: { data: { userId: 'u1', email: 'm@example.tn', role: 'merchant' } },
    } as never);
    const { unmount } = render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale='fr' messages={{}}>
          <AuthProvider>
            <p>page</p>
          </AuthProvider>
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    await waitFor(() => expect(useAuthStore.getState().isAuthenticated).toBe(true));
    const index = setIntervalSpy.mock.calls.findIndex(([, delay]) => delay === THIRTEEN_MINUTES);
    const id = setIntervalSpy.mock.results[index]?.value as unknown;

    unmount();

    expect(clearIntervalSpy).toHaveBeenCalledWith(id);
    clearIntervalSpy.mockRestore();
  });
});
