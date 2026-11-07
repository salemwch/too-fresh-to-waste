/**
 * OrderSuccessModal: confirming the pickup from the post-checkout modal must
 * mark the order OrderDetails reads as stale, through the same query key
 * factory OrderDetails uses (`orderDetailQueryKey`), so going there next shows
 * the picked-up order, not the cached confirmed one. Asserted on the query
 * cache itself, not on a spy: a key that drifted from OrderDetails' would
 * leave that entry fresh and fail here.
 */

import { OrderStatus, PaymentStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';
import { recordServerTime, resetServerClock } from '@/services/serverClock';
import { expectUnclippedCodeField } from '@/test-utils/codeField';
import { givenPhone, type PhoneOptions } from '@/test-utils/fakeNotificationPhone';

import { orderDetailQueryKey } from '../../utils/orderQueryKeys';
import { OrderSuccessModal } from '../OrderSuccessModal';

import type { Order } from '../../types/order.types';

jest.mock(
  'react-native-permissions',
  () => jest.requireActual('@/test-utils/fakeNotificationPhone').permissionsModule,
);

const mockReport = jest.fn(() => Promise.resolve());
jest.mock('@/features/notifications/services/osPermissionReport', () => ({
  reportOsPermissionIfChanged: () => mockReport(),
}));

const mockConfirmPickup = jest.fn();
jest.mock('../../services/ordersService', () => ({
  ordersService: {
    confirmPickup: (...args: unknown[]) => mockConfirmPickup(...args),
  },
}));

const ORDER = {
  _id: 'order-7',
  orderNumber: 'ORD-7',
  establishmentId: 'est-1',
  status: OrderStatus.CONFIRMED,
  paymentStatus: PaymentStatus.PENDING,
  paymentProvider: 'cash',
  deliveryMode: 'pickup',
  items: [],
  expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  pickupDetails: {
    timeSlot: { startTime: '09:00', endTime: '18:00' },
    scheduledDate: '',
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
} as unknown as Order;

let queryClient: QueryClient;

beforeEach(() => {
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  mockConfirmPickup.mockReset();
  mockReport.mockClear();
  givenPhone({ state: 'granted' });
});

afterEach(() => {
  queryClient.clear();
});

const renderModal = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <OrderSuccessModal visible order={ORDER} onDismiss={jest.fn()} />
      </ThemeProvider>
    </QueryClientProvider>,
  );

const confirmWithCode = async (code: string) => {
  fireEvent.changeText(screen.getByPlaceholderText(en.orders.codePlaceholderDashes), code);
  await act(async () => {
    fireEvent.press(screen.getByRole('button', { name: en.orders.confirmPickupButton }));
  });
};

describe('the pickup code field', () => {
  it('shows the whole code: no Android padding clips it, and the box grows with the font', () => {
    renderModal();
    expectUnclippedCodeField(screen.getByPlaceholderText(en.orders.codePlaceholderDashes), {
      growsWithFont: true,
    });
  });
});

describe('confirming the pickup from the success modal', () => {
  it('marks the cached OrderDetails entry for this order stale', async () => {
    mockConfirmPickup.mockResolvedValue({ ...ORDER, status: OrderStatus.PICKED_UP });
    queryClient.setQueryData(orderDetailQueryKey('order-7'), ORDER);
    queryClient.setQueryData(orderDetailQueryKey('another-order'), ORDER);
    renderModal();

    await confirmWithCode('123456');

    await screen.findByText(en.orders.pickupConfirmed);
    expect(mockConfirmPickup).toHaveBeenCalledWith('order-7', { pickupCode: '123456' });
    await waitFor(() =>
      expect(queryClient.getQueryState(orderDetailQueryKey('order-7'))?.isInvalidated).toBe(true),
    );
    // Only this order: the others stay fresh.
    expect(queryClient.getQueryState(orderDetailQueryKey('another-order'))?.isInvalidated).toBe(
      false,
    );
  });

  it('leaves the cache alone when the code is refused', async () => {
    mockConfirmPickup.mockRejectedValue({ code: 'INVALID_CODE', message: 'x' });
    queryClient.setQueryData(orderDetailQueryKey('order-7'), ORDER);
    renderModal();

    await confirmWithCode('000000');

    await waitFor(() => expect(mockConfirmPickup).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(en.orders.pickupConfirmed)).toBeNull();
    expect(queryClient.getQueryState(orderDetailQueryKey('order-7'))?.isInvalidated).toBe(false);
  });
});

/*
 * The modal opens on a cash order straight from checkout (pickup RESERVED,
 * delivery CONFIRMED) and on an online one once it is paid. A delivery order
 * is handed over by the driver, never with the shop's pickup code: offering
 * the code here let a customer close a delivery order at the counter.
 * Written out by hand, not with `canConfirmPickup`.
 */
describe('the pickup code, across every status and delivery mode', () => {
  const PICKUP_CONFIRMABLE: readonly OrderStatus[] = [
    OrderStatus.RESERVED,
    OrderStatus.CONFIRMED,
    OrderStatus.READY_FOR_PICKUP,
  ];

  describe.each([
    ['pickup', 'pickup', PICKUP_CONFIRMABLE],
    ['no deliveryMode (legacy pickup)', undefined, PICKUP_CONFIRMABLE],
    ['delivery', 'delivery', []],
  ] as const)('a %s order', (_label, deliveryMode, confirmable) => {
    it.each(Object.values(OrderStatus).filter(s => s !== OrderStatus.EXPIRED))('%s', status => {
      render(
        <QueryClientProvider client={queryClient}>
          <ThemeProvider>
            <OrderSuccessModal
              visible
              order={{ ...ORDER, status, deliveryMode } as Order}
              onDismiss={jest.fn()}
            />
          </ThemeProvider>
        </QueryClientProvider>,
      );

      const offered = (confirmable as readonly OrderStatus[]).includes(status);
      expect(screen.queryByPlaceholderText(en.orders.codePlaceholderDashes) !== null).toBe(offered);
      expect(screen.queryByRole('button', { name: en.orders.confirmPickupButton }) !== null).toBe(
        offered,
      );
    });
  });
});

describe('the code gate: four digits, or six for an order placed before the change', () => {
  const confirmButton = () => screen.getByRole('button', { name: en.orders.confirmPickupButton });
  const typeCode = (code: string) =>
    fireEvent.changeText(screen.getByPlaceholderText(en.orders.codePlaceholderDashes), code);

  it.each([
    ['', false],
    ['123', false],
    ['0427', true],
    ['12345', false],
    ['123456', true],
  ])('%p -> enabled %p', (code, enabled) => {
    renderModal();
    typeCode(code);
    expect(confirmButton().props['accessibilityState']?.disabled ?? false).toBe(!enabled);
  });

  // The cap lives in `toHandoverCodeInput`, after normalising: a native maxLength
  // would cut "١٢٣ ٤٥٦" (seven characters, six digits) before the app saw it.
  it('keeps all six digits of a paste with a space in it', async () => {
    mockConfirmPickup.mockResolvedValue({ ...ORDER, status: OrderStatus.PICKED_UP });
    renderModal();
    const field = screen.getByPlaceholderText(en.orders.codePlaceholderDashes);

    expect(field.props['maxLength']).toBeUndefined();
    await confirmWithCode('١٢٣ ٤٥٦');

    expect(mockConfirmPickup).toHaveBeenCalledWith('order-7', { pickupCode: '123456' });
  });

  it('sends a code typed in Arabic-Indic digits as ASCII', async () => {
    mockConfirmPickup.mockResolvedValue({ ...ORDER, status: OrderStatus.PICKED_UP });
    renderModal();

    await confirmWithCode('٠٤٢٧');

    expect(mockConfirmPickup).toHaveBeenCalledWith('order-7', { pickupCode: '0427' });
  });
});

/*
 * A delivery order shows, where a pickup shows the code entry, the code the
 * customer gives the driver at the door. Written out by hand over the enum.
 */
describe('the delivery code, across every status', () => {
  const SHOWN: readonly OrderStatus[] = [
    OrderStatus.PENDING,
    OrderStatus.CONFIRMED,
    OrderStatus.DRIVER_ASSIGNED,
    OrderStatus.OUT_FOR_DELIVERY,
  ];

  const renderOrder = (order: Order) =>
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderSuccessModal visible order={order} onDismiss={jest.fn()} />
        </ThemeProvider>
      </QueryClientProvider>,
    );

  it.each(Object.values(OrderStatus).filter(s => s !== OrderStatus.EXPIRED))(
    'a delivery order carrying its code, %s',
    status => {
      renderOrder({ ...ORDER, status, deliveryMode: 'delivery', deliveryCode: '0427' } as Order);

      const shown = SHOWN.includes(status);
      expect(screen.queryByText('0427') !== null).toBe(shown);
      expect(screen.queryByText(en.orders.deliveryCodeHint) !== null).toBe(shown);
      expect(screen.queryByPlaceholderText(en.orders.codePlaceholderDashes)).toBeNull();
    },
  );

  it('a pickup order never shows a delivery code, even if one arrived', () => {
    renderOrder({ ...ORDER, deliveryCode: '0427' } as Order);

    expect(screen.queryByText('0427')).toBeNull();
    expect(screen.getByPlaceholderText(en.orders.codePlaceholderDashes)).toBeTruthy();
  });

  it('an older API response without the code shows nothing, not a blank figure', () => {
    renderOrder({ ...ORDER, deliveryMode: 'delivery' } as Order);

    expect(screen.queryByTestId('delivery-code')).toBeNull();
    expect(screen.queryByText(en.orders.deliveryCodeHint)).toBeNull();
  });
});

