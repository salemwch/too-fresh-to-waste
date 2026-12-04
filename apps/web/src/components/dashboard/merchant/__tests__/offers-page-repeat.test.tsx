import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import en from '@/messages/en.json';

import { MerchantOffersView } from '../offers-page';

import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { OfferShortcut } from '@/types/dashboard';

/**
 * The page around "Repeat yesterday": the dialog lives only as long as the
 * list it was opened on. When that list goes away (another shop picked), the
 * dialog closes, sends nothing more, and does not come back on its own when
 * the next list arrives. When the Tunisia day changed since the list was
 * fetched, Reload fetches it again and reopens on the fresh one. Driven
 * through the real hooks and TanStack Query, with only the HTTP service
 * replaced.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMerchantOffers: jest.fn(),
    getMyEstablishment: jest.fn(),
    reactivateOffer: jest.fn(),
    getOffer: jest.fn(),
    getOfferShortcuts: jest.fn(),
  },
}));
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: Record<
      | 'getMerchantOffers'
      | 'getMyEstablishment'
      | 'reactivateOffer'
      | 'getOffer'
      | 'getOfferShortcuts',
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
jest.mock('../offer-card', () => ({ OfferCard: () => null }));

const s = en.dashboard.merchantOffers;

/** 10:00 in Tunis on 10 March 2026 (09:00 UTC). */
const NOW = '2026-03-10T09:00:00.000Z';

function shortcut(id: string, over: Partial<OfferShortcut> = {}): OfferShortcut {
  return {
    id,
    title: `Panier ${id}`,
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 5,
    availableFrom: '2026-03-09T11:00:00.000Z',
    availableUntil: '2026-03-09T13:00:00.000Z',
    pickupTimeSlots: [{ startTime: '12:00', endTime: '14:00' }],
    status: 'expired',
    comebackCount: 2,
    establishment: { id: 'est-1', name: 'Boulangerie A' },
    repeatable: 'yes',
    ...over,
  };
}

const shortcutsOf = (yesterday: OfferShortcut[]) => ({
  data: { data: { usual: [], yesterday, truncated: false } },
});
const ok = { data: { data: {} } };

function deferred() {
  let resolve!: (v: unknown) => void;
  let reject!: (e: unknown) => void;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of Object.values(mockDashboard)) fn.mockReset();
  jest.useFakeTimers({ now: new Date(NOW), advanceTimers: true });
  useAuthStore.setState({ activeEstablishmentId: 'est-1' });
  mockDashboard.getMerchantOffers.mockResolvedValue({
    data: {
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 1, hasNext: false, hasPrev: false },
    },
  });
  mockDashboard.getMyEstablishment.mockResolvedValue({
    data: { data: [myEstablishment({ _id: 'est-1', subscriptionStatus: 'paid' })] },
  });
});

afterEach(() => {
  jest.useRealTimers();
  useAuthStore.setState({ activeEstablishmentId: null });
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function mountPage(): void {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <MerchantOffersView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const repeatDialog = () => screen.queryByRole('dialog', { name: s.repeatTitle });
const calledIds = () => mockDashboard.reactivateOffer.mock.calls.map(c => c[0] as string);

async function openRepeat(): Promise<HTMLElement> {
  const button = await screen.findByRole('button', { name: s.repeatYesterday });
  await waitFor(() => expect(button).toBeEnabled());
  fireEvent.click(button);
  // The dialog is its own chunk (next/dynamic), so it arrives after the click.
  return screen.findByRole('dialog', { name: s.repeatTitle });
}

describe('the list the dialog was opened on goes away', () => {
  it('another shop picked mid-run: the dialog closes, sends nothing more, and does not reopen', async () => {
    const nextShop = deferred();
    mockDashboard.getOfferShortcuts.mockImplementation((estId?: string) =>
      estId === 'est-2'
        ? nextShop.promise
        : Promise.resolve(shortcutsOf([shortcut('A'), shortcut('E')])),
    );
    const first = deferred();
    mockDashboard.reactivateOffer.mockReturnValueOnce(first.promise).mockResolvedValue(ok);
    mountPage();

    const dialog = await openRepeat();
    fireEvent.click(within(dialog).getByRole('button', { name: /^Publish/ }));
    await waitFor(() => expect(calledIds()).toEqual(['A']));

    act(() => {
      useAuthStore.setState({ activeEstablishmentId: 'est-2' });
    });
    await waitFor(() => expect(repeatDialog()).not.toBeInTheDocument());

    await act(async () => {
      first.resolve(ok);
    });
    await act(async () => {
      nextShop.resolve(shortcutsOf([shortcut('X', { establishment: { id: 'est-2', name: 'B' } })]));
    });
    await act(async () => {
      jest.advanceTimersByTime(5_000);
    });

    expect(calledIds()).toEqual(['A']);
    expect(repeatDialog()).not.toBeInTheDocument();
  });
});

describe('the Tunisia day changed since the list was fetched', () => {
  it('Reload fetches the list again and reopens on the fresh one', async () => {
    mockDashboard.getOfferShortcuts
      .mockResolvedValueOnce(shortcutsOf([shortcut('A')]))
      .mockResolvedValue(shortcutsOf([shortcut('N')]));
    mockDashboard.reactivateOffer.mockResolvedValue(ok);
    mountPage();

    const dialog = await openRepeat();
    act(() => {
      jest.setSystemTime(new Date('2026-03-11T09:00:00.000Z')); // 10:00 the next day
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Publish/ }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(s.repeatDayChanged);
    expect(mockDashboard.reactivateOffer).not.toHaveBeenCalled();

    fireEvent.click(within(dialog).getByRole('button', { name: s.repeatReload }));

    await waitFor(() => expect(screen.getByTestId('repeat-row-N')).toBeInTheDocument());
    expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledTimes(2);
    const fresh = await screen.findByRole('dialog', { name: s.repeatTitle });
    expect(within(fresh).queryByRole('alert')).not.toBeInTheDocument();
    fireEvent.click(within(fresh).getByRole('button', { name: /^Publish/ }));
    await waitFor(() => expect(calledIds()).toEqual(['N']));
  });

  it('a failed reload leaves the dialog closed', async () => {
    mockDashboard.getOfferShortcuts
      .mockResolvedValueOnce(shortcutsOf([shortcut('A')]))
      .mockRejectedValue({ isAxiosError: true, message: 'Network Error' });
    mountPage();

    const dialog = await openRepeat();
    act(() => {
      jest.setSystemTime(new Date('2026-03-11T09:00:00.000Z'));
    });
    fireEvent.click(within(dialog).getByRole('button', { name: /^Publish/ }));
    fireEvent.click(await within(dialog).findByRole('button', { name: s.repeatReload }));

    await waitFor(() => expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledTimes(2));
    await act(async () => {
      jest.advanceTimersByTime(1_000);
    });
    expect(repeatDialog()).not.toBeInTheDocument();
  });
});
