/**
 * OrderDetails: the confirm-pickup section, across every order status and
 * every delivery mode.
 *
 * A delivery order is handed over by the driver at the door. The screen used
 * to offer the shop's pickup code on it in RESERVED / CONFIRMED /
 * READY_FOR_PICKUP, and a customer closed a delivery order at the counter
 * that way. The expected sets are written out by hand, not computed with
 * `canConfirmPickup`, so a screen that stops passing the order's
 * deliveryMode fails here even when the predicate's own suite is green.
 *
 * `expiresAt` is kept two hours ahead, so outside the EXPIRED status only
 * the "can confirm" arm decides whether the section renders.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { OrderDetailsScreen } from '../OrderDetailsScreen';

import type { Order } from '../../types/order.types';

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
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    getOrderById: (...args: unknown[]) => mockGetOrderById(...args),
    getIssue: jest.fn().mockResolvedValue(null),
    cancelOrder: jest.fn(),
    confirmPickup: jest.fn(),
    retryPayment: jest.fn(),
  },
}));

// The section itself has its own tests; here only whether it is mounted.
jest.mock('../../components/ConfirmPickupSection', () => {
  const { Text: MockText } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ConfirmPickupSection: () => <MockText testID='confirm-pickup-section'>confirm</MockText>,
  };
});

// Everything else the screen renders is out of scope here.
jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));
jest.mock('@/features/donations', () => ({
  useDonationStats: () => ({ data: undefined }),
}));
jest.mock('../../hooks/useOncePerOrderFlag', () => ({
  REVIEWED_ORDERS_KEY: 'reviewed_orders',
  AFTER_PICKUP_SHOWN_KEY: 'impact_shown_orders',
  useOncePerOrderFlag: () => [true, jest.fn()],
}));
jest.mock('../../hooks/usePaymentConfirmation', () => ({
  usePaymentConfirmation: () => ({
    session: { kind: null, id: 0, startedAt: 0, settled: false },
    onReturn: jest.fn(),
  }),
}));
jest.mock('../../components/ReviewModal', () => ({ ReviewModal: () => null }));
jest.mock('../../components/AfterPickupSheet', () => ({ AfterPickupSheet: () => null }));
jest.mock('../../components/ShareBagCard', () => ({ ShareBagCard: () => null }));
jest.mock('../../components/OrderSupportSection', () => ({ OrderSupportSection: () => null }));
jest.mock('../../components/PaymentStatusCard', () => ({ PaymentStatusCard: () => null }));
jest.mock('@/features/loyalty/components/WriteReviewSheet', () => ({
  WriteReviewSheet: () => null,
}));
jest.mock('@/features/loyalty/hooks/useSocialPostBox', () => ({
  SOCIAL_POST_BOX_KEY: ['loyalty', 'social-post-box'],
}));
jest.mock('../../components/KonnectPaymentSheet', () => ({ KonnectPaymentSheet: () => null }));
jest.mock('../../components/OrderDetailCards', () => ({
  OrderHeader: () => null,
  OrderItemsCard: () => null,
  OrderPricingCard: () => null,
  PickupDetailsCard: () => null,
}));
jest.mock('@/utils/analytics', () => ({ analytics: { trackPickupConfirmed: jest.fn() } }));

const iso = (ms: number) => new Date(ms).toISOString();

const makeOrder = (overrides: Partial<Order>): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-4821',
    establishmentId: 'est-1',
    items: [],
    status: OrderStatus.CONFIRMED,
    paymentStatus: PaymentStatus.PENDING,
    paymentProvider: 'cash',
    expiresAt: iso(Date.now() + 2 * 60 * 60 * 1000),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: iso(Date.now()),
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
    createdAt: iso(Date.now()),
    updatedAt: iso(Date.now()),
    ...overrides,
  }) as Order;

let queryClient: QueryClient;

const renderWith = async (order: Order) => {
  mockGetOrderById.mockResolvedValue(order);
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OrderDetailsScreen
          {...({
            navigation: { navigate: jest.fn(), goBack: jest.fn() },
            route: { key: 'OrderDetails', name: 'OrderDetails', params: { orderId: 'order-1' } },
          } as unknown as React.ComponentProps<typeof OrderDetailsScreen>)}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(en.common.goBack);
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
};

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
});

afterEach(() => {
  queryClient.clear();
});

const ALL_STATUSES = Object.values(OrderStatus);
const PICKUP_CONFIRMABLE: readonly OrderStatus[] = [
  OrderStatus.RESERVED,
  OrderStatus.CONFIRMED,
  OrderStatus.READY_FOR_PICKUP,
];

describe.each([
  ['pickup', { deliveryMode: 'pickup' as const }, PICKUP_CONFIRMABLE],
  ['no deliveryMode (legacy pickup)', {}, PICKUP_CONFIRMABLE],
  ['delivery', { deliveryMode: 'delivery' as const }, []],
] as const)('a %s order', (_label, mode, confirmable) => {
  it.each(ALL_STATUSES)('%s', async status => {
    await renderWith(makeOrder({ status, ...mode }));

    // An EXPIRED order mounts the section in its "order expired" state, in
    // every mode: that arm is `isOrderExpired`, not the confirm decision.
    const shown =
      (confirmable as readonly OrderStatus[]).includes(status) || status === OrderStatus.EXPIRED;
    expect(screen.queryByTestId('confirm-pickup-section') !== null).toBe(shown);
  });
});
