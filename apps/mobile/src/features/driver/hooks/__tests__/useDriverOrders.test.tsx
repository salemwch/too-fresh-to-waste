/**
 * The driver's delivery hooks, run for real down to the HTTP client: only
 * `apiClient` is a stub. The screen's own suite mocks `useMarkDelivered`, so
 * nothing there would notice the hook sending its arguments in the wrong order.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import { makeOutForDeliveryOrder } from '@/test-utils/fixtures/driver';

import { driverService } from '../../services/driver.service';
import { useActiveOrder, useMarkDelivered } from '../useDriverOrders';

jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));

const mockGet = jest.fn();
const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: (...args: unknown[]) => mockGet(...args),
    post: (...args: unknown[]) => mockPost(...args),
  },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
}));

const ACTIVE_KEY = ['driver', 'orders', 'active'];
const envelope = (data: unknown) => ({ data: { data } });
const refusal = (status: number, code: string) => ({
  response: { status, data: { statusCode: status, code, message: 'x' } },
});

let queryClient: QueryClient;
const wrapper = ({ children }: { children: React.ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGet.mockReset();
  mockPost.mockReset();
});

afterEach(() => {
  queryClient.clear();
  jest.restoreAllMocks();
});

describe('useMarkDelivered', () => {
  it('hands the order id, then the code, to the service', async () => {
    const markDelivered = jest.spyOn(driverService, 'markDelivered');
    mockPost.mockResolvedValue(envelope(makeOutForDeliveryOrder()));
    const { result } = renderHook(() => useMarkDelivered(), { wrapper });

    act(() => result.current.mutate({ orderId: 'order-9', deliveryCode: '0427' }));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(markDelivered).toHaveBeenCalledTimes(1);
    expect(markDelivered.mock.calls[0]?.slice(0, 2)).toEqual(['order-9', '0427']);
  });

  it('posts the code, and only the code, to that order', async () => {
    mockPost.mockResolvedValue(envelope(makeOutForDeliveryOrder()));
    const { result } = renderHook(() => useMarkDelivered(), { wrapper });

    act(() => result.current.mutate({ orderId: 'order-9', deliveryCode: '0427' }));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/deliver', {
      deliveryCode: '0427',
    });
  });

  it('empties the active order once delivered', async () => {
    queryClient.setQueryData(ACTIVE_KEY, makeOutForDeliveryOrder());
    mockPost.mockResolvedValue(envelope(makeOutForDeliveryOrder()));
    const { result } = renderHook(() => useMarkDelivered(), { wrapper });

    act(() => result.current.mutate({ orderId: 'order-9', deliveryCode: '0427' }));

    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(queryClient.getQueryData(ACTIVE_KEY)).toBeNull();
  });

  describe('when the code is refused', () => {
    const refuse = async (error: unknown) => {
      mockPost.mockRejectedValue(error);
      const { result } = renderHook(() => useMarkDelivered(), { wrapper });
      act(() => result.current.mutate({ orderId: 'order-9', deliveryCode: '0000' }));
      await waitFor(() => expect(result.current.isError).toBe(true));
    };

    // The server's flag is what the screen reads, and the attempt that locks
    // answers before any reload: the field goes at once.
    it('DELIVERY_LOCKED marks the cached order locked', async () => {
      queryClient.setQueryData(ACTIVE_KEY, makeOutForDeliveryOrder());

      await refuse(refusal(403, 'DELIVERY_LOCKED'));

      expect(queryClient.getQueryData(ACTIVE_KEY)).toMatchObject({ pickupLocked: true });
    });

    it('DELIVERY_LOCKED invents no order when none was cached', async () => {
      await refuse(refusal(403, 'DELIVERY_LOCKED'));

      expect(queryClient.getQueryData(ACTIVE_KEY)).toBeUndefined();
    });

    it.each([
      ['a wrong code', refusal(400, 'DELIVERY_CODE_INVALID')],
      ['the order moved on', refusal(409, 'INVALID_STATUS_TRANSITION')],
      ['no connection', { message: 'Network Error' }],
    ])('%s leaves the cached order as it was', async (_label, error) => {
      const order = makeOutForDeliveryOrder();
      queryClient.setQueryData(ACTIVE_KEY, order);

      await refuse(error);

      expect(queryClient.getQueryData(ACTIVE_KEY)).toEqual(order);
    });
  });
});

/*
 * A locked order waits on support, and the driver stands at the door with the
 * screen open: nothing else would bring the field back once support unlocks it.
 */
describe('useActiveOrder, while the order is locked', () => {
  const INTERVAL_MS = 30_000;

  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  const advance = (ms: number) =>
    act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });

  it.each([
    ['a locked order', makeOutForDeliveryOrder({ pickupLocked: true }), 2],
    ['an unlocked order', makeOutForDeliveryOrder({ pickupLocked: false }), 0],
    ['an order with no flag', makeOutForDeliveryOrder(), 0],
    ['no order', null, 0],
  ])('%s', async (_label, order, reloads) => {
    mockGet.mockResolvedValue(envelope(order));
    const { result } = renderHook(() => useActiveOrder(), { wrapper });
    await advance(100);
    expect(result.current.data).toEqual(order);
    mockGet.mockClear();

    await advance(INTERVAL_MS * 2 + 1000);

    expect(mockGet).toHaveBeenCalledTimes(reloads);
  });

  it('stops once support has unlocked it', async () => {
    const locked = makeOutForDeliveryOrder({ pickupLocked: true });
    mockGet.mockResolvedValue(envelope(locked));
    const { result } = renderHook(() => useActiveOrder(), { wrapper });
    await advance(100);

    mockGet.mockResolvedValue(envelope({ ...locked, pickupLocked: false }));
    await advance(INTERVAL_MS + 1000);
    expect(result.current.data?.pickupLocked).toBe(false);

    mockGet.mockClear();
    await advance(INTERVAL_MS * 3);
    expect(mockGet).not.toHaveBeenCalled();
  });
});
