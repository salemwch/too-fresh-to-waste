/**
 * usePaymentConfirmation - the loop that asks the server to check a Konnect
 * payment until it settles.
 *
 * What must hold, each pinned below:
 * - the first check runs at once, then 1 s, 1 s, 2 s, 2 s, 3 s, 5 s, 5 s ...;
 * - it stops the moment the order leaves PENDING_PAYMENT, and every answer is
 *   in the order-detail cache, so the screen flips without another request;
 * - one request at a time, even across a blur, a background or a new return;
 * - a network error or a 429 keeps checking; a 404/403/400 stops it;
 * - after Konnect's fail page every check says `outcome: 'failed'`;
 * - nothing runs unfocused or in the background;
 * - an answer never moves the cached order back to PENDING_PAYMENT.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider, useQuery } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react-native';
import React from 'react';
import { AppState } from 'react-native';

import { offerDetailQueryKey } from '@/features/offers/hooks/offerQueryRoots';

import { myOrdersQueryKey, orderDetailQueryKey } from '../../utils/orderQueryKeys';
import { usePaymentConfirmation } from '../usePaymentConfirmation';

import type { Order } from '../../types/order.types';
import type { PaymentReturn } from '@/navigation/types';
import type { AppStateStatus } from 'react-native';

let mockFocused = true;
jest.mock('@react-navigation/native', () => ({
  useIsFocused: () => mockFocused,
}));

jest.mock('@/utils/logger', () => ({
  Logger: { debug: jest.fn(), info: jest.fn(), warn: jest.fn(), error: jest.fn() },
}));

const mockCheckPayment = jest.fn();
const mockGetOrderById = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    checkPayment: (...args: unknown[]) => mockCheckPayment(...args),
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
  },
}));

const ORDER_ID = 'order-1';
const KEY = orderDetailQueryKey(ORDER_ID);

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    _id: ORDER_ID,
    orderNumber: 'ORD-1',
    status: OrderStatus.PENDING_PAYMENT,
    paymentStatus: PaymentStatus.PENDING,
    items: [{ offerId: 'offer-9', quantity: 1 }],
    ...overrides,
  }) as Order;

const PENDING = makeOrder();
const CONFIRMED = makeOrder({
  status: OrderStatus.RESERVED,
  paymentStatus: PaymentStatus.PAID,
  paidAt: '2026-10-22T10:00:05.000Z',
});
const CLOSED = makeOrder({ status: OrderStatus.EXPIRED, paymentStatus: PaymentStatus.FAILED });

const networkError = () => Object.assign(new Error('Network Error'), { isNetworkFailure: true });
const httpError = (httpStatus: number) => Object.assign(new Error('refused'), { httpStatus });

let queryClient: QueryClient;
let appStateListener: ((state: AppStateStatus) => void) | null;

/** Reads the order from the cache, like OrderDetails does. */
function useHarness(initialReturn?: PaymentReturn) {
  const { data: order } = useQuery({
    queryKey: KEY,
    queryFn: () => mockGetOrderById(ORDER_ID) as Promise<Order>,
    staleTime: Infinity,
  });
  const result = usePaymentConfirmation({ orderId: ORDER_ID, order, initialReturn });
  return { ...result, order };
}

const renderLoop = (opts: { seed?: Order | null; initialReturn?: PaymentReturn } = {}) => {
  const seed = opts.seed === undefined ? PENDING : opts.seed;
  if (seed !== null) queryClient.setQueryData(KEY, seed);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(
    ({ initialReturn }: { initialReturn?: PaymentReturn }) => useHarness(initialReturn),
    { wrapper, initialProps: opts.initialReturn ? { initialReturn: opts.initialReturn } : {} },
  );
};

/** Lets timers and the promises they start run, inside act. */
const advance = async (ms: number) => {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};
const flush = () => advance(0);

beforeEach(() => {
  jest.useFakeTimers();
  mockFocused = true;
  mockCheckPayment.mockReset().mockResolvedValue(PENDING);
  mockGetOrderById.mockReset().mockReturnValue(new Promise(() => undefined));
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  appStateListener = null;
  jest.spyOn(AppState, 'addEventListener').mockImplementation((_type, listener) => {
    appStateListener = listener as (state: AppStateStatus) => void;
    return { remove: jest.fn() } as unknown as ReturnType<typeof AppState.addEventListener>;
  });
});

