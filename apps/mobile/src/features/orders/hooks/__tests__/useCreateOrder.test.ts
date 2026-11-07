/**
 * useCreateOrder — Unit Tests
 *
 * Covers the "intercept & retry" phone-verification flow, online vs cash
 * routing, and what the checkout says when the API refuses an order: its own
 * coded text, in the viewer's language, or the generic copy - never English
 * picked by matching words.
 */

import { renderHook, act } from '@testing-library/react-native';

import i18n from '@/i18n';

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
      orderWaiting: true,
    });
  });

  it('asks for the number at checkout entry with no order waiting on it', () => {
    const { result } = renderHook(() => useCreateOrder());

    act(() => {
      result.current.openPhoneSetupModal();
    });

    expect(result.current.phoneVerificationModal).toEqual({
      isVisible: true,
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
      orderWaiting: false,
    });
    expect(mockCreateOrder).not.toHaveBeenCalled();
  });

  it('forgets the waiting order when the sheet closes', async () => {
    mockCreateOrder.mockRejectedValue({
      code: 'PHONE_VERIFICATION_REQUIRED',
      requiresPhoneSetup: true,
      requiresPhoneVerification: false,
    });
    const { result } = renderHook(() => useCreateOrder());
    await act(async () => {
      await result.current.createOrder(DTO);
    });

    act(() => {
      result.current.closePhoneVerificationModal();
    });

    expect(result.current.phoneVerificationModal.orderWaiting).toBe(false);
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

describe('useCreateOrder - what the checkout says when the order is refused', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  it.each(['en', 'fr', 'ar'])(
    'shows a refusal the API sent with its code as sent (%s), calls onError, then rethrows',
    async locale => {
      await i18n.changeLanguage(locale);
      // The API answers in the request's language; this stands for its catalog text.
      const refusal = Object.assign(new Error(`refusal in ${locale}`), {
        code: 'ORDER_OFFERS_UNAVAILABLE',
        httpStatus: 400,
      });
      mockCreateOrder.mockRejectedValue(refusal);
      const onError = jest.fn();

      const { result } = renderHook(() => useCreateOrder({ onError }));
      await act(async () => {
        await expect(result.current.createOrder(DTO)).rejects.toBe(refusal);
      });

      expect(result.current.error).toBe(`refusal in ${locale}`);
      expect(onError).toHaveBeenCalledWith(refusal);
    },
  );

  it('shows the connection copy ordersService gave a request the server never answered', async () => {
    await i18n.changeLanguage('ar');
    const unanswered = Object.assign(new Error('تعذّر الاتصال'), { isNetworkFailure: true });
    mockCreateOrder.mockRejectedValue(unanswered);

    const { result } = renderHook(() => useCreateOrder());
    await act(async () => {
      await expect(result.current.createOrder(DTO)).rejects.toBe(unanswered);
    });

    expect(result.current.error).toBe('تعذّر الاتصال');
  });

  const NOT_FROM_THE_API: Array<[string, unknown]> = [
    [
      'a reply with no code',
      Object.assign(new Error('Internal server error: cannot read null'), { httpStatus: 500 }),
    ],
    ['an error thrown in the app', new Error('Cannot read properties of undefined')],
    ['a code with no message', Object.assign(new Error(''), { code: 'ORDER_OFFERS_UNAVAILABLE' })],
    ['a rejection that is not an Error', 'boom'],
  ];

  describe.each(['en', 'fr', 'ar'])('in %s', locale => {
    it.each(NOT_FROM_THE_API)('replaces %s with the generic copy', async (_shape, rejection) => {
      await i18n.changeLanguage(locale);
      mockCreateOrder.mockRejectedValue(rejection);

      const { result } = renderHook(() => useCreateOrder());
      await act(async () => {
        await result.current.createOrder(DTO).catch(() => undefined);
      });

      expect(result.current.error).toBe(i18n.t('errors.generic'));
    });
  });

  it('gives each language its own generic copy, so the checks above cannot pass on English', async () => {
    const generic = new Set<string>();
    for (const locale of ['en', 'fr', 'ar']) {
      await i18n.changeLanguage(locale);
      generic.add(i18n.t('errors.generic'));
    }

    expect(generic.size).toBe(3);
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
