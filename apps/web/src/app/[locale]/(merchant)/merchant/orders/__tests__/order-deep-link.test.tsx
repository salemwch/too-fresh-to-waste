import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactNode } from 'react';

import { OrdersPage } from '@/components/dashboard/merchant/orders/orders-page';
import { useNotificationStore } from '@/lib/notification-store';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MerchantOrder } from '@/types/dashboard';

import MerchantOrderPage from '../[orderId]/page';

/**
 * `/merchant/orders/<orderId>`, the address a new-order alert opens: the
 * Orders page with that order's drawer, read through `GET /orders/:id` (the
 * server decides access). Not found, not this shop's, or no answer: a
 * translated error state with a link back to Orders. Closing the drawer puts
 * the address back on the list.
 */

const mockGet = jest.fn();
jest.mock('@/lib/api-client', () => ({
  apiClient: { get: (...args: unknown[]) => mockGet(...args), patch: jest.fn(), post: jest.fn() },
}));

const mockMerchantOrders: MerchantOrder[] = [];
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  ...jest.requireActual('@/hooks/use-merchant-dashboard'),
  useMerchantOrders: () => ({ data: { orders: mockMerchantOrders }, isLoading: false }),
}));
jest.mock('@/hooks/use-merchant-sales', () => ({
  useSalesSummary: () => ({ data: undefined }),
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));

const mockReplace = jest.fn();
jest.mock('@/i18n/routing', () => ({
  useRouter: () => ({ replace: mockReplace }),
  Link: ({
    href,
    onClick,
    children,
    replace: _replace,
    ...rest
  }: {
    href: string;
    onClick?: () => void;
    children: ReactNode;
    replace?: boolean;
  }) => (
    <a
      href={href}
      onClick={event => {
        event.preventDefault();
        onClick?.();
      }}
      {...rest}
    >
      {children}
    </a>
  ),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.merchantOrders;
const ORDER_ID = '665f1c2e9b3e4a0012345678';

const order = (overrides: Partial<MerchantOrder> = {}): MerchantOrder => ({
  _id: ORDER_ID,
  orderNumber: 'ORD-77',
  status: 'confirmed',
  paymentStatus: 'pending',
  paymentDetails: { method: 'cash', currency: 'TND' },
  customerId: { _id: 'cust-1', firstName: 'Amira', lastName: 'Ben Ali', email: 'a@example.com' },
  establishmentId: 'est-1',
  items: [],
  pricing: { subtotal: 10, discountAmount: 0, taxAmount: 0, currency: 'TND' },
  deliveryMode: 'pickup',
  pickupDetails: { pickupCode: '0427' },
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
  ...overrides,
});

const envelope = (data: unknown) => ({ data: { data, meta: {} } });
const refusal = (status: number, message: string, errorId = 'ERR-1') => ({
  response: { status, data: { statusCode: status, message, errorId, code: 'X' } },
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  mockGet.mockReset();
  mockReplace.mockReset();
  mockMerchantOrders.length = 0;
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function withProviders(node: ReactNode, locale: Locale) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {node}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

async function renderRoute(orderId = ORDER_ID, locale: Locale = 'en') {
  const element = await MerchantOrderPage({ params: Promise.resolve({ orderId }) });
  return withProviders(element, locale);
}

describe('the order an alert opens', () => {
  it('opens that order, read through GET /orders/:id', async () => {
    mockGet.mockResolvedValue(envelope(order()));
    await renderRoute();

    expect(await screen.findByText('#ORD-77')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toHaveTextContent(copy.orderDetails);
    expect(mockGet).toHaveBeenCalledWith(`/orders/${ORDER_ID}`);
  });

  it('marks that order read, like a tap on it in the list', async () => {
    const markRead = jest.fn();
    useNotificationStore.setState({ markRead });
    mockGet.mockResolvedValue(envelope(order()));
    await renderRoute();

    await screen.findByText('#ORD-77');
    expect(markRead).toHaveBeenCalledWith(ORDER_ID);
  });

  it('closing it puts the address back on the Orders list', async () => {
    mockGet.mockResolvedValue(envelope(order()));
    await renderRoute();

    await screen.findByText('#ORD-77');
    fireEvent.click(screen.getByRole('button', { name: copy.close }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockReplace).toHaveBeenCalledWith('/merchant/orders');
  });

  it.each([
    [404, 'Order not found'],
    [403, 'You do not have access to this order'],
  ])('a %i says so in the server words, with a link back to Orders', async (status, message) => {
    mockGet.mockRejectedValue(refusal(status, message));
    await renderRoute();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(copy.orderNotFound);
    expect(alert).toHaveTextContent(message);
    expect(alert).toHaveTextContent('ERR-1');
    const link = screen.getByRole('link', { name: copy.backToOrders });
    expect(link).toHaveAttribute('href', '/merchant/orders');
    expect(screen.queryByText('#ORD-77')).not.toBeInTheDocument();
  });

  it('with no answer from the server, shows its own translated line', async () => {
    mockGet.mockRejectedValue(new Error('Network Error'));
    await renderRoute();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(copy.orderUnavailable);
    expect(alert).not.toHaveTextContent('Network Error');
  });

  it('the link back closes the drawer without a second navigation', async () => {
    mockGet.mockRejectedValue(refusal(404, 'Order not found'));
    await renderRoute();

    fireEvent.click(await screen.findByRole('link', { name: copy.backToOrders }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it.each([
    ['a path to another API route, as the decoded address hands it over', '../../auth/me'],
    ['a dot segment', '..'],
    ['a word', 'latest'],
    ['23 hex characters', ORDER_ID.slice(1)],
    ['25 hex characters', `${ORDER_ID}0`],
    ['a character that is not hex', `${ORDER_ID.slice(1)}g`],
  ])(
    'an id that is not an order id (%s) shows the unavailable state and asks nothing',
    async (_label, orderId) => {
      await renderRoute(orderId);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(copy.orderNotFound);
      expect(alert).toHaveTextContent(copy.orderUnavailable);
      expect(screen.getByRole('link', { name: copy.backToOrders })).toHaveAttribute(
        'href',
        '/merchant/orders',
      );
      expect(mockGet).not.toHaveBeenCalled();
    },
  );

  it('marks nothing read for an id that is not an order id', async () => {
    const markRead = jest.fn();
    useNotificationStore.setState({ markRead });
    await renderRoute('../../auth/me');

    await screen.findByRole('alert');
    expect(markRead).not.toHaveBeenCalled();
  });

  it.each(['fr', 'ar'] as const)('words the error state in %s', async locale => {
    mockGet.mockRejectedValue(new Error('Network Error'));
    await renderRoute(ORDER_ID, locale);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(MESSAGES[locale].dashboard.merchantOrders.orderUnavailable);
    expect(
      screen.getByRole('link', { name: MESSAGES[locale].dashboard.merchantOrders.backToOrders }),
    ).toBeInTheDocument();
  });
});

describe('an order opened from the list', () => {
  it('closing it leaves the address alone', async () => {
    mockMerchantOrders.push(order());
    mockGet.mockResolvedValue(envelope(order()));
    withProviders(<OrdersPage />, 'en');

    fireEvent.click(screen.getAllByText('#ORD-77')[0] as HTMLElement);
    await waitFor(() => expect(screen.getByRole('dialog')).toBeInTheDocument());
    fireEvent.click(screen.getByRole('button', { name: copy.close }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(mockReplace).not.toHaveBeenCalled();
  });
});