afterEach(() => {
  queryClient.clear();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

describe('schedule', () => {
  it('checks at once, then after 1 s, 1 s, 2 s, 2 s, 3 s, then every 5 s', async () => {
    renderLoop();
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    const expectedGaps = [1000, 1000, 2000, 2000, 3000, 5000, 5000];
    for (const [i, gap] of expectedGaps.entries()) {
      await advance(gap - 1);
      expect(mockCheckPayment).toHaveBeenCalledTimes(i + 1);
      await advance(1);
      expect(mockCheckPayment).toHaveBeenCalledTimes(i + 2);
    }
  });

  it('asks without an outcome after the success page or with no return', async () => {
    renderLoop({ initialReturn: 'success' });
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledWith(ORDER_ID, undefined);
  });

  it('sends outcome "failed" on every check after Konnect\'s fail page', async () => {
    renderLoop({ initialReturn: 'failed' });
    await flush();
    await advance(1000);
    await advance(1000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(3);
    for (const call of mockCheckPayment.mock.calls) {
      expect(call).toEqual([ORDER_ID, 'failed']);
    }
  });
});

describe('stopping', () => {
  it('stops the moment the payment is confirmed, and the cache holds the confirmed order', async () => {
    mockCheckPayment.mockResolvedValueOnce(PENDING).mockResolvedValueOnce(CONFIRMED);
    const { result } = renderLoop({ initialReturn: 'success' });
    await flush();
    await advance(1000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);

    expect(queryClient.getQueryData(KEY)).toEqual(CONFIRMED);
    // The cache notifies the screen on React Query's next scheduler tick.
    await advance(50);
    expect(result.current.order?.status).toBe(OrderStatus.RESERVED);

    await advance(60_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);
  });

  it('a confirmation on the very first check is in the cache at once (no later check needed)', async () => {
    mockCheckPayment.mockResolvedValueOnce(CONFIRMED);
    const { result } = renderLoop({ initialReturn: 'success' });
    await flush();

    expect(result.current.order).toEqual(CONFIRMED);
    await advance(30_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('stops when the server closes the order, and refreshes the list and the offer', async () => {
    const invalidate = jest.spyOn(queryClient, 'invalidateQueries');
    mockCheckPayment.mockResolvedValueOnce(CLOSED);
    renderLoop({ initialReturn: 'failed' });
    await flush();

    expect(queryClient.getQueryData<Order>(KEY)?.status).toBe(OrderStatus.EXPIRED);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: myOrdersQueryKey });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: offerDetailQueryKey('offer-9') });
    await advance(30_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it("refreshes the bags left on Search's list and Favorites too when the order closes", async () => {
    // Seeded as Search and Favorites cache them: these lists show bags left.
    const searchList = ['nearbyOffers', 'offers', null];
    const favoritesList = ['favorites', 'infinite', undefined];
    queryClient.setQueryData(searchList, []);
    queryClient.setQueryData(favoritesList, { pages: [], pageParams: [] });
    mockCheckPayment.mockResolvedValueOnce(CLOSED);
    renderLoop({ initialReturn: 'failed' });
    await flush();

    expect(queryClient.getQueryState(searchList)?.isInvalidated).toBe(true);
    expect(queryClient.getQueryState(favoritesList)?.isInvalidated).toBe(true);
  });

  it('stops when the order changes by another route (GET, socket)', async () => {
    renderLoop();
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    act(() => {
      queryClient.setQueryData(KEY, CONFIRMED);
    });
    await advance(60_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('never checks an order that is not waiting for payment', async () => {
    renderLoop({ seed: CONFIRMED, initialReturn: 'success' });
    await advance(30_000);
    expect(mockCheckPayment).not.toHaveBeenCalled();
  });
});

describe('one request at a time', () => {
  it('does not send another while one is unanswered, however long it takes', async () => {
    mockCheckPayment.mockReturnValue(new Promise(() => undefined));
    renderLoop({ initialReturn: 'success' });
    await advance(120_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('a new return while a check is out waits for it, then checks at once', async () => {
    let answer: (o: Order) => void = () => undefined;
    mockCheckPayment.mockReturnValueOnce(new Promise<Order>(r => (answer = r)));
    const { result } = renderLoop({ initialReturn: 'closed' });
    await flush();

    act(() => result.current.onReturn('success'));
    await advance(5000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(PENDING);
    });
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);
  });

  it('a blur and refocus while a check is out does not double it', async () => {
    let answer: (o: Order) => void = () => undefined;
    mockCheckPayment.mockReturnValueOnce(new Promise<Order>(r => (answer = r)));
    const { rerender } = renderLoop();
    await flush();

    mockFocused = false;
    rerender({});
    mockFocused = true;
    rerender({});
    await advance(3000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    await act(async () => {
      answer(PENDING);
    });
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);
  });
});

describe('failures', () => {
  it.each([
    ['a network error', networkError()],
    ['a 429', httpError(429)],
    ['a 500', httpError(500)],
  ])('keeps checking after %s', async (_label, error) => {
    mockCheckPayment.mockRejectedValue(error);
    const { result } = renderLoop({ initialReturn: 'success' });
    await flush();
    await advance(1000);
    await advance(1000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(3);
    // The order is untouched: still waiting, so the screen keeps confirming.
    expect(result.current.order).toEqual(PENDING);
  });

  it.each([400, 403, 404])('stops after a %d: asking again cannot change it', async status => {
    mockCheckPayment.mockRejectedValue(httpError(status));
    renderLoop({ initialReturn: 'success' });
    await flush();
    await advance(30_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('a new return after a stop checks again', async () => {
    mockCheckPayment.mockRejectedValueOnce(httpError(404));
    const { result } = renderLoop({ initialReturn: 'success' });
    await flush();
    act(() => result.current.onReturn('success'));
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);
  });
});

describe('focus and foreground', () => {
  it('does nothing while the screen is not focused, and checks at once on focus', async () => {
    mockFocused = false;
    const { rerender } = renderLoop({ initialReturn: 'success' });
    await advance(30_000);
    expect(mockCheckPayment).not.toHaveBeenCalled();

    mockFocused = true;
    rerender({});
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('stops when unfocused', async () => {
    const { rerender } = renderLoop();
    await flush();
    mockFocused = false;
    rerender({});
    await advance(60_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('pauses in the background and checks at once when the app comes back', async () => {
    renderLoop();
    await flush();
    expect(appStateListener).not.toBeNull();

    act(() => appStateListener?.('background'));
    await advance(60_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    act(() => appStateListener?.('active'));
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(2);
  });
});

describe('before the order has loaded', () => {
  it('checks at once when opened from the payment page: the answer can beat GET /orders/:id', async () => {
    mockCheckPayment.mockResolvedValueOnce(CONFIRMED);
    const { result } = renderLoop({ seed: null, initialReturn: 'success' });
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
    expect(result.current.order).toEqual(CONFIRMED);
  });

  it('waits for the order when not opened from the payment page', async () => {
    renderLoop({ seed: null });
    await advance(10_000);
    expect(mockCheckPayment).not.toHaveBeenCalled();
  });
});

describe('the cache', () => {
  it('never moves an order back to waiting for payment', async () => {
    let answer: (o: Order) => void = () => undefined;
    mockCheckPayment.mockReturnValueOnce(new Promise<Order>(r => (answer = r)));
    renderLoop();
    await flush();

    // The webhook confirmed it meanwhile (GET or socket wrote it)...
    act(() => {
      queryClient.setQueryData(KEY, CONFIRMED);
    });
    // ...then the older check answers "still pending".
    await act(async () => {
      answer(PENDING);
    });
    await flush();

    expect(queryClient.getQueryData(KEY)).toEqual(CONFIRMED);
  });

  it('cancels a GET still in flight so its older answer cannot land on top', async () => {
    const cancel = jest.spyOn(queryClient, 'cancelQueries');
    mockCheckPayment.mockResolvedValueOnce(CONFIRMED);
    renderLoop({ seed: null, initialReturn: 'success' });
    await flush();
    expect(cancel).toHaveBeenCalledWith({ queryKey: KEY });
    expect(queryClient.getQueryData(KEY)).toEqual(CONFIRMED);
  });
});

describe('session', () => {
  it('is settled once the first check answers, and a new return starts unsettled', async () => {
    let answer: (o: Order) => void = () => undefined;
    mockCheckPayment.mockReturnValueOnce(new Promise<Order>(r => (answer = r)));
    const { result } = renderLoop({ initialReturn: 'closed' });
    await flush();
    expect(result.current.session).toMatchObject({ kind: 'closed', settled: false });

    await act(async () => {
      answer(PENDING);
    });
    await flush();
    expect(result.current.session.settled).toBe(true);

    const firstId = result.current.session.id;
    mockCheckPayment.mockReturnValueOnce(new Promise(() => undefined));
    act(() => result.current.onReturn('success'));
    expect(result.current.session).toMatchObject({ kind: 'success', settled: false });
    expect(result.current.session.id).not.toBe(firstId);
  });

  it('is settled after a failed first check too: "not finished" must not wait forever', async () => {
    mockCheckPayment.mockRejectedValueOnce(networkError());
    const { result } = renderLoop({ initialReturn: 'closed' });
    await flush();
    expect(result.current.session.settled).toBe(true);
  });

  it('a new return restarts the quick checks', async () => {
    const { result } = renderLoop();
    await flush();
    await advance(1000 + 1000 + 2000 + 2000 + 3000); // now on the 5 s cadence
    const before = mockCheckPayment.mock.calls.length;

    act(() => result.current.onReturn('success'));
    await flush();
    expect(mockCheckPayment).toHaveBeenCalledTimes(before + 1);
    await advance(1000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(before + 2);
  });
});
