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
import {
  useActiveOrder,
  useFailDelivery,
  useMarkDelivered,
  useSendDriverReport,
} from '../useDriverOrders';

jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));

/** The next GPS answer: a fix, or the `{ code }` rejection getCurrentPositionOnce gives. */
const mockPosition = jest.fn();
jest.mock('@/services/location/getCurrentPositionOnce', () => ({
  getCurrentPositionOnce: (...args: unknown[]) => mockPosition(...args),
}));
const FIX = { latitude: 36.81, longitude: 10.18, accuracy: 12 };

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
  mockPosition.mockReset();
  mockPosition.mockResolvedValue(FIX);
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

/*
 * "Can't complete delivery": the GPS point goes with the failure when the
 * phone gives one, and the failure goes without it when it does not. A
 * delivery that cannot finish is never held back by GPS.
 */
describe('useFailDelivery', () => {
  const FAILURE = { reason: 'CUSTOMER_REFUSED', recovery: 'RECOVERABLE_PENDING' } as const;

  const fail = async () => {
    mockPost.mockResolvedValue(envelope(makeOutForDeliveryOrder({ status: 'cancelled' })));
    const { result } = renderHook(() => useFailDelivery(), { wrapper });
    act(() => result.current.mutate({ orderId: 'order-9', ...FAILURE }));
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
  };

  it('sends the failure with where the driver was', async () => {
    await fail();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', {
      ...FAILURE,
      lat: 36.81,
      lng: 10.18,
      accuracyMeters: 12,
    });
  });

  it.each([
    ['location refused', { code: 1, message: 'denied' }],
    ['no fix in time', { code: 3, message: 'timeout' }],
    ['location off', { code: 2, message: 'unavailable' }],
  ])('%s: sends the failure without a point', async (_label, positionError) => {
    mockPosition.mockRejectedValue(positionError);

    await fail();

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', FAILURE);
  });

  // The API refuses an accuracy outside 0..10 km: the point goes, the accuracy not.
  it.each([Number.NaN, -1, 10_001])('accuracy %p: sends the point without it', async accuracy => {
    mockPosition.mockResolvedValue({ ...FIX, accuracy });

    await fail();

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', {
      ...FAILURE,
      lat: 36.81,
      lng: 10.18,
    });
  });

  it.each([0, 10_000])('accuracy %p is kept (the API bounds, inclusive)', async accuracy => {
    mockPosition.mockResolvedValue({ ...FIX, accuracy });

    await fail();

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', {
      ...FAILURE,
      lat: 36.81,
      lng: 10.18,
      accuracyMeters: accuracy,
    });
  });

  // A coordinate the API would refuse would 400 the whole failure.
  it.each([
    ['latitude', { ...FIX, latitude: 91 }],
    ['longitude', { ...FIX, longitude: -181 }],
    ['NaN', { ...FIX, latitude: Number.NaN }],
  ])('a %s out of range: sends the failure without a point', async (_label, fix) => {
    mockPosition.mockResolvedValue(fix);

    await fail();

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', FAILURE);
  });

  it('a coordinate on the bound is kept', async () => {
    mockPosition.mockResolvedValue({ ...FIX, latitude: -90, longitude: 180 });

    await fail();

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/fail', {
      ...FAILURE,
      lat: -90,
      lng: 180,
      accuracyMeters: 12,
    });
  });

  it('reads the fix through the serialized single-shot helper, bounded', async () => {
    await fail();

    expect(mockPosition).toHaveBeenCalledTimes(1);
    expect(mockPosition).toHaveBeenCalledWith({
      enableHighAccuracy: true,
      timeoutMs: 10_000,
      maximumAgeMs: 30_000,
    });
  });

  it('empties the active order once failed', async () => {
    queryClient.setQueryData(ACTIVE_KEY, makeOutForDeliveryOrder());

    await fail();

    expect(queryClient.getQueryData(ACTIVE_KEY)).toBeNull();
  });
});

/*
 * "Report a problem": the order keeps its status. The point is required by
 * the API, so without one nothing is sent.
 */
