import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';
import type { AdminOrderDetail, AdminOrderItem, AdminOrderStatus } from '@/types/admin';

import AdminOrdersPage from '../page';

/**
 * Support's way out of a locked code: any order, pickup or delivery. A delivery
 * order has nobody else who can unlock it, so the badge and the action sit on
 * both the list row and the order sheet.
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

const mockPatch = jest.fn();
jest.mock('@/lib/api-client', () => ({
  apiClient: {
    get: jest.fn(),
    post: jest.fn(),
    delete: jest.fn(),
    patch: (...args: unknown[]) => mockPatch(...args),
  },
}));
jest.mock('@/services/admin.service', () => ({
  adminService: {
    listOrders: jest.fn(),
    getOrderStats: jest.fn(),
    getOrderDetail: jest.fn(),
  },
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const label = (locale: Locale, key: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'adminOrders' as never,
    }) as unknown as (key: string) => string
  )(key);

/** "Reference: ERR-…" in the locale, as `useFailureCopy` words it. */
const referenceLine = (locale: Locale, id: string): string =>
  (
    createTranslator({
      locale,
      messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
      namespace: 'common' as never,
    }) as unknown as (key: string, values: Record<string, string>) => string
  )('errorReference', { id });

const row = (overrides: Partial<AdminOrderItem> = {}): AdminOrderItem => ({
  _id: 'order-1',
  orderNumber: 'ORD-1',
  status: 'out_for_delivery',
  paymentStatus: 'pending',
  paymentProvider: 'cash',
  pricing: { total: 12, currency: 'TND' },
  createdAt: new Date().toISOString(),
  customer: { name: 'Amira Ben Ali', email: 'a@example.com' },
  merchant: { name: 'Sami', email: 's@example.com' },
  establishment: { name: 'Bakery' },
  deliveryMode: 'delivery',
  pickupLocked: true,
  ...overrides,
});

const detail = (overrides: Partial<AdminOrderItem> = {}) =>
  ({ ...row(overrides), items: [], refundRequests: [] }) as unknown as AdminOrderDetail;

const envelope = (data: unknown) => ({ data: { data, meta: { total: 1, totalPages: 1 } } });

let intlErrors: IntlError[] = [];
let queryClient: QueryClient;

/** The server's view of the order: what every reload answers. */
let served: Partial<AdminOrderItem> = {};

beforeEach(() => {
  intlErrors = [];
  served = {};
  jest.clearAllMocks();
  mockPatch.mockReset();
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity }, mutations: { retry: false } },
  });
  jest
    .mocked(adminService.listOrders)
    .mockImplementation((() => Promise.resolve(envelope([row(served)]))) as never);
  jest
    .mocked(adminService.getOrderDetail)
    .mockImplementation((() => Promise.resolve(envelope(detail(served)))) as never);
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

const orderLoaded = () => screen.findAllByText('ORD-1');

const openRowMenu = async (locale: Locale = 'en') => {
  fireEvent.keyDown(await screen.findByRole('button', { name: label(locale, 'columns.actions') }), {
    key: 'Enter',
  });
  return screen.findByRole('menu');
};

const openSheet = async () => {
  fireEvent.click((await orderLoaded())[0]!);
  return screen.findByRole('dialog');
};

const STATUSES: readonly [AdminOrderStatus, boolean][] = [
  ['pending', true],
  ['pending_payment', true],
  ['reserved', true],
  ['confirmed', true],
  ['ready_for_pickup', true],
  ['driver_assigned', true],
  ['out_for_delivery', true],
  // Closed: no code is being handed over any more, so a leftover flag means nothing.
  ['picked_up', false],
  ['delivered', false],
  ['completed', false],
  ['cancelled', false],
  ['expired', false],
  ['refunded', false],
];

describe.each(['pickup', 'delivery'] as const)('a locked %s order', deliveryMode => {
  it.each(STATUSES)('at %s, badge and row action: %s', async (status, shown) => {
    served = { status, deliveryMode };
    renderPage();
    await orderLoaded();

    expect(screen.queryAllByText(label('en', 'lockedBadge')).length > 0).toBe(shown);
    const menu = await openRowMenu();
    expect(within(menu).queryByText(label('en', 'actions.unlockCode')) !== null).toBe(shown);
  });

  it.each(STATUSES)('at %s, badge and action on the sheet: %s', async (status, shown) => {
    served = { status, deliveryMode };
    renderPage();

    const sheet = within(await openSheet());

    await waitFor(() => expect(sheet.queryByText(label('en', 'columns.customer'))).not.toBeNull());
    expect(sheet.queryByText(label('en', 'lockedBadge')) !== null).toBe(shown);
    expect(sheet.queryByRole('button', { name: label('en', 'actions.unlockCode') }) !== null).toBe(
      shown,
    );
  });
});

