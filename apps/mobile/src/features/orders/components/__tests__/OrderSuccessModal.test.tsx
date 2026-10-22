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

import { orderDetailQueryKey } from '../../utils/orderQueryKeys';
import { OrderSuccessModal } from '../OrderSuccessModal';

import type { Order } from '../../types/order.types';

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
