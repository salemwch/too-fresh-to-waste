import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { LOW_PICKUP_THRESHOLD, PRICE_VIOLATION_MIN_DISCOUNT } from '@/lib/admin-thresholds';
import { apiClient } from '@/lib/api-client';
import { MISSING_VALUE } from '@/lib/format';
import en from '@/messages/en.json';

import AdminOffersPage from '../page';

/**
 * The "Price violations" and "Low pickup" cards, read through the real hooks
 * with only the API client mocked. Both were hard-coded to `MISSING_VALUE`
 * while the page's own tabs listed the offers behind them.
 *
 * The list bodies are the backend's: rows in `data`, the count in `meta`
 * (`OfferManagementController`, then the global TransformInterceptor). The
 * hooks once read `data` as `{ data, total }`, so the tabs were always empty.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const t = en.dashboard.adminOffers.stats;
const stale = en.adminDashboard.stale;

const LOW_PICKUP = '/admin/offers/low-pickup-rate';
const VIOLATIONS = '/admin/offers/price-violations';

const envelope = (data: unknown, meta?: unknown) => ({
  data: {
    status: 200,
    message: 'ok',
    data,
    ...(meta ? { meta } : {}),
    timestamp: '2026-11-02T19:00:00.000Z',
  },
});

/** A page of a list endpoint, sent as the backend sends it. */
class ListPage {
  constructor(
    readonly total: number,
    readonly rows: readonly unknown[] = [],
  ) {}
}
const page = (total: number, rows: readonly unknown[] = []) => new ListPage(total, rows);

/**
 * Bodies by URL; `Error` fails that request, and anything unlisted fails too.
 * A URL in `refetchFails` answers its first request and fails after it.
 */
function serve(bodies: Record<string, unknown>, refetchFails: readonly string[] = []) {
  const served = new Set<string>();
  mockGet.mockImplementation(async url => {
    const key = String(url);
    if (refetchFails.includes(key) && served.has(key)) {
      throw new Error('503');
    }
    served.add(key);
    const body = bodies[key];
    if (body === undefined || body instanceof Error) {
      throw body ?? new Error(`unmocked ${key}`);
    }
    if (body instanceof ListPage) {
      const meta = {
        page: 1,
        limit: 20,
        total: body.total,
        totalPages: 1,
        hasNext: false,
        hasPrev: false,
      };
      return envelope(body.rows, meta);
    }
    return envelope(body);
  });
}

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
        <AdminOffersPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  return client;
}

/** The card a label heads, by the label's `span`. */
async function card(label: string): Promise<HTMLElement> {
  const span = await screen.findByText(label, { selector: 'span' });
  return span.parentElement?.parentElement as HTMLElement;
}

