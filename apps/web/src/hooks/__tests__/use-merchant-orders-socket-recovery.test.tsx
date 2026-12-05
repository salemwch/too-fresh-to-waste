import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { SOCKET_CLOSE_CODES, WebSocketEvents } from '@foodwaste/shared';
import { NextIntlClientProvider } from 'next-intl';

import { useMerchantOrdersSocket } from '../use-merchant-orders-socket';
import { performRefreshOnce } from '@/lib/api-client';
import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';

import type { ReactNode } from 'react';

/**
 * A socket the server closed is reconnected by the hook, because Socket.IO
 * does not retry a server-initiated disconnect. Before, an outage at connect
 * time, or any other server-side close, left the merchant's live order feed
 * dead until the page was reloaded.
 *
 * Driven through a fake `socket.io-client` that records the handlers the hook
 * registers. `performRefreshOnce` is the boundary: what it does on 401 (sign
 * out) is covered with the API client; here it only succeeds, fails like the
 * network, or signs out.
 */

jest.mock('sonner', () => ({ toast: { success: jest.fn() } }));
jest.mock('@/lib/api-client', () => ({ performRefreshOnce: jest.fn() }));

const handlers = new Map<string, (payload?: unknown) => void>();
const fakeSocket = {
  on: jest.fn((event: string, cb: (payload?: unknown) => void) => {
    handlers.set(event, cb);
  }),
  emit: jest.fn(),
  connect: jest.fn(),
  disconnect: jest.fn(),
};

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => fakeSocket),
}));

const refresh = performRefreshOnce as jest.MockedFunction<typeof performRefreshOnce>;

/** What the server does: say why, then close. */
const serverCloses = (event: string, code: string | undefined): void => {
  if (code !== undefined) {
    handlers.get(event)?.({ message: 'closing', code });
  }
  handlers.get('disconnect')?.('io server disconnect');
};

describe('useMerchantOrdersSocket - recovery after the server closes the socket', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    jest.useFakeTimers();
    handlers.clear();
    jest.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: true });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale='en' messages={en}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    );
  }

  it.each([
    ['an authentication timeout', WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT],
    ['a code this client does not know', WebSocketEvents.UNAUTHORIZED, 'A_LATER_CODE'],
    ['no stated reason', WebSocketEvents.ERROR, undefined],
  ])('reconnects after %s, once the session is refreshed', async (_label, event, code) => {
    refresh.mockResolvedValue('refreshed');
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    serverCloses(event, code);
    await jest.runOnlyPendingTimersAsync();

    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('leaves a dropped transport to Socket.IO, which retries it by itself', async () => {
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    handlers.get('disconnect')?.('transport close');
    await jest.runOnlyPendingTimersAsync();

    expect(refresh).not.toHaveBeenCalled();
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('after SESSION_REVOKED, refreshes at once, and does not reconnect when that signs the user out', async () => {
    refresh.mockImplementation(async () => {
      useAuthStore.setState({ isAuthenticated: false }); // what a 401 does
      throw Object.assign(new Error('rejected'), { response: { status: 401 } });
    });
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    // The sign-out re-renders the hook (it reads isAuthenticated): inside act.
    await act(async () => {
      serverCloses(WebSocketEvents.UNAUTHORIZED, SOCKET_CLOSE_CODES.SESSION_REVOKED);
      await jest.advanceTimersByTimeAsync(0);
    });

    expect(refresh).toHaveBeenCalledTimes(1);
    await act(async () => {
      await jest.runAllTimersAsync();
    });
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('keeps trying, with backoff, while the refresh fails like the network', async () => {
    refresh
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue('refreshed');
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    serverCloses(WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT);
    await jest.runOnlyPendingTimersAsync();
    await jest.runOnlyPendingTimersAsync();
    expect(fakeSocket.connect).not.toHaveBeenCalled();
    await jest.runOnlyPendingTimersAsync();

    expect(refresh).toHaveBeenCalledTimes(3);
    expect(fakeSocket.connect).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending reconnect when the hook unmounts', async () => {
    refresh.mockResolvedValue('refreshed');
    const { unmount } = renderHook(() => useMerchantOrdersSocket(), { wrapper });

    serverCloses(WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT);
    unmount();
    await jest.runAllTimersAsync();

    expect(refresh).not.toHaveBeenCalled();
    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('backs off further while the server keeps refusing, and resets once it accepts', async () => {
    // The upper end of the jitter: delays near 1 s, 2 s, then 1 s again.
    jest.spyOn(Math, 'random').mockReturnValue(0.999999);
    refresh.mockResolvedValue('refreshed');
    renderHook(() => useMerchantOrdersSocket(), { wrapper });
    const reconnectsAfter = async (ms: number): Promise<number> => {
      fakeSocket.connect.mockClear();
      serverCloses(WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT);
      await jest.advanceTimersByTimeAsync(ms - 1);
      const early = fakeSocket.connect.mock.calls.length;
      await jest.advanceTimersByTimeAsync(1);
      return early === 0 ? fakeSocket.connect.mock.calls.length : -1;
    };

    expect(await reconnectsAfter(1_000)).toBe(1);
    // A refused handshake connects, but the server never says 'authenticated'.
    handlers.get('connect')?.();
    expect(await reconnectsAfter(2_000)).toBe(1);
    handlers.get('connect')?.();
    handlers.get('authenticated')?.({ userId: 'merchant-1' });
    expect(await reconnectsAfter(1_000)).toBe(1);
  });

  it('does not reconnect when the hook unmounts while the refresh is in flight', async () => {
    let finishRefresh: (value: string) => void = () => undefined;
    refresh.mockReturnValue(
      new Promise<string>(resolve => {
        finishRefresh = resolve;
      }),
    );
    const { unmount } = renderHook(() => useMerchantOrdersSocket(), { wrapper });

    serverCloses(WebSocketEvents.ERROR, SOCKET_CLOSE_CODES.AUTH_TIMEOUT);
    await jest.runOnlyPendingTimersAsync();
    expect(refresh).toHaveBeenCalledTimes(1);
    unmount();
    finishRefresh('refreshed');
    await jest.runAllTimersAsync();

    expect(fakeSocket.connect).not.toHaveBeenCalled();
  });

  it('rejoins the dashboard room on every connect', () => {
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    handlers.get('connect')?.();
    handlers.get('connect')?.();

    expect(fakeSocket.emit).toHaveBeenCalledTimes(2);
    expect(fakeSocket.emit).toHaveBeenLastCalledWith(WebSocketEvents.JOIN_ROOM, {
      room: 'merchant_dashboard',
    });
  });
});
