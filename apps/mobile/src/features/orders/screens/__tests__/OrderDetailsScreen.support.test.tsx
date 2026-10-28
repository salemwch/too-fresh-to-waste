/**
 * OrderDetails: "Cancel order" and "Report a problem", across every order
 * status, both delivery modes, and either side of each deadline.
 *
 * The expected sets below are written out by hand from the owner's rules
 * (`.claude/work/order-issue-reports.md`), not computed with the shared
 * functions the screen uses, so a screen that drifted from those rules - or a
 * rule that changed without anyone deciding it - fails here.
 *
 * Only Date is faked: React Query schedules its own work on real timers.
 */

import { OrderIssueReason, OrderIssueStatus, OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { Alert } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import { recordServerTime, resetServerClock } from '@/services/serverClock';
import en from '@/i18n/locales/en.json';

import { OrderDetailsScreen } from '../OrderDetailsScreen';

import type { Order } from '../../types/order.types';
import type { AlertButton } from 'react-native';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  SafeAreaProvider: ({ children }: { children: React.ReactNode }) => children,
  SafeAreaView: ({ children }: { children: React.ReactNode }) => children,
}));

jest.mock('@react-navigation/native', () => ({
  useFocusEffect: () => undefined,
  useNavigation: () => ({ navigate: jest.fn(), goBack: jest.fn() }),
}));

// The real hook, without the barrel's persister / NetInfo platform setup.
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

const mockGetOrderById = jest.fn();
const mockGetIssue = jest.fn();
const mockCancelOrder = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
    getIssue: (...args: unknown[]) => mockGetIssue(...args),
    cancelOrder: (...args: unknown[]) => mockCancelOrder(...args),
    confirmPickup: jest.fn(),
    retryPayment: jest.fn(),
  },
}));

const mockToast = jest.fn();
jest.mock('@/utils/toast', () => ({
  showSuccessToast: (...args: unknown[]) => mockToast(...args),
}));

