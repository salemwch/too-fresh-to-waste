import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { apiClient } from '@/lib/api-client';
import { useAuthStore } from '@/lib/auth';
import { MISSING_VALUE } from '@/lib/format';
import en from '@/messages/en.json';

import AdminDashboardPage from '../page';

/**
 * The "Needs your attention" tiles and the figures beside them, read through
 * their real hooks with only the API client mocked. The stats bodies are the
 * shapes production returned on 2026-11-02, when open reports and disputed
 * orders stayed skeletons for good: the page read `pendingReports` (the
 * backend sends `pending`) and `countByStatus.disputed` (no order status is
 * `disputed`; the Disputes tab lists cancelled orders).
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const q = en.adminDashboard.queue;

const envelope = (data: unknown) => ({
  data: { status: 200, message: 'ok', data, timestamp: '2026-11-02T19:00:00.000Z' },
});

const MODERATION = {
  total: 0,
  pending: 0,
  inReview: 0,
  resolved: 0,
  byPriority: {},
  byType: {},
  assignedToMe: 0,
};
const ORDERS = {
  activeOrders: 0,
  countByPaymentStatus: { paid: 4, pending: 1 },
  countByStatus: { expired: 1, picked_up: 4 },
  disputeRate: 0,
  refundTotal: 0,
  totalOrders: 5,
  totalRevenue: 39,
};
const TICKETS = { byCategory: {}, byPriority: {}, byStatus: {}, open: 0, resolved: 0, total: 0 };

/** The establishment search's answer for a status: its `total`, one row or none. */
const establishments = (total: number) => ({
  establishments: [],
  total,
  page: 1,
  limit: 1,
  totalPages: total,
  hasNext: total > 1,
  hasPrev: false,
});

/**
 * Bodies by URL, plus `?status=` for the establishment search; `Error` makes
 * that request fail, and anything unlisted fails too. A key in `refetchFails`
 * answers its first request and fails every one after it.
 */
function serve(bodies: Record<string, unknown>, refetchFails: readonly string[] = []) {
  const served = new Set<string>();
  mockGet.mockImplementation(async (url, config) => {
    const status = (config?.params as { status?: string } | undefined)?.status;
    const key = status ? `${String(url)}?status=${status}` : String(url);
    if (refetchFails.includes(key) && served.has(key)) {
      throw new Error('503');
    }
    served.add(key);
    const body = bodies[key];
    if (body === undefined || body instanceof Error) {
      throw body ?? new Error(`unmocked ${key}`);
    }
    return envelope(body);
  });
}

const QUEUES = {
  '/admin/establishments/search?status=pending': establishments(0),
  '/admin/establishments/search?status=active': establishments(1),
  '/moderation/reports/dashboard/stats': MODERATION,
  '/admin/orders/stats': ORDERS,
  '/admin/support-tickets/stats': TICKETS,
};

/** Just what the metrics row and charts read. */
const ANALYTICS = {
  revenue: { totalRevenue: 29, platformCommission: 3.61 },
  orders: { totalOrders: 4, orderTrends: [] },
  establishments: { activeEstablishments: 0 },
  offers: {
    // Four bags' figures, as the API sends them (already rounded).
    wasteReductionImpact: {
      totalBagsSaved: 4,
      totalKgSaved: 6,
      totalMealsSaved: 10,
      co2ReductionKg: 21,
      waterLitersSaved: 9000,
      carKmEquivalent: 175,
      treeYearsEquivalent: 1,
      personDaysOfMeals: 3.3,
      estimatedValue: 30,
      actualRevenue: 29,
    },
  },
};

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDashboardPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** The tile linking to `path` (locale-prefixed), once it shows `value`. */
function tile(path: string, value: string): Promise<HTMLElement> {
  return waitFor(() => {
    const found = screen.getAllByRole('link').find(a => a.getAttribute('href') === `/en${path}`);
    if (!found) {
      throw new Error(`no tile links to /en${path}`);
    }
    within(found).getByText(value);
    return found;
  });
}

