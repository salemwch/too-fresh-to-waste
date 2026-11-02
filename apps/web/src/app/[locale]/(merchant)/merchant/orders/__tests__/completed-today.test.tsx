import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { OrdersPage } from '@/components/dashboard/merchant/orders/orders-page';
import { MISSING_COUNT } from '@/lib/format';
import en from '@/messages/en.json';
import type { MerchantOrder, OrderStatus } from '@/types/dashboard';

/**
 * Orders page, "Completed Today". It counted the loaded page of orders whose
 * status was the legacy `completed` and whose `updatedAt` fell on the
 * browser's day; the list does not even carry `updatedAt`, so a merchant who
 * handed over two bags today read 0. The figure now comes from the earnings
 * summary for 'today' (handed over on the Tunis day, every establishment
 * order, no 50-row page), and while that is loading or has failed the chip
 * shows the missing-count placeholder, never an invented 0.
 */

const mockUseSalesSummary = jest.fn();
jest.mock('@/hooks/use-merchant-sales', () => ({
  useSalesSummary: (...args: unknown[]) => mockUseSalesSummary(...args),
}));

const mockOrders: MerchantOrder[] = [];
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  ...jest.requireActual('@/hooks/use-merchant-dashboard'),
  useMerchantOrders: () => ({ data: { orders: mockOrders }, isLoading: false }),
  useOrderDetail: () => ({ data: undefined, isLoading: false }),
  useCancelOrder: () => ({ mutate: jest.fn(), isPending: false }),
}));

jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));

/** Picked up and delivered today, each with a today `updatedAt`: what the old filter missed. */
const handedOverToday = (status: OrderStatus, id: string): MerchantOrder => ({
  _id: id,
  orderNumber: `ORD-${id}`,
  status,
  paymentStatus: 'paid',
  paymentDetails: { method: 'cash', currency: 'TND' },
  customerId: { _id: 'c', firstName: 'Amira', lastName: 'Ben Ali', email: 'a@example.com' },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  pickupDetails: {},
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
});

const chipText = (count: string | number) =>
  en.dashboard.merchantOrders.statsCompletedToday.replace('{count}', String(count));

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
      <OrdersPage />
    </NextIntlClientProvider>,
  );

beforeEach(() => {
  mockUseSalesSummary.mockReset();
  mockOrders.length = 0;
  // A legacy `completed` order touched today: the old filter's only hit.
  mockOrders.push(
    handedOverToday('completed', '1'),
    handedOverToday('picked_up', '2'),
    handedOverToday('delivered', '3'),
  );
});

describe('orders page - Completed Today', () => {
  it("asks the earnings summary for 'today'", () => {
    mockUseSalesSummary.mockReturnValue({ data: undefined, isLoading: true });
    renderPage();

    expect(mockUseSalesSummary).toHaveBeenCalledWith('today');
  });

  it("shows the summary's handed-over order count, not a count of the loaded list", () => {
    mockUseSalesSummary.mockReturnValue({
      data: { total: { orders: 7 } },
      isLoading: false,
    });
    renderPage();

    expect(screen.getByText(chipText(7))).toBeInTheDocument();
  });

  it('shows a real 0 when the summary says nothing was handed over today', () => {
    mockUseSalesSummary.mockReturnValue({ data: { total: { orders: 0 } }, isLoading: false });
    renderPage();

    expect(screen.getByText(chipText(0))).toBeInTheDocument();
  });

  it.each([
    ['loading', { data: undefined, isLoading: true, isError: false }],
    ['failed', { data: undefined, isLoading: false, isError: true }],
  ])('while %s, shows no number at all', (_label, query) => {
    mockUseSalesSummary.mockReturnValue(query);
    renderPage();

    expect(screen.getByText(chipText(MISSING_COUNT))).toBeInTheDocument();
    expect(screen.queryByText(/\d+ Completed Today/)).not.toBeInTheDocument();
  });

  it('keeps the last figure when a background refetch fails', () => {
    mockUseSalesSummary.mockReturnValue({
      data: { total: { orders: 4 } },
      isLoading: false,
      isError: true,
    });
    renderPage();

    expect(screen.getByText(chipText(4))).toBeInTheDocument();
  });
});