// Everything else the screen renders is out of scope here.
jest.mock('@/features/donations', () => ({
  useDonationStats: () => ({ data: undefined }),
}));
jest.mock('../../hooks/useOncePerOrderFlag', () => ({
  REVIEWED_ORDERS_KEY: 'reviewed_orders',
  AFTER_PICKUP_SHOWN_KEY: 'impact_shown_orders',
  useOncePerOrderFlag: () => [true, jest.fn()],
}));
// The payment loop has its own suite (OrderDetailsScreen.payment.test.tsx).
jest.mock('../../hooks/usePaymentConfirmation', () => ({
  usePaymentConfirmation: () => ({
    session: { kind: null, id: 0, startedAt: 0, settled: false },
    onReturn: jest.fn(),
  }),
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
jest.mock('../../components/KonnectPaymentSheet', () => ({ KonnectPaymentSheet: () => null }));
jest.mock('../../components/ConfirmPickupSection', () => ({ ConfirmPickupSection: () => null }));
jest.mock('../../components/OrderDetailCards', () => ({
  OrderHeader: () => null,
  OrderItemsCard: () => null,
  OrderPricingCard: () => null,
  PickupDetailsCard: () => null,
}));
jest.mock('@/utils/analytics', () => ({ analytics: { trackPickupConfirmed: jest.fn() } }));

const NOW = new Date('2026-10-21T12:00:00.000Z').getTime();
const MIN = 60 * 1000;
const iso = (ms: number) => new Date(ms).toISOString();

/** Paid online 10 min ago; picked up / delivered 1 h ago; expires in 2 h. */
const makeOrder = (overrides: Partial<Order> = {}): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-4821',
    establishmentId: 'est-1',
    items: [],
    status: OrderStatus.CONFIRMED,
    paymentStatus: PaymentStatus.PAID,
    paymentProvider: 'konnect',
    deliveryMode: 'pickup',
    paidAt: iso(NOW - 10 * MIN),
    pickedUpAt: iso(NOW - 60 * MIN),
    deliveredAt: iso(NOW - 60 * MIN),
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
    createdAt: iso(NOW - 15 * MIN),
    updatedAt: iso(NOW - 10 * MIN),
    ...overrides,
  }) as Order;

const mockNavigate = jest.fn();
let queryClient: QueryClient;

const renderScreen = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OrderDetailsScreen
          {...({
            navigation: { navigate: mockNavigate, goBack: jest.fn() },
            route: { key: 'OrderDetails', name: 'OrderDetails', params: { orderId: 'order-1' } },
          } as unknown as React.ComponentProps<typeof OrderDetailsScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );

/** Renders and waits until the order (and any report lookup) has settled. */
const renderWith = async (order: Order) => {
  mockGetOrderById.mockResolvedValue(order);
  renderScreen();
  await screen.findByText(en.common.goBack);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
};

beforeEach(() => {
  jest.useFakeTimers({
    now: NOW,
    doNotFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'setImmediate',
      'clearImmediate',
      'queueMicrotask',
      'nextTick',
      'requestAnimationFrame',
      'cancelAnimationFrame',
      'requestIdleCallback',
      'cancelIdleCallback',
      'hrtime',
      'performance',
    ],
  });
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
  mockGetIssue.mockReset().mockResolvedValue(null);
  mockCancelOrder.mockReset();
  mockToast.mockReset();
  mockNavigate.mockReset();
});

afterEach(() => {
  queryClient.clear();
  jest.useRealTimers();
  jest.restoreAllMocks();
});

// ---------------------------------------------------------------------------
// Per status
// ---------------------------------------------------------------------------

const ALL_STATUSES = Object.values(OrderStatus);

/** Pickup: cancellable before preparation; reportable when collected or never collected. */
const PICKUP_CANCEL = [OrderStatus.RESERVED, OrderStatus.CONFIRMED];
const PICKUP_REPORT = [
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
  OrderStatus.EXPIRED,
  OrderStatus.PICKED_UP,
  OrderStatus.COMPLETED,
  OrderStatus.DELIVERED,
];
/** Delivery: cancellable before a driver takes it; reportable once received. */
const DELIVERY_CANCEL = [OrderStatus.CONFIRMED];
const DELIVERY_REPORT = [OrderStatus.PICKED_UP, OrderStatus.COMPLETED, OrderStatus.DELIVERED];
/** Ended orders that may carry a report sent before they ended. */
const ENDED: readonly OrderStatus[] = [OrderStatus.CANCELLED, OrderStatus.REFUNDED];

describe.each([
  ['pickup', PICKUP_CANCEL, PICKUP_REPORT],
  ['delivery', DELIVERY_CANCEL, DELIVERY_REPORT],
] as const)('a %s order paid online 10 minutes ago', (deliveryMode, cancellable, reportable) => {
  it.each(ALL_STATUSES)('%s', async status => {
    await renderWith(makeOrder({ status, deliveryMode }));

    const canCancel = (cancellable as readonly OrderStatus[]).includes(status);
    const canReport = (reportable as readonly OrderStatus[]).includes(status);
    expect(screen.queryByTestId('order-cancel-button') !== null).toBe(canCancel);
    expect(screen.queryByTestId('order-report-button') !== null).toBe(canReport);
    // The report lookup is asked only for an order a report can exist on:
    // ten minutes after payment, the reportable ones, plus a cancelled or
    // refunded order, which may have been reported before it ended.
    const lookedUp = canReport || ENDED.includes(status);
    expect(mockGetIssue).toHaveBeenCalledTimes(lookedUp ? 1 : 0);
  });
});

// ---------------------------------------------------------------------------
// Time
// ---------------------------------------------------------------------------

describe('the cancel action', () => {
  it('shows the minutes left', async () => {
    await renderWith(makeOrder({ paidAt: iso(NOW - 25 * MIN) }));
    expect(screen.getByText(/for 5 minutes\./)).toBeTruthy();
  });

  it('uses the singular in the last minute', async () => {
    await renderWith(makeOrder({ paidAt: iso(NOW - 29.5 * MIN) }));
    expect(screen.getByText(/for 1 minute\./)).toBeTruthy();
  });

  it('is gone once 30 minutes have passed since payment', async () => {
    await renderWith(makeOrder({ paidAt: iso(NOW - 30 * MIN) }));
    expect(screen.queryByTestId('order-cancel-button')).toBeNull();
  });

  it('is never offered for a cash order', async () => {
    await renderWith(
      makeOrder({
        paymentProvider: 'cash',
        paymentStatus: PaymentStatus.PENDING,
        paidAt: undefined as unknown as string,
      }),
    );
    expect(screen.queryByTestId('order-cancel-button')).toBeNull();
  });

  it('is never offered for an order paid before paidAt existed', async () => {
    await renderWith(makeOrder({ paidAt: undefined as unknown as string }));
    expect(screen.queryByTestId('order-cancel-button')).toBeNull();
  });
});

describe('the report action', () => {
  it('is gone 24 hours after pickup, and nothing shows when no report was sent', async () => {
    await renderWith(
      makeOrder({
        status: OrderStatus.PICKED_UP,
        pickedUpAt: iso(NOW - 24 * 60 * MIN),
        deliveredAt: undefined as unknown as string,
      }),
    );
    expect(screen.queryByTestId('order-report-button')).toBeNull();
    expect(screen.queryByTestId('order-issue-reported-card')).toBeNull();
    // Still looked up: a report sent inside the window must stay visible.
    expect(mockGetIssue).toHaveBeenCalledTimes(1);
  });

  it('opens the report screen for this order', async () => {
    await renderWith(makeOrder({ status: OrderStatus.PICKED_UP }));
    fireEvent.press(screen.getByTestId('order-report-button'));
    expect(mockNavigate).toHaveBeenCalledWith('ReportProblem', { orderId: 'order-1' });
  });
});

// ---------------------------------------------------------------------------
// The phone's clock
// ---------------------------------------------------------------------------

/**
 * The customer can set the phone's clock to anything; the server enforces
 * both windows by its own. Once a response has carried the server's time
 * (here: NOW), the buttons follow it, wherever the phone's clock is.
 */
describe("the phone's clock does not decide the windows", () => {
  const HOUR = 60 * MIN;

  beforeEach(() => {
    recordServerTime({ timestamp: iso(NOW) });
  });
  afterEach(() => {
    resetServerClock();
  });

  it.each([
    ['an hour ahead', HOUR],
    ['an hour behind', -HOUR],
  ])('phone %s: cancel shows while the server says 5 minutes are left', async (_l, skew) => {
    jest.setSystemTime(NOW + skew);
    await renderWith(makeOrder({ paidAt: iso(NOW - 25 * MIN) }));
    expect(screen.getByTestId('order-cancel-button')).toBeTruthy();
    expect(screen.getByText(/for 5 minutes\./)).toBeTruthy();
  });

  it.each([
    ['an hour ahead', HOUR],
    ['an hour behind', -HOUR],
  ])('phone %s: no cancel once the server says 30 minutes have passed', async (_l, skew) => {
    jest.setSystemTime(NOW + skew);
    await renderWith(makeOrder({ paidAt: iso(NOW - 31 * MIN) }));
    expect(screen.queryByTestId('order-cancel-button')).toBeNull();
  });

  it.each([
    ['an hour ahead', HOUR],
    ['an hour behind', -HOUR],
  ])('phone %s: report shows 23 h after pickup by the server', async (_l, skew) => {
    jest.setSystemTime(NOW + skew);
    await renderWith(
      makeOrder({
        status: OrderStatus.PICKED_UP,
        pickedUpAt: iso(NOW - 23 * HOUR),
        deliveredAt: undefined as unknown as string,
      }),
    );
    expect(screen.getByTestId('order-report-button')).toBeTruthy();
  });

  it.each([
    ['an hour ahead', HOUR],
    ['an hour behind', -HOUR],
  ])('phone %s: no report 24.5 h after pickup by the server', async (_l, skew) => {
    jest.setSystemTime(NOW + skew);
    await renderWith(
      makeOrder({
        status: OrderStatus.PICKED_UP,
        pickedUpAt: iso(NOW - 24.5 * HOUR),
        deliveredAt: undefined as unknown as string,
      }),
    );
    expect(screen.queryByTestId('order-report-button')).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// Already reported / lookup states
// ---------------------------------------------------------------------------

describe('when a report exists', () => {
  it('shows the "team will reply by email" card instead of the button', async () => {
    mockGetIssue.mockResolvedValue({
      reason: OrderIssueReason.FOOD_SAFETY,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW - MIN),
    });
    await renderWith(makeOrder({ status: OrderStatus.PICKED_UP }));

    expect(screen.getByTestId('order-issue-reported-card')).toBeTruthy();
    expect(screen.getByText(en.orders.problemReportedBody)).toBeTruthy();
    expect(screen.queryByTestId('order-report-button')).toBeNull();
  });
});

describe('after the report window closed', () => {
  const REPORT = {
    reason: OrderIssueReason.FOOD_SAFETY,
    status: OrderIssueStatus.OPEN,
    createdAt: iso(NOW - 30 * 60 * MIN),
  };

  it.each([
    [
      'a bag picked up two days ago',
      makeOrder({
        status: OrderStatus.PICKED_UP,
        pickedUpAt: iso(NOW - 48 * 60 * MIN),
        deliveredAt: undefined as unknown as string,
      }),
    ],
    [
      'a delivery received two days ago',
      makeOrder({
        status: OrderStatus.DELIVERED,
        deliveryMode: 'delivery',
        pickedUpAt: undefined as unknown as string,
        deliveredAt: iso(NOW - 48 * 60 * MIN),
      }),
    ],
    [
      'a pickup that expired two days ago',
      makeOrder({ status: OrderStatus.EXPIRED, expiresAt: iso(NOW - 48 * 60 * MIN) }),
    ],
    [
      // Reported "shop closed", then the shop cancelled it.
      'an order cancelled after the report',
      makeOrder({ status: OrderStatus.CANCELLED, expiresAt: iso(NOW + 60 * MIN) }),
    ],
    [
      // Support accepted the report and refunded the bag.
      'a bag refunded after the report',
      makeOrder({ status: OrderStatus.REFUNDED, pickedUpAt: iso(NOW - 60 * MIN) }),
    ],
  ])('still shows the "reported" card for %s', async (_label, order) => {
    mockGetIssue.mockResolvedValue(REPORT);
    await renderWith(order);

    expect(screen.getByTestId('order-issue-reported-card')).toBeTruthy();
    expect(screen.getByText(en.orders.problemReportedBody)).toBeTruthy();
    expect(screen.queryByTestId('order-report-button')).toBeNull();
  });

  it.each([OrderStatus.PENDING_PAYMENT, OrderStatus.OUT_FOR_DELIVERY])(
    'does not look anything up for a %s order, which can never have had a report',
    async status => {
      await renderWith(makeOrder({ status, paidAt: iso(NOW - 48 * 60 * MIN) }));
      expect(mockGetIssue).not.toHaveBeenCalled();
      expect(screen.queryByTestId('order-support-section')).toBeNull();
    },
  );

  it.each([OrderStatus.CANCELLED, OrderStatus.REFUNDED])(
    'looks a %s order up, and shows nothing when no report was sent',
    async status => {
      await renderWith(makeOrder({ status }));
      expect(mockGetIssue).toHaveBeenCalledTimes(1);
      expect(screen.queryByTestId('order-issue-reported-card')).toBeNull();
      expect(screen.queryByTestId('order-report-button')).toBeNull();
    },
  );
});

describe('the report lookup', () => {
  it('hides the button while it runs, so it never flashes before the card', async () => {
    mockGetIssue.mockReturnValue(new Promise(() => undefined));
    mockGetOrderById.mockResolvedValue(makeOrder({ status: OrderStatus.PICKED_UP }));
    renderScreen();
    await screen.findByText(en.common.goBack);

    expect(screen.queryByTestId('order-report-button')).toBeNull();
    expect(screen.queryByTestId('order-issue-reported-card')).toBeNull();
  });

  it('still offers the button when it fails (the server refuses a duplicate)', async () => {
    mockGetIssue.mockRejectedValue(new Error('offline'));
    await renderWith(makeOrder({ status: OrderStatus.PICKED_UP }));
    expect(screen.getByTestId('order-report-button')).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Cancelling
// ---------------------------------------------------------------------------

/** Presses "Cancel order" and returns the confirmation's buttons. */
const openConfirmation = () => {
  const alert = jest.spyOn(Alert, 'alert').mockImplementation(() => undefined);
  fireEvent.press(screen.getByTestId('order-cancel-button'));
  expect(alert).toHaveBeenCalledTimes(1);
  const [title, , buttons] = alert.mock.calls[0] as [string, string, AlertButton[]];
  return { alert, title, buttons: buttons ?? [] };
};

describe('cancelling', () => {
  it('asks first, naming the order, with "keep" as the safe choice', async () => {
    await renderWith(makeOrder());
    const { title, buttons } = openConfirmation();

    expect(title).toBe('Cancel order #ORD-4821?');
    expect(buttons.map(b => [b.text, b.style])).toEqual([
      [en.orders.cancelConfirmKeep, 'cancel'],
      [en.orders.cancelConfirmYes, 'destructive'],
    ]);
    expect(mockCancelOrder).not.toHaveBeenCalled();
  });

  it('does nothing when the consumer keeps the order', async () => {
    await renderWith(makeOrder());
    const { buttons } = openConfirmation();
    buttons[0]?.onPress?.();
    expect(mockCancelOrder).not.toHaveBeenCalled();
  });

  it('cancels, confirms with a toast, and reloads the order', async () => {
    mockCancelOrder.mockResolvedValue(makeOrder({ status: OrderStatus.CANCELLED }));
    await renderWith(makeOrder());
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    expect(mockCancelOrder).toHaveBeenCalledWith('order-1');
    expect(mockToast).toHaveBeenCalledWith(
      en.orders.cancelSuccessTitle,
      en.orders.cancelSuccessBody,
    );
    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
  });

  it('puts the bags back on sale where they are shown: Home, Search, Favorites', async () => {
    mockCancelOrder.mockResolvedValue(makeOrder({ status: OrderStatus.CANCELLED }));
    await renderWith(makeOrder());
    // Seeded as those screens cache them.
    const lists = [
      ['offers', 'pickup-today', 20, '2026-10-28', undefined, undefined],
      ['nearbyOffers', 'offers', null],
      ['favorites', 'infinite', undefined],
    ];
    for (const key of lists) queryClient.setQueryData(key, []);
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(mockToast).toHaveBeenCalledTimes(1));
    for (const key of lists) {
      expect(queryClient.getQueryState(key)?.isInvalidated).toBe(true);
    }
  });

  it.each([
    ['CANCEL_WINDOW_CLOSED', en.orders.cancelErrorWindowClosed],
    ['SOMETHING_ELSE', en.orders.cancelErrorGeneric],
  ])('translates a %s refusal and reloads the order', async (code, message) => {
    mockCancelOrder.mockRejectedValue(Object.assign(new Error('server text'), { code }));
    await renderWith(makeOrder());
    const { alert, buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
    expect(alert).toHaveBeenLastCalledWith(en.orders.cancelFailedTitle, message);
    expect(mockToast).not.toHaveBeenCalled();
    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
  });

  it.each([
    ['ORDER_NOT_CANCELLABLE', 400],
    ['ORDER_OUT_FOR_DELIVERY', 409],
    ['CONFLICT', 409],
  ])(
    'a %s refusal says the order can no longer be cancelled, reloads it and hides the button',
    async (code, httpStatus) => {
      mockCancelOrder.mockRejectedValue(
        Object.assign(new Error('server text'), { code, httpStatus }),
      );
      await renderWith(makeOrder());
      const { alert, buttons } = openConfirmation();

      await act(async () => {
        buttons[1]?.onPress?.();
      });

      await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
      expect(alert).toHaveBeenLastCalledWith(
        en.orders.cancelFailedTitle,
        en.orders.cancelErrorNotCancellable,
      );
      await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      expect(screen.queryByTestId('order-cancel-button')).toBeNull();
    },
  );

  it('after a timeout says "check your connection", reloads the order and keeps the button', async () => {
    mockCancelOrder.mockRejectedValue(
      Object.assign(new Error('timeout of 10000ms exceeded'), { isNetworkFailure: true }),
    );
    await renderWith(makeOrder());
    const { alert, buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));
    expect(alert).toHaveBeenLastCalledWith(
      en.orders.cancelFailedTitle,
      en.orders.cancelErrorNetwork,
    );
    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    // Not a refusal: the window may still be open, so the button stays.
    expect(screen.getByTestId('order-cancel-button')).toBeTruthy();
  });

  it('shows the cancelled order when a timed-out cancel had in fact gone through', async () => {
    mockCancelOrder.mockRejectedValue(
      Object.assign(new Error('timeout'), { isNetworkFailure: true }),
    );
    await renderWith(makeOrder());
    mockGetOrderById.mockResolvedValue(makeOrder({ status: OrderStatus.CANCELLED }));
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
    // Not `toBeNull()`: inside waitFor every failed poll builds its message, and
    // toBeNull prints the element's whole React fiber graph. Late in this suite
    // that took seconds per poll, held the event loop, and kept the re-render
    // that removes the button from running, so the wait timed out.
    await waitFor(() => expect(screen.queryByTestId('order-cancel-button')).not.toBeOnTheScreen());
  });

  it('names both causes in the window-closed copy', () => {
    // CANCEL_WINDOW_CLOSED also answers an order already past a cancellable
    // status, so the copy must not only blame the 30 minutes.
    expect(en.orders.cancelErrorWindowClosed).toMatch(/30 minutes/);
    expect(en.orders.cancelErrorWindowClosed).toMatch(/prepared or delivered/);
  });

  it('hides the button when the server says the window closed, even if the phone clock disagrees', async () => {
    // The phone thinks 10 minutes have passed; the server, whose clock is
    // ahead, refuses. The refetch returns the same order, so only the
    // server's answer can take the button away.
    mockCancelOrder.mockRejectedValue(
      Object.assign(new Error('server text'), { code: 'CANCEL_WINDOW_CLOSED' }),
    );
    await renderWith(makeOrder());
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(screen.queryByTestId('order-cancel-button')).toBeNull();
  });

  it('shows the button again if the refetched order really changed', async () => {
    mockCancelOrder.mockRejectedValue(
      Object.assign(new Error('server text'), { code: 'CANCEL_WINDOW_CLOSED' }),
    );
    await renderWith(makeOrder());
    // The refetch brings a later payment time: a different order, so the
    // refusal no longer applies and the shared rule decides again.
    mockGetOrderById.mockResolvedValue(makeOrder({ paidAt: iso(NOW - 2 * MIN) }));
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await waitFor(() => expect(mockGetOrderById).toHaveBeenCalledTimes(2));
    await screen.findByText(/for 28 minutes\./);
    expect(screen.getByTestId('order-cancel-button')).toBeTruthy();
  });

  it('re-reads the report after a window-closed refusal', async () => {
    mockCancelOrder.mockRejectedValue(
      Object.assign(new Error('server text'), { code: 'CANCEL_WINDOW_CLOSED' }),
    );
    await renderWith(makeOrder());
    expect(screen.queryByTestId('order-issue-reported-card')).toBeNull();
    // Sent meanwhile from another device: only a fresh lookup can show it.
    mockGetIssue.mockResolvedValue({
      reason: OrderIssueReason.SHOP_CLOSED,
      status: OrderIssueStatus.OPEN,
      createdAt: iso(NOW),
    });
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    await screen.findByTestId('order-issue-reported-card');
  });
});

describe('cancelling twice', () => {
  it('disables the button while the request runs', async () => {
    mockCancelOrder.mockReturnValue(new Promise(() => undefined));
    await renderWith(makeOrder());
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });

    // React Query reports the pending state on its next notify, not inline.
    await waitFor(() =>
      expect(
        (
          screen.getByTestId('order-cancel-button').props as {
            accessibilityState?: { disabled?: boolean };
          }
        ).accessibilityState?.disabled,
      ).toBe(true),
    );
  });

  it('sends one request when the confirmation fires twice', async () => {
    // Two quick taps can open two dialogs before the first re-render; both
    // confirm buttons call the same handler.
    mockCancelOrder.mockReturnValue(new Promise(() => undefined));
    await renderWith(makeOrder());
    const { buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
      buttons[1]?.onPress?.();
    });

    expect(mockCancelOrder).toHaveBeenCalledTimes(1);
  });

  it('does not open another confirmation while a cancel is running', async () => {
    mockCancelOrder.mockReturnValue(new Promise(() => undefined));
    await renderWith(makeOrder());
    const { alert, buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });
    fireEvent.press(screen.getByTestId('order-cancel-button'));

    expect(alert).toHaveBeenCalledTimes(1);
  });

  it('ignores a second tap on the button made before the screen re-renders', async () => {
    mockCancelOrder.mockReturnValue(new Promise(() => undefined));
    await renderWith(makeOrder());
    const { alert, buttons } = openConfirmation();

    // Same tick: the button is not disabled yet, so only the in-flight guard
    // stands between this tap and a second confirmation.
    await act(async () => {
      buttons[1]?.onPress?.();
      fireEvent.press(screen.getByTestId('order-cancel-button'));
    });

    expect(alert).toHaveBeenCalledTimes(1);
    expect(mockCancelOrder).toHaveBeenCalledTimes(1);
  });

  it('allows a new attempt once the first one has failed', async () => {
    mockCancelOrder.mockRejectedValueOnce(Object.assign(new Error('x'), { code: 'SOMETHING' }));
    await renderWith(makeOrder());
    const { alert, buttons } = openConfirmation();

    await act(async () => {
      buttons[1]?.onPress?.();
    });
    await waitFor(() => expect(alert).toHaveBeenCalledTimes(2));

    mockCancelOrder.mockReturnValue(new Promise(() => undefined));
    await act(async () => {
      buttons[1]?.onPress?.();
    });
    expect(mockCancelOrder).toHaveBeenCalledTimes(2);
  });
});
