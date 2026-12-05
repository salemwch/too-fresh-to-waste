import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactNode } from 'react';

import { useMerchantOffersFiltered } from '@/hooks/use-merchant-dashboard';
import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';

import { MerchantOffersView } from '../offers-page';

import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MerchantOffer } from '@/types/dashboard';

/**
 * The merchant Offers page searches, filters and sorts on the server. It used
 * to filter the 10 offers of the loaded page in the browser, so an offer on
 * page 2 was never found by its name. Driven through the real hooks and
 * TanStack Query, with only the HTTP service replaced (what goes on the wire
 * is `services/__tests__/dashboard-service-merchant-offers.test.ts`).
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMerchantOffers: jest.fn(),
    getMyEstablishment: jest.fn(),
    getOfferShortcuts: jest.fn(),
  },
}));
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: Record<
      'getMerchantOffers' | 'getMyEstablishment' | 'getOfferShortcuts',
      jest.Mock
    >;
  }
).dashboardService;

jest.mock('../one-off-offer-panel', () => ({ OneOffOfferPanel: () => null }));
// Under test in daily-bags/__tests__/bag-listings-section.test.tsx.
jest.mock('../daily-bags/bag-listings-section', () => ({ BagListingsSection: () => null }));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));
jest.mock('@/components/dashboard/merchant/edit-offer-modal', () => ({
  EditOfferModal: () => null,
}));
// The card's own buttons are disabled by `isPending`; one stands for them all.
jest.mock('../offer-card', () => ({
  OfferCard: ({ offer, isPending }: { offer: MerchantOffer; isPending: boolean }) => (
    <div>
      <p>{offer.title}</p>
      <button type='button' disabled={isPending}>
        act on {offer.title}
      </button>
    </div>
  ),
}));

const s = en.dashboard.merchantOffers;
const NEXT = en.common.table.nextPage;

const offer = (id: string, title: string): MerchantOffer => ({
  id,
  title,
  type: 'surprise_bag',
  pricing: { originalPrice: 20, discountedPrice: 8 } as MerchantOffer['pricing'],
  totalQuantity: 5,
  availableQuantity: 5,
  availableFrom: '2026-10-25T08:00:00.000Z',
  availableUntil: '2026-10-25T12:00:00.000Z',
  status: 'expired',
  isFeatured: false,
  establishment: { name: 'Boulangerie A' },
  ctaState: 'available',
});

const page = (offers: MerchantOffer[], current: number, totalPages: number) => ({
  data: {
    data: offers,
    meta: {
      page: current,
      limit: 10,
      total: totalPages * 10,
      totalPages,
      hasNext: current < totalPages,
      hasPrev: current > 1,
    },
  },
});

type Filters = { search?: string; type?: string; sortBy?: string; sortOrder?: string };

/** The list requests the page made (the status counts ask for 1 offer, not 10). */
const listCalls = (): unknown[][] =>
  mockDashboard.getMerchantOffers.mock.calls.filter(call => call[1] === 10);
const lastListCall = (): unknown[] => listCalls().at(-1) ?? [];
const searchesSent = (): string[] =>
  listCalls()
    .map(call => (call[4] as Filters | undefined)?.search)
    .filter((v): v is string => typeof v === 'string');

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  useAuthStore.setState({ activeEstablishmentId: null });
  mockDashboard.getMerchantOffers.mockReset();
  mockDashboard.getMyEstablishment.mockReset();
  mockDashboard.getMerchantOffers.mockImplementation((p: number) =>
    Promise.resolve(page([offer(`o-${p}`, `Panier page ${p}`)], p, 3)),
  );
  mockDashboard.getMyEstablishment.mockResolvedValue({
    data: { data: [myEstablishment({ _id: 'est-1', subscriptionStatus: 'paid' })] },
  });
  mockDashboard.getOfferShortcuts.mockResolvedValue({
    data: { data: { usual: [], yesterday: [], truncated: false } },
  });
});

afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function wrapper({ children }: { children: ReactNode }) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return (
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {children}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

async function renderPage(): Promise<void> {
  render(<MerchantOffersView />, { wrapper });
  await screen.findByText('Panier page 1');
}

async function goToPage2(): Promise<void> {
  fireEvent.click(screen.getByRole('button', { name: NEXT }));
  await screen.findByText('Panier page 2');
}

const searchBox = (): HTMLElement => screen.getByPlaceholderText(s.searchPlaceholder);
const sortSelect = (): HTMLElement => screen.getByDisplayValue(s.newest);
const optionValue = (label: string): string =>
  (screen.getByRole('option', { name: label }) as HTMLOptionElement).value;

describe('search', () => {
  it('is sent once typing settles, from page 1, and each keystroke is not a request', async () => {
    await renderPage();
    await goToPage2();

    for (const typed of ['c', 'cr', 'cro', 'crois', '  croissant ']) {
      fireEvent.change(searchBox(), { target: { value: typed } });
    }

    await waitFor(() => expect(lastListCall()[4]).toEqual({ search: 'croissant' }));
    expect(lastListCall()[0]).toBe(1);
    expect(searchesSent()).toEqual(['croissant']);
  });

  it('the old search is never fetched again for page 1 while the new one settles', async () => {
    await renderPage();
    fireEvent.change(searchBox(), { target: { value: 'brik' } });
    await waitFor(() => expect(searchesSent()).toEqual(['brik']));
    await goToPage2();

    fireEvent.change(searchBox(), { target: { value: 'pizza' } });
    await waitFor(() => expect(lastListCall()[4]).toEqual({ search: 'pizza' }));
    const brikPage1 = listCalls().filter(
      call => call[0] === 1 && (call[4] as Filters).search === 'brik',
    );
    expect(brikPage1).toHaveLength(1);
  });

  it('shows what the server found, with no browser filter hiding it', async () => {
    mockDashboard.getMerchantOffers.mockImplementation(
      (p: number, _limit: number, _status: unknown, _est: unknown, filters?: Filters) =>
        Promise.resolve(
          filters?.search
            ? // The server matches forgivingly: "crois" finds "Croissant".
              page([offer('c-1', 'Croissant amande')], 1, 1)
            : page([offer(`o-${p}`, `Panier page ${p}`)], p, 3),
        ),
    );
    await renderPage();
    fireEvent.change(searchBox(), { target: { value: 'crois amande' } });
    expect(await screen.findByText('Croissant amande')).toBeInTheDocument();
  });

  it('clearing the box applies at once, from page 1, without waiting', async () => {
    await renderPage();
    fireEvent.change(searchBox(), { target: { value: 'brik' } });
    await waitFor(() => expect(searchesSent()).toEqual(['brik']));
    await goToPage2();
    const before = listCalls().length;
    const searchesBefore = searchesSent().length;

    fireEvent.click(screen.getByDisplayValue('brik').parentElement!.querySelector('button')!);

    // The unfiltered page 1 (cached from the first load) is back well inside
    // the 300 ms the search waits for, and the old search is not asked again.
    expect(
      await screen.findByText('Panier page 1', undefined, { timeout: 150 }),
    ).toBeInTheDocument();
    expect(searchesSent()).toHaveLength(searchesBefore);
    expect(
      listCalls()
        .slice(before)
        .every(call => call[0] === 1),
    ).toBe(true);
  });

  it('is capped at the length the server takes', () => {
    render(<MerchantOffersView />, { wrapper });
    const spec = JSON.parse(
      readFileSync(join(__dirname, '../../../../../../../packages/shared/openapi.json'), 'utf8'),
    ) as {
      paths: Record<
        string,
        { get: { parameters: Array<{ name: string; schema: { maxLength?: number } }> } }
      >;
    };
    const serverMax = spec.paths['/api/v1/offers/my-offers']!.get.parameters.find(
      p => p.name === 'search',
    )!.schema.maxLength;
    expect(serverMax).toEqual(expect.any(Number));
    expect(searchBox()).toHaveAttribute('maxLength', String(serverMax));
  });
});

describe('sort and type', () => {
  it.each([
    [s.priceAsc, { sortBy: 'pricing.discountedPrice', sortOrder: 'asc' }],
    [s.priceDesc, { sortBy: 'pricing.discountedPrice', sortOrder: 'desc' }],
    [s.oldest, { sortBy: 'createdAt', sortOrder: 'asc' }],
  ])('sorting by "%s" asks the server, from page 1', async (label, expected) => {
    await renderPage();
    await goToPage2();

    fireEvent.change(sortSelect(), { target: { value: optionValue(label) } });

    await waitFor(() => expect(lastListCall()[4]).toEqual(expected));
    expect(lastListCall()[0]).toBe(1);
  });

  it('switching ascending to descending on page 1 asks again (the order is in the cache key)', async () => {
    await renderPage();
    fireEvent.change(sortSelect(), { target: { value: optionValue(s.priceAsc) } });
    await waitFor(() =>
      expect(lastListCall()[4]).toEqual(expect.objectContaining({ sortOrder: 'asc' })),
    );

    fireEvent.change(screen.getByDisplayValue(s.priceAsc), {
      target: { value: optionValue(s.priceDesc) },
    });
    await waitFor(() =>
      expect(lastListCall()[4]).toEqual({ sortBy: 'pricing.discountedPrice', sortOrder: 'desc' }),
    );
  });

  it('the type filter on page 1 asks again (the type is in the cache key)', async () => {
    await renderPage();
    fireEvent.change(screen.getByDisplayValue(s.allTypes), { target: { value: 'meal_deal' } });
    await waitFor(() => expect(lastListCall()[4]).toEqual({ type: 'meal_deal' }));
    expect(lastListCall()[0]).toBe(1);
  });

  it('a search, type and sort together are one request with all three', async () => {
    await renderPage();
    fireEvent.change(screen.getByDisplayValue(s.allTypes), { target: { value: 'surprise_bag' } });
    fireEvent.change(sortSelect(), { target: { value: optionValue(s.priceAsc) } });
    fireEvent.change(searchBox(), { target: { value: 'brik' } });

    await waitFor(() =>
      expect(lastListCall()[4]).toEqual({
        search: 'brik',
        type: 'surprise_bag',
        sortBy: 'pricing.discountedPrice',
        sortOrder: 'asc',
      }),
    );
  });
});

it('the status counts never carry the search, type or sort', async () => {
  await renderPage();
  fireEvent.change(screen.getByDisplayValue(s.allTypes), { target: { value: 'meal_deal' } });
  fireEvent.change(searchBox(), { target: { value: 'brik' } });
  await waitFor(() => expect(searchesSent()).toEqual(['brik']));

  const countCalls = mockDashboard.getMerchantOffers.mock.calls.filter(call => call[1] === 1);
  expect(countCalls.length).toBeGreaterThan(0);
  for (const call of countCalls) {
    expect(call[4]).toBeUndefined();
  }
});

it('while another search loads, the previous rows cannot be acted on or paged from', async () => {
  await renderPage();
  mockDashboard.getMerchantOffers.mockImplementation(
    (p: number, _limit: number, _s: unknown, _e: unknown, filters?: Filters) =>
      filters?.search
        ? new Promise(() => {}) // still loading
        : Promise.resolve(page([offer(`o-${p}`, `Panier page ${p}`)], p, 3)),
  );
  expect(screen.getByRole('button', { name: 'act on Panier page 1' })).toBeEnabled();
  expect(screen.getByRole('button', { name: NEXT })).toBeEnabled();

  fireEvent.change(searchBox(), { target: { value: 'brik' } });

  await waitFor(() =>
    expect(screen.getByRole('button', { name: 'act on Panier page 1' })).toBeDisabled(),
  );
  expect(screen.getByRole('button', { name: NEXT })).toBeDisabled();
});

it('a page past the end of another shop moves back to its last page', async () => {
  mockDashboard.getMerchantOffers.mockImplementation(
    (p: number, _limit: number, _s: unknown, est?: string) =>
      Promise.resolve(
        est === 'est-2'
          ? page(p === 1 ? [offer('b-1', 'Shop two offer')] : [], p, 1)
          : page([offer(`o-${p}`, `Panier page ${p}`)], p, 3),
      ),
  );
  await renderPage();
  await goToPage2();
  fireEvent.click(screen.getByRole('button', { name: NEXT }));
  await screen.findByText('Panier page 3');

  act(() => useAuthStore.getState().setActiveEstablishmentId('est-2'));

  expect(await screen.findByText('Shop two offer')).toBeInTheDocument();
  expect(lastListCall().slice(0, 1)).toEqual([1]);
});

it('a caller that names no filters sends none (the dashboard side panel)', async () => {
  mockDashboard.getMerchantOffers.mockResolvedValue(page([], 1, 1));
  const { result } = renderHook(() => useMerchantOffersFiltered(1, 3, 'active'), { wrapper });
  await waitFor(() => expect(result.current.isSuccess).toBe(true));
  expect(mockDashboard.getMerchantOffers).toHaveBeenCalledWith(1, 3, 'active', undefined, {});
});
