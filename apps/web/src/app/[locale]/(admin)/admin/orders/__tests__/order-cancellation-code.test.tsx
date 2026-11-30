import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { ORDER_CANCELLATION_CODES, type OrderCancellationCode } from '@foodwaste/shared';

import { ORDER_CANCELLATION_LABEL_KEYS } from '@/lib/order-cancellation';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';
import type { AdminOrderDetail, AdminOrderItem } from '@/types/admin';

import AdminOrdersPage from '../page';

/**
 * An order the platform cancelled because the store stopped trading carries a
 * `cancellationCode`. The admin sees its label on the list row and in the
 * order sheet, next to the free-text reason, which stays visible.
 */

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(''),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/orders',
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));
jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), delete: jest.fn(), patch: jest.fn() },
}));
jest.mock('@/services/admin.service', () => ({
  adminService: { listOrders: jest.fn(), getOrderStats: jest.fn(), getOrderDetail: jest.fn() },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const REASON = 'Store suspended by an admin: missing documents';

const row = (overrides: Partial<AdminOrderItem>): AdminOrderItem => ({
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status: 'cancelled',
  paymentStatus: 'refunded',
  paymentProvider: 'konnect',
  pricing: { total: 12, currency: 'TND' },
  createdAt: new Date().toISOString(),
  customer: { name: 'Amira Ben Ali', email: 'a@example.com' },
  merchant: { name: 'Sami', email: 's@example.com' },
  establishment: { name: 'Bakery' },
  ...overrides,
});

const envelope = (data: unknown) => ({ data: { data, meta: { total: 1, totalPages: 1 } } });

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;
let served: Partial<AdminOrderItem> = {};

beforeEach(() => {
  intlErrors = [];
  served = {};
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  jest
    .mocked(adminService.listOrders)
    .mockImplementation((() => Promise.resolve(envelope([row(served)]))) as never);
  jest
    .mocked(adminService.getOrderDetail)
    .mockImplementation((() =>
      Promise.resolve(
        envelope({ ...row(served), items: [], refundRequests: [] } as unknown as AdminOrderDetail),
      )) as never);
  jest.mocked(adminService.getOrderStats).mockImplementation((() =>
    Promise.resolve(
      envelope({
        totalOrders: 1,
        activeOrders: 0,
        disputeRate: 0,
        totalRevenue: 0,
        countByStatus: {},
      }),
    )) as never);
});

afterEach(() => {
  queryClient.clear();
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminOrdersPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const labelOf = (locale: Locale, code: OrderCancellationCode) =>
  MESSAGES[locale].dashboard.orderCancellation[ORDER_CANCELLATION_LABEL_KEYS[code]];

const openSheet = async (locale: Locale) => {
  fireEvent.click((await screen.findAllByText('ORD-1'))[0]!);
  const sheet = within(await screen.findByRole('dialog'));
  await waitFor(() =>
    expect(sheet.queryByText(MESSAGES[locale].adminOrders.columns.customer)).not.toBeNull(),
  );
  return sheet;
};

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  it.each([...ORDER_CANCELLATION_CODES])('labels %s on the row and the sheet', async code => {
    served = { cancellationCode: code, cancellationReason: REASON };
    renderPage(locale);
    expect(await screen.findByText(labelOf(locale, code))).toBeInTheDocument();

    const sheet = await openSheet(locale);
    expect(sheet.getByText(labelOf(locale, code))).toBeInTheDocument();
    expect(sheet.getByText(REASON)).toBeInTheDocument();
  });
});

it('shows the free-text reason alone when there is no code', async () => {
  served = { cancellationReason: REASON };
  renderPage('en');
  const sheet = await openSheet('en');
  expect(sheet.getByText(REASON)).toBeInTheDocument();
  for (const code of ORDER_CANCELLATION_CODES) {
    expect(screen.queryByText(labelOf('en', code))).toBeNull();
  }
});

it('shows the cancellation section for a code without a free-text reason', async () => {
  served = { cancellationCode: 'TRIAL_EXPIRED' };
  renderPage('en');
  const sheet = await openSheet('en');
  expect(sheet.getByText(labelOf('en', 'TRIAL_EXPIRED'))).toBeInTheDocument();
});
