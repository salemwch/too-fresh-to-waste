/**
 * useCreateOrder — Unit Tests
 *
 * Covers the "intercept & retry" phone-verification flow, online vs cash
 * routing, and the user-facing error sanitisation that keeps raw backend text
 * off the screen.
 */

import { renderHook, act } from '@testing-library/react-native';

import { useCreateOrder } from '../useCreateOrder';

import type { CreateOrderDto } from '../../types/order.types';

const mockCreateOrder = jest.fn();

jest.mock('../../services/ordersService', () => ({
  ordersService: {
    createOrder: (...args: unknown[]) => mockCreateOrder(...args),
  },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() },
}));

const DTO: CreateOrderDto = {
  items: [{ offerId: 'offer-1', quantity: 1 }],
  establishmentId: 'est-1',
  pickupTimeSlot: { startTime: '14:00', endTime: '16:00' },
  pickupDate: new Date(Date.now() + 3600_000).toISOString(),
  paymentMethod: 'online',
} as CreateOrderDto;

beforeEach(() => mockCreateOrder.mockReset());

describe('useCreateOrder — success paths', () => {
  it('calls onSuccess and stores the order (online, with payUrl)', async () => {
    const order = {
      _id: 'o1',
      orderNumber: 'A1',
      payUrl: 'https://konnect.pay/x',
      pricing: { total: 12, currency: 'TND' },
    };
    mockCreateOrder.mockResolvedValue(order);
    const onSuccess = jest.fn();

    const { result } = renderHook(() => useCreateOrder({ onSuccess }));

    await act(async () => {
      await result.current.createOrder(DTO);
    });

    expect(onSuccess).toHaveBeenCalledWith(order);
    expect(result.current.order).toEqual(order);
    expect(result.current.error).toBeNull();
    expect(result.current.isLoading).toBe(false);
  });

  it('works for a cash order with no payUrl', async () => {
    const order = { _id: 'o2', orderNumber: 'A2', pricing: { total: 8, currency: 'TND' } };
    mockCreateOrder.mockResolvedValue(order);
    const onSuccess = jest.fn();

    const { result } = renderHook(() => useCreateOrder({ onSuccess }));
    await act(async () => {
      await result.current.createOrder({ ...DTO, paymentMethod: 'cash_on_pickup' });
    });

    expect(onSuccess).toHaveBeenCalledWith(order);
    expect(result.current.order).toEqual(order);
  });
});

describe('useCreateOrder — phone verification interception', () => {
  it('opens the modal with the backend flags and does NOT set an error or call onError', async () => {
    mockCreateOrder.mockRejectedValue({
      code: 'PHONE_VERIFICATION_REQUIRED',
      message: 'Phone verification required',
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
    });
    const onError = jest.fn();

    const { result } = renderHook(() => useCreateOrder({ onError }));

    let returned: unknown;
    await act(async () => {
      returned = await result.current.createOrder(DTO);
    });

    expect(returned).toBeNull();
    expect(result.current.error).toBeNull();
    expect(onError).not.toHaveBeenCalled();
    expect(result.current.phoneVerificationModal).toEqual({
      isVisible: true,
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
    });
  });

  it('retryOrderCreation re-submits the stored order data after verification', async () => {
    mockCreateOrder.mockRejectedValueOnce({
      code: 'PHONE_VERIFICATION_REQUIRED',
      requiresPhoneSetup: false,
      requiresPhoneVerification: true,
    });
    const successOrder = { _id: 'o3', orderNumber: 'A3', pricing: { total: 5, currency: 'TND' } };
    mockCreateOrder.mockResolvedValueOnce(successOrder);

    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(DTO);
    });

    let retried: unknown;
    await act(async () => {
      retried = await result.current.retryOrderCreation();
    });

    expect(retried).toEqual(successOrder);
    expect(mockCreateOrder).toHaveBeenCalledTimes(2);
    expect(mockCreateOrder).toHaveBeenLastCalledWith(DTO, undefined, expect.any(String));
    // Same order, so the same checkout attempt: the retry carries the first key.
    expect(mockCreateOrder.mock.calls[1]?.[2]).toBe(mockCreateOrder.mock.calls[0]?.[2]);
    expect(result.current.phoneVerificationModal.isVisible).toBe(false);
  });

  it('retryOrderCreation returns null when there is no pending order', async () => {
    const { result } = renderHook(() => useCreateOrder());

    let retried: unknown = 'sentinel';
    await act(async () => {
      retried = await result.current.retryOrderCreation();
    });

    expect(retried).toBeNull();
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });
});

