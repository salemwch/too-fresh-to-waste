import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';
import type { AdminOrderDetail, AdminOrderItem } from '@/types/admin';

import AdminOrdersPage from '../page';

/**
 * Every label on the admin order sheet, and the row's menu button, comes from
 * the locale file. They used to be English literals, so a French or Arabic
 * admin read "Amount", "Payment Provider" and "Pickup Before" in English.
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

/** An order that shows every section of the sheet: cancellation, refunds, actions. */
const row: AdminOrderItem = {
  _id: 'order-0123456789',
  orderNumber: 'ORD-1',
  status: 'confirmed',
  paymentStatus: 'paid',
  paymentProvider: 'konnect',
  pricing: { total: 12, currency: 'TND' },
  createdAt: new Date().toISOString(),
  cancellationReason: 'Customer asked',
  customer: { name: 'Amira Ben Ali', email: 'a@example.com' },
  merchant: { name: 'Sami', email: 's@example.com' },
  establishment: { name: 'Bakery' },
};

const detail = {
  ...row,
  expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
  items: [],
  refundRequests: [
    { reason: 'Cold food', status: 'pending', amount: 4, createdAt: new Date().toISOString() },
  ],
} as unknown as AdminOrderDetail;

const envelope = (data: unknown) => ({ data: { data, meta: { total: 1, totalPages: 1 } } });

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  jest
    .mocked(adminService.listOrders)
    .mockImplementation((() => Promise.resolve(envelope([row]))) as never);
  jest
    .mocked(adminService.getOrderDetail)
    .mockImplementation((() => Promise.resolve(envelope(detail))) as never);
  jest.mocked(adminService.getOrderStats).mockImplementation((() =>
    Promise.resolve(
      envelope({
        totalOrders: 1,
        activeOrders: 1,
        disputeRate: 0,
        totalRevenue: 12,
        countByStatus: {},
      }),
    )) as never);
});

afterEach(() => {
  queryClient.clear();
  // A missing message renders its key path and reports here; none may.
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

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].adminOrders;

  it('names the row menu button', async () => {
    renderPage(locale);
    expect(await screen.findByRole('button', { name: t.columns.actions })).toBeInTheDocument();
  });

  it('labels every section and field of the order sheet', async () => {
    renderPage(locale);
    fireEvent.click((await screen.findAllByText('ORD-1'))[0]!);

    const dialog = await screen.findByRole('dialog', { name: t.sheet.title });
    const sheet = within(dialog);
    await waitFor(() => expect(sheet.queryByText(t.columns.customer)).not.toBeNull());

    for (const label of [
      t.columns.amount,
      t.sheet.items,
      t.columns.payment,
      t.paymentStatuses.paid,
      t.columns.merchant,
      t.sheet.details,
      t.sheet.orderId,
      t.sheet.paymentProvider,
      t.sheet.created,
      t.sheet.pickupBefore,
      t.sheet.cancellation,
      t.sheet.refundRequests,
      t.sheet.actions,
    ]) {
      expect(sheet.getByText(label)).toBeInTheDocument();
    }
    expect(sheet.getByRole('button', { name: t.sheet.copyOrderId })).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: t.actions.cancel })).toBeInTheDocument();
    expect(sheet.getByRole('button', { name: t.actions.refund })).toBeInTheDocument();
  });
});
