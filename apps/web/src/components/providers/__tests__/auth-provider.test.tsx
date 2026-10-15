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
      <AuthProvider>
        <p>page</p>
      </AuthProvider>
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
