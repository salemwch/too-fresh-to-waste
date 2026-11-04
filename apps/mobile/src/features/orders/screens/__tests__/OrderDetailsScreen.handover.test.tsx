/**
 * OrderDetails: how the handover shows on the order screen itself (owner rule
 * 2026-11-04: fewest screens, no extra step).
 *
 *   - A delivery order shows the code its customer gives the driver at the
 *     door, from creation until it is delivered or closed. A pickup order never
 *     does (the merchant holds that code), and an older API response without
 *     the field shows no card, never a blank one.
 *   - A handed-over order shows the success card in its own words: "Pickup
 *     confirmed!" at the counter, "Delivered!" at the door.
 *
 * Expected sets are written out by hand over the whole enum, not computed with
 * the helpers, so a screen that stops passing a field fails here even when the
 * helpers' own suite is green. The real DeliveryCodeCard renders; only the
 * code-entry section (its own suite) is a stub.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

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
jest.mock('../../components/OrderSuccessModal', () => ({ OrderSuccessModal: () => null }));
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

const HOUR = 60 * 60 * 1000;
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
    expiresAt: iso(Date.now() + 2 * HOUR),
    pickupDetails: {
      timeSlot: { startTime: '09:00', endTime: '18:00' },
      scheduledDate: iso(Date.now()),
      qrCode: '',
    },
    pricing: {
      subtotal: 10,
      discountAmount: 0,
      taxAmount: 0,
      deliveryFee: 2,
      total: 12,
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
  await screen.findByText(i18next.t('common.goBack'));
  await waitFor(() => expect(queryClient.isFetching()).toBe(0));
};

beforeAll(() => {
  i18next.addResourceBundle('fr', 'translation', fr, true, true);
  i18next.addResourceBundle('ar', 'translation', ar, true, true);
});

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockGetOrderById.mockReset();
});

afterEach(async () => {
  queryClient.clear();
  await i18next.changeLanguage('en');
});

const ALL_STATUSES = Object.values(OrderStatus);
const CODE = '0427';

const deliveryCodeShown = () => screen.queryByTestId('delivery-code') !== null;

describe('the delivery code card', () => {
  const SHOWN: readonly OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];

  describe('a delivery order carrying its code', () => {
    it.each(ALL_STATUSES)('%s', async status => {
      await renderWith(makeOrder({ status, deliveryMode: 'delivery', deliveryCode: CODE }));

      const shown = SHOWN.includes(status);
      expect(deliveryCodeShown()).toBe(shown);
      expect(screen.queryByText(CODE) !== null).toBe(shown);
      expect(screen.queryByText(en.orders.deliveryCodeHint) !== null).toBe(shown);
      // Never the shop's code entry on a delivery order: the driver types the code.
      if (shown) expect(screen.queryByTestId('confirm-pickup-section')).toBeNull();
    });
  });

  describe.each([
    ['a pickup order', { deliveryMode: 'pickup' as const }],
    ['an order with no deliveryMode (legacy pickup)', {}],
  ] as const)('%s, even if a code arrived', (_label, mode) => {
    it.each(ALL_STATUSES)('%s', async status => {
      await renderWith(makeOrder({ status, deliveryCode: CODE, ...mode }));

      expect(deliveryCodeShown()).toBe(false);
      expect(screen.queryByText(CODE)).toBeNull();
    });
  });

  // An API older than the handover-code change sends no deliveryCode.
  it.each([
    ['missing', {}],
    ['empty', { deliveryCode: '' }],
  ])('renders no card, not a blank one, when the code is %s', async (_label, field) => {
    await renderWith(
      makeOrder({ status: OrderStatus.OUT_FOR_DELIVERY, deliveryMode: 'delivery', ...field }),
    );

    expect(deliveryCodeShown()).toBe(false);
    expect(screen.queryByText(en.orders.deliveryCodeTitle)).toBeNull();
    expect(screen.queryByText(en.orders.deliveryCodeHint)).toBeNull();
  });

  // The server never expires an order out with the driver, so the clock must
  // not hide the code the customer still has to give, nor say "expired".
  it('stays up past expiresAt once the driver has the food', async () => {
    await renderWith(
      makeOrder({
        status: OrderStatus.OUT_FOR_DELIVERY,
        deliveryMode: 'delivery',
        deliveryCode: CODE,
        expiresAt: iso(Date.now() - HOUR),
      }),
    );

    expect(screen.getByText(CODE)).toBeTruthy();
    expect(screen.queryByTestId('confirm-pickup-section')).toBeNull();
  });

  // Before the driver has it, the order can still expire (the server's sweep
  // has just not run yet): the code is dead, so it is not offered beside
  // "order expired".
  it.each([OrderStatus.CONFIRMED, OrderStatus.DRIVER_ASSIGNED])(
    'is withdrawn past expiresAt while %s',
    async status => {
      await renderWith(
        makeOrder({
          status,
          deliveryMode: 'delivery',
          deliveryCode: CODE,
          expiresAt: iso(Date.now() - HOUR),
        }),
      );

      expect(deliveryCodeShown()).toBe(false);
      expect(screen.getByTestId('confirm-pickup-section')).toBeTruthy();
    },
  );

  it('keeps an old order six-digit code', async () => {
    await renderWith(
      makeOrder({
        status: OrderStatus.CONFIRMED,
        deliveryMode: 'delivery',
        deliveryCode: '123456',
      }),
    );

    expect(screen.getByText('123456')).toBeTruthy();
  });

  it('is read digit by digit by a screen reader', async () => {
    await renderWith(
      makeOrder({ status: OrderStatus.CONFIRMED, deliveryMode: 'delivery', deliveryCode: CODE }),
    );

    expect(
      screen.getByLabelText(en.orders.a11yDeliveryCode.replace('{{digits}}', '0 4 2 7')),
    ).toBeTruthy();
  });

  describe.each([
    ['fr', fr],
    ['ar', ar],
  ] as const)('in %s', (locale, bundle) => {
    it('gives the instruction in the customer language', async () => {
      await i18next.changeLanguage(locale);
      await renderWith(
        makeOrder({
          status: OrderStatus.OUT_FOR_DELIVERY,
          deliveryMode: 'delivery',
          deliveryCode: CODE,
        }),
      );

      expect(screen.getByText(bundle.orders.deliveryCodeTitle)).toBeTruthy();
      expect(screen.getByText(bundle.orders.deliveryCodeHint)).toBeTruthy();
      // The digits themselves are never translated or mirrored.
      expect(screen.getByText(CODE)).toBeTruthy();
    });
  });
});

describe('the received card', () => {
  const RECEIVED: Partial<Record<OrderStatus, string>> = {
    [OrderStatus.PICKED_UP]: en.orders.pickupConfirmed,
    [OrderStatus.COMPLETED]: en.orders.pickupConfirmed,
    [OrderStatus.DELIVERED]: en.orders.orderDelivered,
  };

  describe.each([
    ['pickup', 'pickup'],
    ['delivery', 'delivery'],
  ] as const)('a %s order', (_label, deliveryMode) => {
    it.each(ALL_STATUSES)('%s', async status => {
      await renderWith(makeOrder({ status, deliveryMode }));

      const expected = RECEIVED[status];
      expect(screen.queryByText(en.orders.pickupConfirmed) !== null).toBe(
        expected === en.orders.pickupConfirmed,
      );
      expect(screen.queryByText(en.orders.orderDelivered) !== null).toBe(
        expected === en.orders.orderDelivered,
      );
    });
  });

  // Handed over is handed over: a delivered order opened after its window is
  // not "expired".
  it.each([OrderStatus.DELIVERED, OrderStatus.PICKED_UP])(
    'a %s order opened past expiresAt shows no expiry notice',
    async status => {
      await renderWith(makeOrder({ status, expiresAt: iso(Date.now() - HOUR) }));

      expect(screen.queryByTestId('confirm-pickup-section')).toBeNull();
    },
  );

  it.each([
    ['fr', fr],
    ['ar', ar],
  ] as const)('says "Delivered" in %s', async (locale, bundle) => {
    await i18next.changeLanguage(locale);
    await renderWith(makeOrder({ status: OrderStatus.DELIVERED, deliveryMode: 'delivery' }));

    expect(screen.getByText(bundle.orders.orderDelivered)).toBeTruthy();
  });
});