describe("the pickup window, by the server's clock", () => {
  const SERVER = Date.parse('2026-10-22T10:00:00.000Z');

  afterEach(() => {
    resetServerClock();
    jest.restoreAllMocks();
  });

  it.each([
    ['an hour ahead', 60 * 60 * 1000, SERVER + 30 * 60 * 1000, false],
    ['an hour behind', -60 * 60 * 1000, SERVER - 60 * 1000, true],
  ])('phone %s: expired is what the server says', (_label, skew, expiresAtMs, expired) => {
    jest.spyOn(performance, 'now').mockReturnValue(1000);
    jest.spyOn(Date, 'now').mockReturnValue(SERVER + skew);
    recordServerTime({ timestamp: new Date(SERVER).toISOString() });

    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderSuccessModal
            visible
            order={{ ...ORDER, expiresAt: new Date(expiresAtMs).toISOString() } as Order}
            onDismiss={jest.fn()}
          />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByText(en.orders.orderExpired) !== null).toBe(expired);
    expect(screen.queryByPlaceholderText(en.orders.codePlaceholderDashes) !== null).toBe(!expired);
  });
});

/*
 * The same rule as the order screen (`isOrderExpired`), not one of its own. Past
 * `expiresAt`, written out by hand over the whole enum: an order handed over,
 * closed, waiting for its payment or out with the driver is not expired by the
 * clock. The modal used to read the clock alone, and said "Order expired" on all
 * of them.
 */
