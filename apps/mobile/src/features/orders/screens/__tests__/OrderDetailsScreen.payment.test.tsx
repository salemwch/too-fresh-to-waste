/**
 * OrderDetails after an online (Konnect) payment: everything the customer can
 * see between leaving the payment page and the order being confirmed or
 * closed. The confirmation loop, the status card and the success moment are
 * all real; only the network (ordersService) and unrelated sections are mocked.
 *
 * The owner's rules, each pinned below:
 * - a confirmation in the first second shows success at once, with no
 *   reassuring "we are checking" copy ever shown;
 * - unconfirmed after ~10 s: reassuring copy that changes every ~4 s, and
 *   the checking goes on; slow is never failed, a network error neither;
 * - Konnect's fail page: the server decides. Closed -> "did not go through"
 *   and "Try again"; completed after all -> success;
 * - closing the page: "not finished", minutes left by the server's clock,
 *   "Continue payment";
 * - past the payment deadline by the server's clock but still open: still
 *   confirming, never "expired". "Expired" only when the server says so.
 *
 * Timers are fake here (the 10 s and 4 s and the check backoff are the point);
 * `advance` lets React Query's own timers and promises run with them.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { recordServerTime, resetServerClock } from '@/services/serverClock';

import { OrderDetailsScreen } from '../OrderDetailsScreen';

import type { Order } from '../../types/order.types';
import type { PaymentReturn } from '@/navigation/types';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

let mockFocused = true;
jest.mock('@react-navigation/native', () => ({
  useFocusEffect: () => undefined,
  useIsFocused: () => mockFocused,
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

const mockGetOrderById = jest.fn();
const mockCheckPayment = jest.fn();
const mockRetryPayment = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
    checkPayment: (...args: unknown[]) => mockCheckPayment(...args),
    retryPayment: (...args: unknown[]) => mockRetryPayment(...args),
    getIssue: jest.fn().mockResolvedValue(null),
    cancelOrder: jest.fn(),
    confirmPickup: jest.fn(),
  },
}));

jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));
jest.mock('@/utils/analytics', () => ({ analytics: { trackPickupConfirmed: jest.fn() } }));
jest.mock('@/features/donations', () => ({
  useDonationStats: () => ({ data: undefined }),
}));

// Per-order flags in memory, so "once per order" is real within a test.
const mockFlags = new Set<string>();
jest.mock('../../hooks/useOncePerOrderFlag', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    REVIEWED_ORDERS_KEY: 'reviewed_orders',
    AFTER_PICKUP_SHOWN_KEY: 'impact_shown_orders',
    useOncePerOrderFlag: (key: string, id: string): [boolean, () => void] => {
      const [value, setValue] = mockReact.useState(() => mockFlags.has(`${key}:${id}`));
      const mark = mockReact.useCallback(() => {
        mockFlags.add(`${key}:${id}`);
        setValue(true);
      }, [key, id]);
      return [value, mark];
    },
  };
});

// The success moment: visible or not is what matters here.
jest.mock('../../components/OrderSuccessModal', () => {
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    OrderSuccessModal: ({ visible, onDismiss }: { visible: boolean; onDismiss: () => void }) =>
      visible
        ? mockReact.createElement(
            mockRN.Pressable,
            { testID: 'payment-success-modal', onPress: onDismiss },
            mockReact.createElement(mockRN.Text, null, 'success'),
          )
        : null,
  };
});

// The payment page: its result is driven by the test.
let mockSheetResult: ((r: PaymentReturn) => void) | null = null;
jest.mock('../../components/KonnectPaymentSheet', () => ({
  KonnectPaymentSheet: ({ onResult }: { onResult: (r: PaymentReturn) => void }) => {
    mockSheetResult = onResult;
    return null;
  },
}));

jest.mock('../../components/ReviewModal', () => ({ ReviewModal: () => null }));
jest.mock('../../components/AfterPickupSheet', () => ({ AfterPickupSheet: () => null }));
jest.mock('../../components/ShareBagCard', () => ({ ShareBagCard: () => null }));
jest.mock('@/features/loyalty/components/WriteReviewSheet', () => ({
  WriteReviewSheet: () => null,
}));
jest.mock('@/features/loyalty/hooks/useSocialPostBox', () => ({
  SOCIAL_POST_BOX_KEY: ['loyalty', 'social-post-box'],
}));
jest.mock('../../components/ConfirmPickupSection', () => {
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  const mockReact = jest.requireActual<typeof import('react')>('react');
  return {
    ConfirmPickupSection: () =>
      mockReact.createElement(mockRN.View, { testID: 'confirm-pickup-section' }),
  };
});
jest.mock('../../components/OrderDetailCards', () => ({
  OrderHeader: () => null,
  OrderItemsCard: () => null,
  OrderPricingCard: () => null,
  PickupDetailsCard: () => null,
}));

const NOW = Date.parse('2026-10-22T10:00:00.000Z');
const MIN = 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-77',
    establishmentId: 'est-1',
    items: [{ offerId: 'offer-9', offerTitle: 'Bag', quantity: 2 }],
    status: OrderStatus.PENDING_PAYMENT,
    paymentStatus: PaymentStatus.PENDING,
    paymentProvider: 'konnect',
    deliveryMode: 'pickup',
    paymentExpiresAt: iso(NOW + 8 * MIN),
    expiresAt: iso(NOW + 120 * MIN),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: iso(NOW),
      qrCode: '',
    },
    pricing: {
      subtotal: 10,
      discountAmount: 0,
      taxAmount: 0,
      deliveryFee: 0,
      total: 10,
      currency: 'TND',
    },
    donationAmount: 0,
    createdAt: iso(NOW - 2 * MIN),
    updatedAt: iso(NOW - 2 * MIN),
    ...overrides,
  }) as Order;

const PENDING = makeOrder();
const CONFIRMED = makeOrder({
  status: OrderStatus.RESERVED,
  paymentStatus: PaymentStatus.PAID,
  paidAt: iso(NOW),
});
const CLOSED = makeOrder({ status: OrderStatus.EXPIRED, paymentStatus: PaymentStatus.FAILED });

const networkError = () => Object.assign(new Error('Network Error'), { isNetworkFailure: true });

const CHECKING_COPY = [
  en.payment.checkingMessage1,
  en.payment.checkingMessage2,
  en.payment.checkingMessage3,
  en.payment.checkingMessage4,
  en.payment.checkingBody,
];

const mockNavigate = jest.fn();
let queryClient: QueryClient;

const renderScreen = (paymentReturn?: PaymentReturn) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OrderDetailsScreen
          {...({
            navigation: { navigate: mockNavigate, goBack: jest.fn() },
            route: {
              key: 'OrderDetails',
              name: 'OrderDetails',
              params: { orderId: 'order-1', ...(paymentReturn ? { paymentReturn } : {}) },
            },
          } as unknown as React.ComponentProps<typeof OrderDetailsScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );

/**
 * The monotonic clock the server time runs on. The React Native jest preset
 * makes `performance.now` real time, which fake timers do not move, so it is
 * driven here: forward with `advance`, untouched by `jest.setSystemTime` (the
 * phone's clock), exactly as on a device.
 */