describe('Needs your attention', () => {
  it('shows every count production returns, zero included, never a skeleton', async () => {
    serve(QUEUES);
    renderPage();

    for (const path of [
      '/admin/establishments',
      '/admin/moderation',
      '/admin/orders?tab=disputes',
      '/admin/support-tickets',
    ]) {
      const found = await tile(path, '0');
      expect(within(found).getByText(q.nothing)).toBeInTheDocument();
      // `Skeleton` is the one `animate-pulse` element a tile can hold.
      expect(found.querySelector('.animate-pulse')).toBeNull();
    }
  });

  it('counts what each tile opens: pending merchants, pending reports, cancelled orders', async () => {
    serve({
      ...QUEUES,
      // More than the six rows the old pending list fetched.
      '/admin/establishments/search?status=pending': establishments(9),
      '/moderation/reports/dashboard/stats': { ...MODERATION, total: 5, pending: 3 },
      '/admin/orders/stats': {
        ...ORDERS,
        countByStatus: { ...ORDERS.countByStatus, cancelled: 2 },
      },
    });
    renderPage();

    expect(
      within(await tile('/admin/establishments', '9')).getByText(q.approvalsHint),
    ).toBeInTheDocument();
    expect(
      within(await tile('/admin/moderation', '3')).getByText(q.reportsHint),
    ).toBeInTheDocument();
    expect(
      within(await tile('/admin/orders?tab=disputes', '2')).getByText(q.disputesHint),
    ).toBeInTheDocument();
  });

  it('says a queue could not load instead of loading it forever', async () => {
    serve({ ...QUEUES, '/admin/support-tickets/stats': new Error('503') });
    renderPage();

    const failed = await tile('/admin/support-tickets', MISSING_VALUE);
    expect(within(failed).getByText(q.unavailable)).toBeInTheDocument();
    // The others still answer.
    await tile('/admin/moderation', '0');
  });

  it('raises the dispute alert above 5%, reading the rate as a fraction', async () => {
    // 0.1 is 10%. The page compared the fraction with 2, so it never fired.
    serve({ ...QUEUES, '/admin/orders/stats': { ...ORDERS, disputeRate: 0.1 } });
    renderPage();

    expect(await screen.findByText(en.adminDashboard.alerts.disputesTitle)).toBeInTheDocument();
    expect(screen.getByText(/^10\.0% of orders/)).toBeInTheDocument();
  });

  it('raises no dispute alert at 5% or under', async () => {
    serve({ ...QUEUES, '/admin/orders/stats': { ...ORDERS, disputeRate: 0.05 } });
    renderPage();

    await tile('/admin/orders?tab=disputes', '0');
    expect(screen.queryByText(en.adminDashboard.alerts.disputesTitle)).toBeNull();
  });
});

describe('Metrics', () => {
  it('counts every active merchant, not the ones created in the period', async () => {
    // The period's analytics say 0 new establishments; one merchant is live.
    serve({ ...QUEUES, '/admin/analytics/platform': ANALYTICS });
    renderPage();

    const label = await screen.findByText(en.adminDashboard.metrics.merchants);
    const card = label.parentElement?.parentElement as HTMLElement;
    expect(await within(card).findByText('1')).toBeInTheDocument();
  });

  it("titles the impact figures with the selected period, not 'since launch'", async () => {
    serve({ ...QUEUES, '/admin/analytics/platform': ANALYTICS });
    renderPage();

    // The card carries its own period pill; the selector says "This week" too.
    const card = await screen.findByRole('region', { name: en.adminDashboard.impact.title });
    expect(within(card).getByText(en.adminDashboard.period.week)).toBeInTheDocument();
  });

  it('shows the impact card only once the figures load, never under the metrics error', async () => {
    serve({ ...QUEUES, '/admin/analytics/platform': new Error('503') });
    renderPage();

    expect(await screen.findByText(en.adminDashboard.errors.metricsTitle)).toBeInTheDocument();
    expect(
      screen.queryByRole('region', { name: en.adminDashboard.impact.title }),
    ).not.toBeInTheDocument();
  });

  // A moderator gets their own dashboard, with no impact card (moderator-dashboard.test.tsx).
  it('an admin sees the link to Analytics', async () => {
    useAuthStore.setState({ user: { role: 'admin' } as never });
    serve({ ...QUEUES, '/admin/analytics/platform': ANALYTICS });
    renderPage();

    const card = await screen.findByRole('region', { name: en.adminDashboard.impact.title });
    await within(card).findByText('≈ 175 km not driven');
    expect(
      within(card).getByRole('link', { name: en.adminDashboard.impact.seeAnalytics }),
    ).toBeInTheDocument();
    act(() => useAuthStore.setState({ user: null }));
  });
});