describe('useSendDriverReport', () => {
  const REPORT = { id: 'report-1', kind: 'REPORT' };
  type Vars = Parameters<ReturnType<typeof useSendDriverReport>['mutate']>[0];
  // The sheet makes it; the hook sends it as given, on every retry.
  const ID = '3f0c8a52-6d1e-4b7a-9c2d-1e5f7a9b0c3d';

  const send = async (vars: Vars) => {
    const { result } = renderHook(() => useSendDriverReport(), { wrapper });
    act(() => result.current.mutate(vars));
    await waitFor(() => expect(result.current.isSuccess || result.current.isError).toBe(true));
    return result;
  };

  it('posts the id, the reason, the note and the point to that order', async () => {
    mockPost.mockResolvedValue(envelope(REPORT));

    const result = await send({
      orderId: 'order-9',
      clientReportId: ID,
      reason: 'OTHER',
      note: 'Gate locked',
    });

    expect(result.current.data).toEqual(REPORT);
    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/reports', {
      clientReportId: ID,
      reason: 'OTHER',
      note: 'Gate locked',
      lat: 36.81,
      lng: 10.18,
      accuracyMeters: 12,
    });
  });

  it('sends no note key when there is none (the API refuses a blank note)', async () => {
    mockPost.mockResolvedValue(envelope(REPORT));

    await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/order-9/reports', {
      clientReportId: ID,
      reason: 'STORE_CLOSED',
      lat: 36.81,
      lng: 10.18,
      accuracyMeters: 12,
    });
    // toHaveBeenCalledWith ignores an undefined key; the key itself must be absent.
    expect(Object.keys(mockPost.mock.calls[0]?.[1] as object)).not.toContain('note');
  });

  it('leaves the active order as it was: the order goes on', async () => {
    const order = makeOutForDeliveryOrder();
    queryClient.setQueryData(ACTIVE_KEY, order);
    mockPost.mockResolvedValue(envelope(REPORT));

    await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(queryClient.getQueryData(ACTIVE_KEY)).toEqual(order);
    expect(queryClient.getQueryState(ACTIVE_KEY)?.isInvalidated).toBe(false);
  });

  it.each([
    ['location refused', { code: 1, message: 'denied' }, true],
    ['no fix in time', { code: 3, message: 'timeout' }, false],
    ['location off', { code: 2, message: 'unavailable' }, false],
  ])('%s: sends nothing, and says which', async (_label, positionError, denied) => {
    mockPosition.mockRejectedValue(positionError);

    const result = await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(mockPost).not.toHaveBeenCalled();
    expect(result.current.error).toEqual({ kind: 'report-location', denied });
  });

  it('a coordinate out of range: sends nothing', async () => {
    mockPosition.mockResolvedValue({ ...FIX, longitude: 200 });

    const result = await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(mockPost).not.toHaveBeenCalled();
    expect(result.current.error).toEqual({ kind: 'report-location', denied: false });
  });

  it('passes a refusal through untouched (the sheet reads its status)', async () => {
    const limit = refusal(409, 'DRIVER_REPORT_LIMIT_REACHED');
    mockPost.mockRejectedValue(limit);

    const result = await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(result.current.error).toBe(limit);
  });

  // 404: the order moved on (an admin, a timeout). The screen follows the re-read.
  it.each([
    [404, true],
    [409, false],
    [500, false],
  ])('%p re-reads the active order: %p', async (status, reread) => {
    queryClient.setQueryData(ACTIVE_KEY, makeOutForDeliveryOrder());
    mockPost.mockRejectedValue(refusal(status, 'X'));

    await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(queryClient.getQueryState(ACTIVE_KEY)?.isInvalidated).toBe(reread);
  });

  it('a location refusal re-reads nothing', async () => {
    queryClient.setQueryData(ACTIVE_KEY, makeOutForDeliveryOrder());
    mockPosition.mockRejectedValue({ code: 1, message: 'denied' });

    await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(queryClient.getQueryState(ACTIVE_KEY)?.isInvalidated).toBe(false);
  });

  it('says its own failures (no second, generic toast)', async () => {
    mockPost.mockResolvedValue(envelope(REPORT));

    await send({ orderId: 'order-9', clientReportId: ID, reason: 'STORE_CLOSED' });

    expect(queryClient.getMutationCache().getAll()[0]?.options.meta).toEqual({
      ownErrorUi: true,
    });
  });
});