let monotonic = 0;

const advance = async (ms: number) => {
  monotonic += ms;
  await act(async () => {
    await jest.advanceTimersByTimeAsync(ms);
  });
};

/** Advances in small steps, failing the moment any reassuring copy appears. */
const advanceWithoutCheckingCopy = async (ms: number, step = 250) => {
  for (let elapsed = 0; elapsed < ms; elapsed += step) {
    await advance(step);
    for (const text of CHECKING_COPY) expect(screen.queryByText(text)).toBeNull();
  }
};

const noFailureCopy = () => {
  for (const text of [
    en.payment.failedTitle,
    en.payment.failedBody,
    en.payment.expiredTitle,
    en.payment.expiredBody,
    en.orders.paymentWindowExpired,
  ]) {
    expect(screen.queryByText(text)).toBeNull();
  }
};

beforeEach(() => {
  jest.useFakeTimers({ now: NOW });
  monotonic = 0;
  jest.spyOn(performance, 'now').mockImplementation(() => monotonic);
  resetServerClock();
  recordServerTime({ timestamp: iso(NOW) });
  mockFocused = true;
  mockFlags.clear();
  mockSheetResult = null;
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset().mockResolvedValue(PENDING);
  mockCheckPayment.mockReset().mockResolvedValue(PENDING);
  mockRetryPayment.mockReset().mockResolvedValue({ payUrl: 'https://konnect.pay/retry' });
  mockNavigate.mockReset();
});

