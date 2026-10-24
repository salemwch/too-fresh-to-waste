/**
 * OrderDetails: when the order can be reviewed ("Rate your bag", and the sheet
 * that opens by itself after a short pause), across every order status of both
 * chains.
 *
 * A pickup order ends at PICKED_UP (or COMPLETED), a delivery order at
 * DELIVERED (CLAUDE.md, status chains). Both reached the customer, so both can
 * be reviewed. The table is written out by hand, not computed with the helper
 * the screen uses, so a screen that drifts from the rule fails here; and it is
 * keyed by the whole enum, so a status added later fails until someone decides
 * whether it can be reviewed.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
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
    getIssue: () => Promise.resolve(null),
    cancelOrder: jest.fn(),
    confirmPickup: jest.fn(),
    retryPayment: jest.fn(),
  },
}));

jest.mock('@/utils/toast', () => ({ showSuccessToast: jest.fn() }));

jest.mock('@/features/donations', () => ({
  ImpactMoment: () => null,
  useDonationStats: () => ({ data: undefined }),
}));

// "Reviewed" is per test; the impact moment is always already shown, so it
// never holds the review prompt back (that wait has its own reason to exist).
let mockReviewed = false;
const mockMarkReviewed = jest.fn();
jest.mock('../../hooks/useOncePerOrderFlag', () => ({
  REVIEWED_ORDERS_KEY: 'reviewed_orders',
  useOncePerOrderFlag: (key: string) =>
    key === 'reviewed_orders' ? [mockReviewed, mockMarkReviewed] : [true, jest.fn()],
}));
jest.mock('../../hooks/usePaymentConfirmation', () => ({
  usePaymentConfirmation: () => ({
    session: { kind: null, id: 0, startedAt: 0, settled: false },
    onReturn: jest.fn(),
  }),
}));

/** Stands in for the sheet: says whether it is open, and can report "reviewed". */
jest.mock('../../components/ReviewModal', () => {
  const RN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    ReviewModal: ({ visible, onSuccess }: { visible: boolean; onSuccess: () => void }) =>
      visible ? (
        <RN.Pressable accessibilityRole='button' onPress={onSuccess}>
          <RN.Text>review-sheet-open</RN.Text>
        </RN.Pressable>
      ) : null,
  };
});
jest.mock('../../components/KonnectPaymentSheet', () => ({ KonnectPaymentSheet: () => null }));
jest.mock('../../components/ConfirmPickupSection', () => ({ ConfirmPickupSection: () => null }));
jest.mock('../../components/OrderDetailCards', () => ({
  OrderHeader: () => null,
  OrderItemsCard: () => null,
  OrderPricingCard: () => null,
  PickupDetailsCard: () => null,
}));
jest.mock('@/utils/analytics', () => ({ analytics: { trackPickupConfirmed: jest.fn() } }));

/** Can an order in this status be reviewed? Decided by hand, per status. */
const CAN_REVIEW: Record<OrderStatus, boolean> = {
  [OrderStatus.PENDING]: false,
  [OrderStatus.PENDING_PAYMENT]: false,
  [OrderStatus.RESERVED]: false,
  [OrderStatus.CONFIRMED]: false,
  [OrderStatus.READY_FOR_PICKUP]: false,
  [OrderStatus.PICKED_UP]: true,
  [OrderStatus.COMPLETED]: true,
  [OrderStatus.DRIVER_ASSIGNED]: false,
  [OrderStatus.OUT_FOR_DELIVERY]: false,
  [OrderStatus.DELIVERED]: true,
  [OrderStatus.CANCELLED]: false,
  [OrderStatus.EXPIRED]: false,
  [OrderStatus.REFUNDED]: false,
};

const DELIVERY_STATUSES: ReadonlySet<string> = new Set([
  OrderStatus.DRIVER_ASSIGNED,
  OrderStatus.OUT_FOR_DELIVERY,
  OrderStatus.DELIVERED,
]);

const iso = (offsetMin: number) => new Date(Date.now() + offsetMin * 60_000).toISOString();

const makeOrder = (status: OrderStatus): Order =>
  ({
    _id: 'order-1',
    orderNumber: 'ORD-4821',
    establishmentId: 'est-1',
    items: [],
    status,
    paymentStatus: PaymentStatus.PAID,
    paymentProvider: 'cash',
    deliveryMode: DELIVERY_STATUSES.has(status) ? 'delivery' : 'pickup',
    expiresAt: iso(120),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: iso(0),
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
    createdAt: iso(-15),
    updatedAt: iso(-10),
  }) as unknown as Order;

let queryClient: QueryClient;

const renderWith = async (status: OrderStatus) => {
  mockGetOrderById.mockResolvedValue(makeOrder(status));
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

/** The sheet opens by itself 800 ms after the order loads; wait past that. */
const pastAutoPrompt = () =>
  act(async () => {
    await new Promise(resolve => setTimeout(resolve, 1000));
  });

const RATE_BAG = new RegExp(en.orders.rateBag);

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
  mockMarkReviewed.mockReset();
  mockReviewed = false;
});

afterEach(() => {
  queryClient.clear();
});

it('the table covers every OrderStatus', () => {
  expect(Object.keys(CAN_REVIEW).sort()).toEqual([...Object.values(OrderStatus)].sort());
});

describe.each(Object.values(OrderStatus))('an order %s, not reviewed on this phone', status => {
  const expected = CAN_REVIEW[status];

  it(`${expected ? 'offers' : 'does not offer'} "Rate your bag" and ${
    expected ? 'opens' : 'does not open'
  } the review sheet by itself`, async () => {
    await renderWith(status);

    expect(screen.queryByText(RATE_BAG) !== null).toBe(expected);

    await pastAutoPrompt();
    expect(screen.queryByText('review-sheet-open') !== null).toBe(expected);
  });
});

describe.each(Object.values(OrderStatus).filter(status => CAN_REVIEW[status]))(
  'an order %s already reviewed on this phone',
  status => {
    it('offers nothing and opens nothing', async () => {
      mockReviewed = true;
      await renderWith(status);

      expect(screen.queryByText(RATE_BAG)).toBeNull();
      await pastAutoPrompt();
      expect(screen.queryByText('review-sheet-open')).toBeNull();
    });
  },
);

it('a delivered order the sheet reports reviewed (posted, queued, or already reviewed) is marked on this phone', async () => {
  await renderWith(OrderStatus.DELIVERED);

  fireEvent.press(screen.getByText(RATE_BAG));
  fireEvent.press(screen.getByText('review-sheet-open'));

  expect(mockMarkReviewed).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('review-sheet-open')).toBeNull();
});