describe.each([
  ['false', { pickupLocked: false }],
  ['absent', { pickupLocked: undefined }],
])('pickupLocked %s', (_label, overrides) => {
  it('shows no badge and no action, on the row or the sheet', async () => {
    served = overrides as Partial<AdminOrderItem>;
    renderPage();
    await orderLoaded();

    expect(screen.queryByText(label('en', 'lockedBadge'))).toBeNull();
    const menu = await openRowMenu();
    expect(within(menu).queryByText(label('en', 'actions.unlockCode'))).toBeNull();
  });
});

describe('unlocking', () => {
  const answerUnlocked = () =>
    mockPatch.mockImplementation(() => {
      served = { pickupLocked: false };
      return Promise.resolve(envelope(row(served)));
    });

  it('from the row: asks the server for that order, and the badge goes', async () => {
    answerUnlocked();
    renderPage();

    const menu = await openRowMenu();
    fireEvent.click(within(menu).getByText(label('en', 'actions.unlockCode')));

    await waitFor(() => expect(mockPatch).toHaveBeenCalledTimes(1));
    expect(mockPatch).toHaveBeenCalledWith('/orders/order-1/unlock-pickup');
    await waitFor(() => expect(screen.queryByText(label('en', 'lockedBadge'))).toBeNull());
    expect(toast.success).toHaveBeenCalledWith(label('en', 'actions.unlockCodeSuccess'));
  });

  it('from the sheet: the sheet and the list both come back unlocked', async () => {
    answerUnlocked();
    renderPage();

    const sheet = within(await openSheet());
    fireEvent.click(await sheet.findByRole('button', { name: label('en', 'actions.unlockCode') }));

    await waitFor(() => expect(sheet.queryByText(label('en', 'lockedBadge'))).toBeNull());
    expect(sheet.queryByRole('button', { name: label('en', 'actions.unlockCode') })).toBeNull();
    expect(adminService.listOrders).toHaveBeenCalledTimes(2);
  });

  it('holds the button on the sheet while the request runs', async () => {
    mockPatch.mockReturnValue(new Promise(() => undefined));
    renderPage();

    const sheet = within(await openSheet());
    const button = await sheet.findByRole('button', { name: label('en', 'actions.unlockCode') });
    fireEvent.click(button);

    await waitFor(() => expect(button).toBeDisabled());
    fireEvent.click(button);
    expect(mockPatch).toHaveBeenCalledTimes(1);
  });

  describe.each(['en', 'fr', 'ar'] as const)('when the server refuses, in %s', locale => {
    it.each([
      ['a refusal with no message', { response: { status: 403, data: { code: 'FORBIDDEN' } } }],
      ['no connection', new Error('Network Error')],
    ])('%s: translated, no reference, and the order stays locked', async (_label, error) => {
      mockPatch.mockRejectedValue(error);
      renderPage(locale);

      const menu = await openRowMenu(locale);
      fireEvent.click(within(menu).getByText(label(locale, 'actions.unlockCode')));

      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      const [message, options] = jest.mocked(toast.error).mock.calls[0] ?? [];
      expect(message).toBe(label(locale, 'actions.unlockCodeFailed'));
      expect(options?.description).toBeUndefined();
      expect(toast.success).not.toHaveBeenCalled();
      expect(screen.getAllByText(label(locale, 'lockedBadge')).length).toBeGreaterThan(0);
    });

    it('a refusal the server explains: its own words, its reference under them', async () => {
      mockPatch.mockRejectedValue({
        response: {
          status: 409,
          data: { code: 'X', message: 'The order was collected.', errorId: 'ERR-12AB' },
        },
      });
      renderPage(locale);

      const menu = await openRowMenu(locale);
      fireEvent.click(within(menu).getByText(label(locale, 'actions.unlockCode')));

      await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
      const [message, options] = jest.mocked(toast.error).mock.calls[0] ?? [];
      expect(message).toBe('The order was collected.');
      expect(options?.description).toBe(referenceLine(locale, 'ERR-12AB'));
      expect(screen.getAllByText(label(locale, 'lockedBadge')).length).toBeGreaterThan(0);
    });
  });

  // Another admin or the merchant got there first: the row was stale, so reload it.
  it('an order someone else just unlocked refreshes instead of staying locked', async () => {
    mockPatch.mockImplementation(() => {
      served = { pickupLocked: false };
      return Promise.reject({ response: { status: 400, data: { code: 'ORDER_NOT_LOCKED' } } });
    });
    renderPage();

    const menu = await openRowMenu();
    fireEvent.click(within(menu).getByText(label('en', 'actions.unlockCode')));

    await waitFor(() => expect(screen.queryByText(label('en', 'lockedBadge'))).toBeNull());
  });
});