afterEach(() => {
  queryClient.clear();
  jest.clearAllTimers();
  jest.useRealTimers();
  jest.restoreAllMocks();
  resetServerClock();
});

describe('back from the success page', () => {
  it('confirmed in the first second: success at once, no reassuring copy ever', async () => {
    mockCheckPayment.mockResolvedValue(CONFIRMED);
    renderScreen('success');

    await advanceWithoutCheckingCopy(1000);
    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);

    // And nothing turns up later either: the loop has stopped.
    await advanceWithoutCheckingCopy(15_000, 1000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
  });

  it('confirmed after 15 s: quiet first, reassuring from ~10 s, rotating, then success', async () => {
    let confirmed = false;
    mockCheckPayment.mockImplementation(() => Promise.resolve(confirmed ? CONFIRMED : PENDING));
    renderScreen('success');

    await advance(500);
    expect(screen.getByText(en.payment.confirmingTitle)).toBeTruthy();
    await advanceWithoutCheckingCopy(9000);

    await advance(1000); // ~10.5 s
    expect(screen.getByText(en.payment.checkingMessage1)).toBeTruthy();
    expect(screen.getByText(en.payment.checkingBody)).toBeTruthy();
    expect(screen.queryByText(en.payment.confirmingTitle)).toBeNull();

    await advance(4000); // ~14.5 s: the message changed
    expect(screen.getByText(en.payment.checkingMessage2)).toBeTruthy();
    expect(screen.queryByText(en.payment.checkingMessage1)).toBeNull();
    noFailureCopy();

    confirmed = true;
    await advance(5000);
    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
    expect(screen.queryByTestId('payment-checking-card')).toBeNull();
    const calls = mockCheckPayment.mock.calls.length;
    await advance(30_000);
    expect(mockCheckPayment).toHaveBeenCalledTimes(calls);
  });

  it('keeps rotating through every message and back', async () => {
    renderScreen('success');
    await advance(10_100);
    const seen: string[] = [];
    for (let i = 0; i < 5; i += 1) {
      const shown = [1, 2, 3, 4]
        .map(n => en.payment[`checkingMessage${n}` as 'checkingMessage1'])
        .find(text => screen.queryByText(text) !== null);
      seen.push(shown ?? 'none');
      await advance(4000);
    }
    expect(seen).toEqual([
      en.payment.checkingMessage1,
      en.payment.checkingMessage2,
      en.payment.checkingMessage3,
      en.payment.checkingMessage4,
      en.payment.checkingMessage1,
    ]);
  });

  it('network errors keep checking and never show failure copy', async () => {
    mockCheckPayment.mockRejectedValue(networkError());
    renderScreen('success');

    await advance(30_000);
    expect(screen.getByTestId('payment-checking-card')).toBeTruthy();
    expect(screen.getByText(en.payment.checkingBody)).toBeTruthy();
    noFailureCopy();
    // 1 at once + 1, 1, 2, 2, 3 s + every 5 s: well past five checks in 30 s.
    expect(mockCheckPayment.mock.calls.length).toBeGreaterThan(5);
  });

  it('the success moment shows once per order, not again after it was dismissed', async () => {
    mockCheckPayment.mockResolvedValue(CONFIRMED);
    const first = renderScreen('success');
    await advance(500);
    fireEvent.press(screen.getByTestId('payment-success-modal'));
    expect(screen.queryByTestId('payment-success-modal')).toBeNull();
    first.unmount();

    queryClient.clear();
    mockGetOrderById.mockResolvedValue(CONFIRMED);
    renderScreen('success');
    await advance(500);
    expect(screen.queryByTestId('payment-success-modal')).toBeNull();
  });
});