describe('useCreateOrder — error sanitisation (no raw backend text on screen)', () => {
  it('maps a known backend phrase to friendly copy and calls onError, then rethrows', async () => {
    mockCreateOrder.mockRejectedValue(new Error('insufficient stock'));
    const onError = jest.fn();

    const { result } = renderHook(() => useCreateOrder({ onError }));

    await act(async () => {
      await expect(result.current.createOrder(DTO)).rejects.toThrow('insufficient stock');
    });

    expect(result.current.error).toBe(
      'Sorry, this item is no longer available in the requested quantity.',
    );
    expect(onError).toHaveBeenCalled();
  });

  it('replaces technical error text (internal/exception/null) with a generic message', async () => {
    mockCreateOrder.mockRejectedValue(new Error('Internal server error: cannot read null'));

    const { result } = renderHook(() => useCreateOrder());
    await act(async () => {
      await expect(result.current.createOrder(DTO)).rejects.toBeInstanceOf(Error);
    });

    expect(result.current.error).toBe('Something went wrong. Please try again.');
  });
});

describe('useCreateOrder - one order per checkout attempt (Idempotency-Key)', () => {
  /** The key the hook sent on call `n` (ordersService.createOrder's third argument). */
  const keyOf = (n: number): unknown => mockCreateOrder.mock.calls[n]?.[2];
  const CASH: CreateOrderDto = { ...DTO, paymentMethod: 'cash_on_pickup' } as CreateOrderDto;

  it('sends a UUID key with the order', async () => {
    mockCreateOrder.mockResolvedValue({ _id: 'o1' });
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(CASH);
    });

    expect(keyOf(0)).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('reuses the key when the order is retried after a timeout, so the API replays it', async () => {
    mockCreateOrder
      .mockRejectedValueOnce(new Error('Network timeout'))
      .mockResolvedValueOnce({ _id: 'o1' });
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(CASH).catch(() => undefined);
    });
    // The checkout rebuilds the request on every tap: a new pickupDate time
    // and maybe an edited note. Still the same order, so still the same key.
    await act(async () => {
      await result.current.createOrder({
        ...CASH,
        pickupDate: new Date(Date.parse(CASH.pickupDate) + 60_000).toISOString(),
        customerNotes: 'Running late',
      });
    });

    expect(keyOf(1)).toBe(keyOf(0));
  });

  it('keeps the key of an online order after it is created, so paying again reuses that order', async () => {
    mockCreateOrder.mockResolvedValue({ _id: 'o1', payUrl: 'https://konnect.pay/x' });
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(DTO);
    });
    // The payment failed or was dismissed; the customer taps confirm again.
    await act(async () => {
      await result.current.createOrder(DTO);
    });

    expect(keyOf(1)).toBe(keyOf(0));
  });

  it('gives the next checkout after a completed (cash) order a new key', async () => {
    mockCreateOrder.mockResolvedValue({ _id: 'o1' });
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(CASH);
    });
    await act(async () => {
      await result.current.createOrder(CASH);
    });

    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it.each<[string, Partial<CreateOrderDto>]>([
    ['the quantity', { items: [{ offerId: 'offer-1', quantity: 2 }] }],
    ['the payment method', { paymentMethod: 'cash_on_pickup' }],
    ['the pickup slot', { pickupTimeSlot: { startTime: '16:00', endTime: '18:00' } }],
    ['delivery instead of pickup', { deliveryMode: 'delivery' }],
  ])('uses a new key when %s changes, since that is a different order', async (_case, change) => {
    mockCreateOrder.mockRejectedValue(new Error('Network timeout'));
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(DTO).catch(() => undefined);
    });
    await act(async () => {
      await result.current
        .createOrder({ ...DTO, ...change } as CreateOrderDto)
        .catch(() => undefined);
    });

    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('drops the key the API refused as reused, so the next tap is a fresh attempt', async () => {
    mockCreateOrder.mockRejectedValueOnce(
      Object.assign(new Error('Already sent with different details'), {
        code: 'IDEMPOTENCY_KEY_REUSED',
      }),
    );
    mockCreateOrder.mockResolvedValueOnce({ _id: 'o1' });
    const { result } = renderHook(() => useCreateOrder());

    await act(async () => {
      await result.current.createOrder(CASH).catch(() => undefined);
    });
    await act(async () => {
      await result.current.createOrder(CASH);
    });

    expect(keyOf(1)).not.toBe(keyOf(0));
  });

  it('sends one request when the order is triggered twice while it is in flight', async () => {
    // The phone-number modal places the order without the button's press guard.
    let resolve: (value: unknown) => void = () => undefined;
    mockCreateOrder.mockReturnValue(new Promise(r => (resolve = r)));
    const onSuccess = jest.fn();
    const { result } = renderHook(() => useCreateOrder({ onSuccess }));

    let first: Promise<unknown> = Promise.resolve();
    let second: Promise<unknown> = Promise.resolve();
    act(() => {
      first = result.current.createOrder(CASH);
      second = result.current.createOrder(CASH);
    });
    await act(async () => {
      resolve({ _id: 'o1' });
      await Promise.all([first, second]);
    });

    expect(mockCreateOrder).toHaveBeenCalledTimes(1);
    expect(onSuccess).toHaveBeenCalledTimes(1);
  });
});
