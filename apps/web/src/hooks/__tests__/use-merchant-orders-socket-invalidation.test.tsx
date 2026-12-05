import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import { WebSocketEvents } from '@foodwaste/shared';
import { NextIntlClientProvider } from 'next-intl';

import { useMerchantOrdersSocket } from '../use-merchant-orders-socket';
import { notificationKeys, useUnreadNotificationCount } from '@/hooks/use-notifications';
import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';

import type { ReactNode } from 'react';

/**
 * Task-17 B4 #8: an `order:status_updated` event moves money - the status
 * that just landed may be the one that creates, settles or reverses a
 * commission decision - so every figure derived from it (Dashboard earnings
 * summary/chart/KPIs, Payments stats/rows) must invalidate, not wait for the
 * merchant to refocus the tab. This drives the real handler the hook
 * registers with the socket, through a fake `socket.io-client`, and asserts
 * on the real `QueryClient` rather than a mocked one.
 */

jest.mock('sonner', () => ({ toast: { success: jest.fn() } }));

const mockUnreadCount = jest.fn();
jest.mock('@/services/notifications.service', () => ({
  notificationsService: { unreadCount: () => mockUnreadCount() },
}));

const handlers = new Map<string, (payload: unknown) => void>();
const fakeSocket = {
  on: jest.fn((event: string, cb: (payload: unknown) => void) => {
    handlers.set(event, cb);
  }),
  emit: jest.fn(),
  disconnect: jest.fn(),
};

jest.mock('socket.io-client', () => ({
  io: jest.fn(() => fakeSocket),
}));

describe('useMerchantOrdersSocket - order:status_updated invalidation', () => {
  let queryClient: QueryClient;

  beforeEach(() => {
    handlers.clear();
    jest.clearAllMocks();
    useAuthStore.setState({ isAuthenticated: true });
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    jest.spyOn(queryClient, 'invalidateQueries');
  });

  function wrapper({ children }: { children: ReactNode }) {
    return (
      <NextIntlClientProvider locale='en' messages={en}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    );
  }

  it('invalidates sales summary/chart, order stats, business metrics, My wins and payment stats/rows', () => {
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    const onStatusUpdated = handlers.get(WebSocketEvents.ORDER_STATUS_UPDATED);
    expect(onStatusUpdated).toBeDefined();

    onStatusUpdated?.({
      data: { orderId: 'order-1', status: 'picked_up', previousStatus: 'ready_for_pickup' },
    });

    const invalidated = (queryClient.invalidateQueries as jest.Mock).mock.calls.map(
      call => call[0]?.queryKey,
    );

    expect(invalidated).toContainEqual(['merchant-dashboard', 'sales-summary']);
    expect(invalidated).toContainEqual(['merchant-dashboard', 'sales-chart']);
    expect(invalidated).toContainEqual(['merchant-dashboard', 'order-stats']);
    expect(invalidated).toContainEqual(['merchant-dashboard', 'business-metrics']);
    expect(invalidated).toContainEqual(['merchant-dashboard', 'wins']);
    expect(invalidated).toContainEqual(['payments', 'stats']);
    expect(invalidated).toContainEqual(['payments', 'rows']);
  });

  it('ignores a malformed payload and invalidates nothing', () => {
    renderHook(() => useMerchantOrdersSocket(), { wrapper });

    const onStatusUpdated = handlers.get(WebSocketEvents.ORDER_STATUS_UPDATED);
    onStatusUpdated?.({ data: { orderId: 'order-1', status: 'not-a-real-status' } });

    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
  });
});

/**
 * The header bell reads `GET /notifications/unread/count`; a new order is
 * news the bell must show without waiting for its minute of staleTime, so the
 * `order:new` event refreshes the bell's queries. Driven through the real
 * handler and a real QueryClient: the count on screen is what is checked.
 */
describe('useMerchantOrdersSocket - order:new refreshes the bell', () => {
  it('reads the unread count again, so the bell is live', async () => {
    handlers.clear();
    useAuthStore.setState({ isAuthenticated: true });
    let unread = 0;
    mockUnreadCount.mockImplementation(async () => ({ data: { data: { count: unread } } }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale='en' messages={en}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    );

    const { result } = renderHook(
      () => {
        useMerchantOrdersSocket();
        return useUnreadNotificationCount();
      },
      { wrapper },
    );
    await waitFor(() => expect(result.current.data).toBe(0));

    unread = 1;
    act(() => {
      handlers.get(WebSocketEvents.ORDER_NEW)?.({
        data: { orderId: 'order-9', orderNumber: 'ORD-9', customerName: 'Hela' },
      });
    });

    await waitFor(() => expect(result.current.data).toBe(1));
  });

  it('a malformed order:new leaves the bell as it was', async () => {
    handlers.clear();
    useAuthStore.setState({ isAuthenticated: true });
    mockUnreadCount.mockResolvedValue({ data: { data: { count: 0 } } });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) => (
      <NextIntlClientProvider locale='en' messages={en}>
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    );
    renderHook(
      () => {
        useMerchantOrdersSocket();
        return useUnreadNotificationCount();
      },
      { wrapper },
    );
    await waitFor(() => expect(mockUnreadCount).toHaveBeenCalledTimes(1));

    act(() => {
      handlers.get(WebSocketEvents.ORDER_NEW)?.({ data: { orderId: '' } });
    });

    expect(queryClient.getQueryState(notificationKeys.unreadCount())?.isInvalidated).toBe(false);
  });
});