describe("back from Konnect's fail page", () => {
  it('closed by the server: "did not go through", food back on sale, Try again opens checkout', async () => {
    mockCheckPayment.mockResolvedValue(CLOSED);
    renderScreen('failed');
    await advance(500);

    expect(mockCheckPayment).toHaveBeenCalledWith('order-1', 'failed');
    expect(screen.getByText(en.payment.failedTitle)).toBeTruthy();
    expect(screen.getByText(en.payment.failedBody)).toBeTruthy();
    expect(screen.queryByTestId('confirm-pickup-section')).toBeNull();
    expect(screen.queryByTestId('payment-success-modal')).toBeNull();

    fireEvent.press(screen.getByTestId('payment-try-again-button'));
    expect(mockNavigate).toHaveBeenCalledWith('Checkout', { offerId: 'offer-9', quantity: 2 });
  });

  it('Konnect says completed after all: success, no failure copy', async () => {
    mockCheckPayment.mockResolvedValue(CONFIRMED);
    renderScreen('failed');
    await advance(500);

    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
    noFailureCopy();
  });

  it('Konnect unreachable (still pending): keeps confirming, sending "failed" each time', async () => {
    renderScreen('failed');
    await advance(12_000);

    expect(screen.getByTestId('payment-checking-card')).toBeTruthy();
    noFailureCopy();
    expect(mockCheckPayment.mock.calls.every(c => c[1] === 'failed')).toBe(true);

    mockCheckPayment.mockResolvedValue(CLOSED);
    await advance(5000);
    expect(screen.getByText(en.payment.failedTitle)).toBeTruthy();
  });
});

describe('closed the payment page', () => {
  it('still open after the first check: not finished, minutes left by server time, Continue payment', async () => {
    renderScreen('closed');
    await advance(500);

    expect(mockCheckPayment).toHaveBeenCalledTimes(1);
    expect(screen.getByText(en.payment.notFinishedTitle)).toBeTruthy();
    expect(screen.getByText(/for 8 more minutes\./)).toBeTruthy();
    noFailureCopy();

    fireEvent.press(screen.getByText(en.payment.continuePayment));
    await advance(100);
    expect(mockRetryPayment).toHaveBeenCalledWith('order-1');
    expect(mockSheetResult).not.toBeNull();

    // Back from the page again, this time on the success page: confirming.
    mockCheckPayment.mockResolvedValue(CONFIRMED);
    act(() => mockSheetResult?.('success'));
    await advance(500);
    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
  });

  it('counts the minutes down by the server clock, not the phone clock', async () => {
    renderScreen('closed');
    await advance(500);
    expect(screen.getByText(/for 8 more minutes\./)).toBeTruthy();

    // The customer moves the phone clock; the minutes do not move with it.
    act(() => jest.setSystemTime(NOW + 60 * MIN));
    await advance(15_000);
    expect(screen.getByText(/for 8 more minutes\./)).toBeTruthy();

    await advance(60_000);
    expect(screen.getByText(/for 7 more minutes\./)).toBeTruthy();
  });

  it('keeps checking in the background and flips to success when the payment lands', async () => {
    renderScreen('closed');
    await advance(500);
    expect(screen.getByText(en.payment.notFinishedTitle)).toBeTruthy();

    mockCheckPayment.mockResolvedValue(CONFIRMED);
    await advance(1000);
    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
  });

  it('opening the payment page again fails: translated, kind, and the order is re-read', async () => {
    mockRetryPayment.mockRejectedValue(networkError());
    renderScreen('closed');
    await advance(500);
    const reads = mockGetOrderById.mock.calls.length;

    fireEvent.press(screen.getByText(en.payment.continuePayment));
    await advance(100);

    expect(screen.getByText(en.payment.openFailed)).toBeTruthy();
    expect(screen.queryByText('Network Error')).toBeNull();
    expect(mockGetOrderById.mock.calls.length).toBeGreaterThan(reads);
  });
});