describe('past expiresAt, across every status', () => {
  const EXPIRED_ONCE_PAST: Record<OrderStatus, boolean> = {
    [OrderStatus.PENDING]: true,
    [OrderStatus.PENDING_PAYMENT]: false,
    [OrderStatus.RESERVED]: true,
    [OrderStatus.CONFIRMED]: true,
    [OrderStatus.READY_FOR_PICKUP]: true,
    [OrderStatus.DRIVER_ASSIGNED]: true,
    [OrderStatus.OUT_FOR_DELIVERY]: false,
    [OrderStatus.PICKED_UP]: false,
    [OrderStatus.COMPLETED]: false,
    [OrderStatus.DELIVERED]: false,
    [OrderStatus.CANCELLED]: false,
    [OrderStatus.EXPIRED]: true,
    [OrderStatus.REFUNDED]: false,
  };

  const renderPast = (overrides: Partial<Order>) =>
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderSuccessModal
            visible
            order={
              {
                ...ORDER,
                expiresAt: new Date(Date.now() - 60 * 60 * 1000).toISOString(),
                ...overrides,
              } as Order
            }
            onDismiss={jest.fn()}
          />
        </ThemeProvider>
      </QueryClientProvider>,
    );

  it.each(Object.values(OrderStatus))('%s', status => {
    renderPast({ status });

    expect(screen.queryByText(en.orders.orderExpired) !== null).toBe(EXPIRED_ONCE_PAST[status]);
  });

  it('a pickup order speaks of the pickup window', () => {
    renderPast({ status: OrderStatus.CONFIRMED });

    expect(screen.getByText(en.orders.pickupWindowEnded)).toBeTruthy();
  });

  it('a delivery order does not', () => {
    renderPast({ status: OrderStatus.CONFIRMED, deliveryMode: 'delivery' });

    expect(screen.getByText(en.orders.orderExpiredDeliveryMessage)).toBeTruthy();
    expect(screen.queryByText(en.orders.pickupWindowEnded)).toBeNull();
  });
});

