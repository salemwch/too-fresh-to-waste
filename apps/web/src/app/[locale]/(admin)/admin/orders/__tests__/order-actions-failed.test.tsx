import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';
import type { AdminOrderItem } from '@/types/admin';

import AdminOrdersPage from '../page';

/**
 * A refused order action on the admin orders page (process expired, delete)
 * tells the admin: the server's reason and reference, or the page's own line
 * when no answer came. It used to close or do nothing in silence.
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
  adminService: {
    listOrders: jest.fn(),
    getOrderStats: jest.fn(),
    getOrderDetail: jest.fn(),
    updateExpiredOrders: jest.fn(),
    deleteOrder: jest.fn(),
  },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const row: AdminOrderItem = {
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status: 'confirmed',
  paymentStatus: 'pending',
  paymentProvider: 'cash',
  pricing: { total: 12, currency: 'TND' },
  createdAt: new Date().toISOString(),
  customer: { name: 'Amira Ben Ali', email: 'a@example.com' },
  merchant: { name: 'Sami', email: 's@example.com' },
  establishment: { name: 'Bakery' },
  deliveryMode: 'pickup',
} as AdminOrderItem;

const envelope = (data: unknown) => ({ data: { data, meta: { total: 1, totalPages: 1 } } });
const refused = {
  response: {
    status: 409,
    data: { code: 'CONFLICT', message: 'A run is already going.', errorId: 'ERR-11' },
  },
};

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  jest
    .mocked(adminService.listOrders)
    .mockImplementation((() => Promise.resolve(envelope([row]))) as never);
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
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale = 'en') {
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

describe('processing expired orders', () => {
  it("a refusal shows the server's reason and reference", async () => {
    jest.mocked(adminService.updateExpiredOrders).mockRejectedValue(refused);
    renderPage('en');

    fireEvent.click(screen.getByRole('button', { name: en.adminOrders.actions.processExpired }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'A run is already going.',
        expect.objectContaining({ description: 'Reference: ERR-11' }),
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each(['fr', 'ar'] as const)('no answer: says it was not processed (%s)', async locale => {
    jest.mocked(adminService.updateExpiredOrders).mockRejectedValue(new Error('Network Error'));
    renderPage(locale);
    const t = MESSAGES[locale].adminOrders.actions;

    fireEvent.click(screen.getByRole('button', { name: t.processExpired }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        t.processExpiredFailed,
        expect.objectContaining({ description: undefined }),
      ),
    );
  });
});

describe('deleting an order', () => {
  it('no answer: says the order was not deleted', async () => {
    jest.mocked(adminService.deleteOrder).mockRejectedValue(new Error('Network Error'));
    renderPage('en');
    const t = en.adminOrders;

    fireEvent.keyDown(await screen.findByRole('button', { name: t.columns.actions }), {
      key: 'Enter',
    });
    fireEvent.click(
      within(await screen.findByRole('menu')).getByRole('menuitem', { name: t.actions.delete }),
    );
    // The confirm dialog's button: the last "Delete Order" button once the dialog is open.
    const confirm = await waitFor(() => {
      const buttons = screen.getAllByText(t.actions.delete, { selector: 'button' });
      expect(buttons.length).toBeGreaterThan(0);
      return buttons.at(-1)!;
    });
    fireEvent.click(confirm);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t.actions.deleteFailed, expect.anything()),
    );
  });
});