describe('opened with no return from the payment page', () => {
  it('payment window open: awaiting payment with Pay now', async () => {
    renderScreen();
    await advance(500);
    expect(screen.getByText(en.orders.awaitingPayment)).toBeTruthy();
    expect(screen.getByText(en.orders.payNow)).toBeTruthy();
  });

  it('past the payment deadline by server time, still open: confirming, never "expired"', async () => {
    mockGetOrderById.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW - MIN) }));
    mockCheckPayment.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW - MIN) }));
    renderScreen();
    await advance(500);

    expect(screen.getByTestId('payment-checking-card')).toBeTruthy();
    expect(screen.getByText(en.payment.checkingBody)).toBeTruthy();
    noFailureCopy();
    expect(screen.queryByText(en.orders.payNow)).toBeNull();
  });

  it('a phone clock an hour ahead does not make an open window look passed', async () => {
    act(() => jest.setSystemTime(NOW + 60 * MIN));
    renderScreen();
    await advance(500);
    expect(screen.getByText(en.orders.awaitingPayment)).toBeTruthy();
    expect(screen.queryByTestId('payment-checking-card')).toBeNull();
  });

  it('a phone clock an hour behind does not keep a passed window open', async () => {
    mockGetOrderById.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW - MIN) }));
    mockCheckPayment.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW - MIN) }));
    act(() => jest.setSystemTime(NOW - 60 * MIN));
    renderScreen();
    await advance(500);
    expect(screen.getByTestId('payment-checking-card')).toBeTruthy();
    expect(screen.queryByText(en.orders.payNow)).toBeNull();
  });

  it('turns to confirming the moment the window passes while the screen is open', async () => {
    mockGetOrderById.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW + 20_000) }));
    mockCheckPayment.mockResolvedValue(makeOrder({ paymentExpiresAt: iso(NOW + 20_000) }));
    renderScreen();
    await advance(500);
    expect(screen.getByText(en.orders.awaitingPayment)).toBeTruthy();

    await advance(20_000);
    expect(screen.getByTestId('payment-checking-card')).toBeTruthy();
    noFailureCopy();
  });

  it('expired by the server: "not completed", Try again, and no pickup-code notice', async () => {
    mockGetOrderById.mockResolvedValue(CLOSED);
    renderScreen();
    await advance(500);

    expect(screen.getByText(en.payment.expiredTitle)).toBeTruthy();
    expect(screen.getByText(en.payment.expiredBody)).toBeTruthy();
    expect(screen.queryByTestId('confirm-pickup-section')).toBeNull();
    expect(mockCheckPayment).not.toHaveBeenCalled();
    fireEvent.press(screen.getByTestId('payment-try-again-button'));
    expect(mockNavigate).toHaveBeenCalledWith('Checkout', { offerId: 'offer-9', quantity: 2 });
  });

  it('a paid order that was never collected keeps the pickup-code notice', async () => {
    mockGetOrderById.mockResolvedValue(
      makeOrder({
        status: OrderStatus.EXPIRED,
        paymentStatus: PaymentStatus.PAID,
        paidAt: iso(NOW),
      }),
    );
    renderScreen();
    await advance(500);
    expect(screen.getByTestId('confirm-pickup-section')).toBeTruthy();
    expect(screen.queryByText(en.payment.expiredTitle)).toBeNull();
  });

  it('the webhook confirms it while the customer looks: success shows', async () => {
    renderScreen();
    await advance(500);
    expect(screen.getByText(en.orders.awaitingPayment)).toBeTruthy();

    mockCheckPayment.mockResolvedValue(CONFIRMED);
    await advance(1000);
    expect(screen.getByTestId('payment-success-modal')).toBeTruthy();
  });

  it('an order already paid before the screen opened shows no success moment', async () => {
    mockGetOrderById.mockResolvedValue(CONFIRMED);
    renderScreen();
    await advance(1000);
    expect(screen.queryByTestId('payment-success-modal')).toBeNull();
    expect(mockCheckPayment).not.toHaveBeenCalled();
  });

  it('checks nothing while the screen is not focused', async () => {
    mockFocused = false;
    renderScreen('success');
    await advance(20_000);
    expect(mockCheckPayment).not.toHaveBeenCalled();
  });
});