describe('a locked delivery order', () => {
  it('does not show the code', () => {
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderSuccessModal
            visible
            order={
              {
                ...ORDER,
                deliveryMode: 'delivery',
                deliveryCode: '0427',
                pickupLocked: true,
              } as Order
            }
            onDismiss={jest.fn()}
          />
        </ThemeProvider>
      </QueryClientProvider>,
    );

    expect(screen.queryByText('0427')).toBeNull();
  });
});

describe('asking for notifications after the order, from a tap only', () => {
  const DELIVERY = { ...ORDER, deliveryMode: 'delivery' } as Order;

  const renderOrder = async (order: Order | null, loading = false) => {
    render(
      <QueryClientProvider client={queryClient}>
        <ThemeProvider>
          <OrderSuccessModal visible loading={loading} order={order} onDismiss={jest.fn()} />
        </ThemeProvider>
      </QueryClientProvider>,
    );
    await act(async () => {
      for (let i = 0; i < 5; i++) await new Promise(resolve => setTimeout(resolve, 0));
    });
  };

  describe.each([
    ['pickup', ORDER],
    ['delivery', DELIVERY],
  ])('a %s order', (_mode, order) => {
    it('askable: the order card; the tap asks Android once and reports the answer', async () => {
      const phone = givenPhone({ state: 'notAsked', answer: 'allow' });
      await renderOrder(order);
      expect(screen.getByText(en.notificationAccess.order.title)).toBeTruthy();
      expect(screen.getByText(en.notificationAccess.order.body)).toBeTruthy();
      expect(phone.dialogs).toBe(0);

      await act(async () => {
        fireEvent.press(screen.getByTestId('order-notification-access-allow'));
      });
      await waitFor(() => expect(mockReport).toHaveBeenCalledTimes(1));
      expect(phone.dialogs).toBe(1);
      await waitFor(() =>
        expect(screen.queryByTestId('order-notification-access')).not.toBeOnTheScreen(),
      );
    });

    it('blocked: "Open settings", no dialog', async () => {
      const phone = givenPhone({ api: 31, state: 'refusedForGood' });
      await renderOrder(order);
      expect(screen.getByTestId('order-notification-access-open-settings')).toBeTruthy();
      expect(phone.dialogs).toBe(0);
    });

    it.each<[string, PhoneOptions]>([
      ['allowed', { state: 'granted' }],
      ['unsupported', { state: 'notAsked', unsupported: true }],
    ])('%s: no card', async (_l, options) => {
      givenPhone(options);
      await renderOrder(order);
      expect(screen.queryByTestId('order-notification-access')).toBeNull();
    });
  });

  it('never asks while the order is still being placed', async () => {
    const phone = givenPhone({ state: 'notAsked' });
    await renderOrder(null, true);
    expect(screen.queryByTestId('order-notification-access')).toBeNull();
    expect(phone.dialogs).toBe(0);
  });
});