/**
 * TanStack Query keeps `data` when a refetch fails, so without a word the card
 * goes on showing the last figure as if it were current.
 */
describe('A figure whose refresh failed', () => {
  const stale = en.adminDashboard.stale;

  /** Each queue: the request behind it, a body counting 3, and the tile it feeds. */
  const QUEUE_CASES = [
    {
      name: 'approvals',
      request: '/admin/establishments/search?status=pending',
      body: establishments(3),
      path: '/admin/establishments',
      hint: q.approvalsHint,
    },
    {
      name: 'reports',
      request: '/moderation/reports/dashboard/stats',
      body: { ...MODERATION, total: 3, pending: 3 },
      path: '/admin/moderation',
      hint: q.reportsHint,
    },
    {
      name: 'disputes',
      request: '/admin/orders/stats',
      body: { ...ORDERS, countByStatus: { ...ORDERS.countByStatus, cancelled: 3 } },
      path: '/admin/orders?tab=disputes',
      hint: q.disputesHint,
    },
    {
      name: 'tickets',
      request: '/admin/support-tickets/stats',
      body: { ...TICKETS, open: 3 },
      path: '/admin/support-tickets',
      hint: q.ticketsHint,
    },
  ];

  it.each(QUEUE_CASES)(
    '$name: keeps the last count and says it is not up to date; the others say nothing',
    async ({ request, body, path, hint }) => {
      serve({ ...QUEUES, [request]: body }, [request]);
      const client = renderPage();
      await tile(path, '3');
      expect(screen.queryByText(stale)).toBeNull();

      await act(() => client.refetchQueries());

      const found = await tile(path, '3');
      await waitFor(() => expect(within(found).getByText(stale)).toBeInTheDocument());
      expect(within(found).getByText(hint)).toBeInTheDocument();
      // Only the tile whose refresh failed.
      expect(screen.getAllByText(stale)).toHaveLength(1);
    },
  );

  it('marks the active merchants figure the same way', async () => {
    serve(
      {
        ...QUEUES,
        '/admin/analytics/platform': ANALYTICS,
        '/admin/establishments/search?status=active': establishments(4),
      },
      ['/admin/establishments/search?status=active'],
    );
    const client = renderPage();
    const label = await screen.findByText(en.adminDashboard.metrics.merchants);
    const card = label.parentElement?.parentElement as HTMLElement;
    await within(card).findByText('4');
    expect(within(card).queryByText(stale)).toBeNull();

    await act(() => client.refetchQueries());

    await waitFor(() => expect(within(card).getByText(stale)).toBeInTheDocument());
    expect(within(card).getByText('4')).toBeInTheDocument();
    expect(screen.getAllByText(stale)).toHaveLength(1);
  });

  it('keeps the metrics, marked stale, when the analytics refresh fails', async () => {
    serve({ ...QUEUES, '/admin/analytics/platform': ANALYTICS }, ['/admin/analytics/platform']);
    const client = renderPage();
    const label = await screen.findByText(en.adminDashboard.metrics.orders);
    const card = label.parentElement?.parentElement as HTMLElement;
    await within(card).findByText('4');

    await act(() => client.refetchQueries());

    // GMV, orders, commission and the impact card: the one query behind them
    // failed. Merchants did not.
    await waitFor(() => expect(screen.getAllByText(stale)).toHaveLength(4));
    expect(within(card).getByText('4')).toBeInTheDocument();
    const impact = screen.getByRole('region', { name: en.adminDashboard.impact.title });
    expect(within(impact).getByText(stale)).toBeInTheDocument();
    // The last figures stay, so the admin still reads them, marked.
    expect(within(impact).getByText('≈ 175 km not driven')).toBeInTheDocument();
    expect(screen.queryByText(en.adminDashboard.errors.metricsTitle)).toBeNull();
  });

  it('keeps every queue, marked stale, when all four refreshes fail', async () => {
    const queues = [
      '/admin/establishments/search?status=pending',
      '/moderation/reports/dashboard/stats',
      '/admin/orders/stats',
      '/admin/support-tickets/stats',
    ];
    serve(QUEUES, queues);
    const client = renderPage();
    await tile('/admin/support-tickets', '0');

    await act(() => client.refetchQueries());

    await waitFor(() => expect(screen.getAllByText(stale)).toHaveLength(4));
    expect(screen.queryByText(en.adminDashboard.errors.queueTitle)).toBeNull();
  });
});