describe('Price violations and Low pickup cards', () => {
  it("show each endpoint's total, asking with the thresholds the tabs use", async () => {
    serve({ [VIOLATIONS]: page(7), [LOW_PICKUP]: page(12) });
    renderPage();

    expect(await within(await card(t.priceViolations)).findByText('7')).toBeInTheDocument();
    expect(await within(await card(t.lowPickup)).findByText('12')).toBeInTheDocument();

    // Page 1 with the tabs' thresholds: the same query key as the tab's first page.
    expect(mockGet).toHaveBeenCalledWith(VIOLATIONS, {
      params: { minDiscount: PRICE_VIOLATION_MIN_DISCOUNT, page: 1, limit: 20 },
    });
    expect(mockGet).toHaveBeenCalledWith(LOW_PICKUP, {
      params: { threshold: LOW_PICKUP_THRESHOLD, page: 1, limit: 20 },
    });
    expect(screen.queryByText(stale)).toBeNull();
  });

  it('show a skeleton while their request is in flight, not a missing figure', async () => {
    mockGet.mockImplementation(() => new Promise(() => {}));
    renderPage();

    for (const label of [t.priceViolations, t.lowPickup]) {
      const found = await card(label);
      // `Skeleton` is the one `animate-pulse` element a card can hold.
      expect(found.querySelector('.animate-pulse')).not.toBeNull();
      expect(within(found).queryByText(MISSING_VALUE)).toBeNull();
    }
  });

  it('show 0 as a real answer', async () => {
    serve({ [VIOLATIONS]: page(0), [LOW_PICKUP]: page(0) });
    renderPage();

    expect(await within(await card(t.priceViolations)).findByText('0')).toBeInTheDocument();
    expect(await within(await card(t.lowPickup)).findByText('0')).toBeInTheDocument();
  });

  it('show a missing figure when their request failed', async () => {
    serve({ [VIOLATIONS]: new Error('503'), [LOW_PICKUP]: page(12) });
    renderPage();

    expect(await within(await card(t.lowPickup)).findByText('12')).toBeInTheDocument();
    const violations = await card(t.priceViolations);
    await waitFor(() => expect(within(violations).getByText(MISSING_VALUE)).toBeInTheDocument());
    // A first-load failure has no old figure to call stale.
    expect(screen.queryByText(stale)).toBeNull();
  });

  it.each([
    { failing: LOW_PICKUP, label: t.lowPickup, value: '12', other: t.priceViolations },
    { failing: VIOLATIONS, label: t.priceViolations, value: '7', other: t.lowPickup },
  ])(
    '$label: keeps the last total and says it is not up to date when a refresh fails',
    async ({ failing, label, value, other }) => {
      serve({ [VIOLATIONS]: page(7), [LOW_PICKUP]: page(12) }, [failing]);
      const client = renderPage();
      const failed = await card(label);
      await within(failed).findByText(value);

      await act(() => client.refetchQueries());

      await waitFor(() => expect(within(failed).getByText(stale)).toBeInTheDocument());
      expect(within(failed).getByText(value)).toBeInTheDocument();
      expect(within(await card(other)).queryByText(stale)).toBeNull();
    },
  );
});

describe('The Low pickup tab', () => {
  it('lists the offers its endpoint returns', async () => {
    const offer = {
      _id: 'o1',
      title: 'Croissant bag',
      status: 'expired',
      pricing: { discountPercentage: 50, discountedPrice: 5 },
      totalQuantity: 10,
      soldQuantity: 1,
      pickupRate: 0.1,
      categories: [],
      availableFrom: '2026-11-01T08:00:00.000Z',
      availableUntil: '2026-11-01T18:00:00.000Z',
      establishment: { name: 'Bakery', type: 'bakery' },
    };
    serve({ [VIOLATIONS]: page(0), [LOW_PICKUP]: page(1, [offer]) });
    renderPage();

    fireEvent.mouseDown(
      await screen.findByRole('tab', { name: en.dashboard.adminOffers.tabs.lowPickup }),
    );

    expect(await screen.findByText('Croissant bag')).toBeInTheDocument();
    expect(screen.queryByText(en.dashboard.adminOffers.lowPickupEmpty)).toBeNull();
  });
});

describe('The offer stats cards', () => {
  const STATS = '/admin/offers/stats';
  const OFFER_STATS = {
    countByStatus: { active: 5 },
    totalSoldBags: 40,
    avgDiscountPercentage: 55,
    platformPickupRate: 0.8,
    featuredCount: 2,
  };

  it('keep their figures and each say they are not up to date when a refresh fails', async () => {
    serve({ [STATS]: OFFER_STATS, [VIOLATIONS]: page(7), [LOW_PICKUP]: page(12) }, [STATS]);
    const client = renderPage();
    const active = await card(t.totalActive);
    await within(active).findByText('5');
    expect(screen.queryByText(stale)).toBeNull();

    await act(() => client.refetchQueries());

    await waitFor(() => expect(within(active).getByText(stale)).toBeInTheDocument());
    expect(within(active).getByText('5')).toBeInTheDocument();
    for (const label of [t.totalBagsSold, t.avgDiscount, t.pickupRate, t.featured]) {
      expect(within(await card(label)).getByText(stale)).toBeInTheDocument();
    }
    // The two list-backed cards refreshed fine.
    expect(screen.getAllByText(stale)).toHaveLength(5);
  });
});
