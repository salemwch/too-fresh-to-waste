import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';
import { OfferStatus } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { MerchantOffersView } from '../offers-page';

import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MerchantOffer } from '@/types/dashboard';

/**
 * A paused offer on the merchant's offers page. It had no tab, so it showed
 * under All only and the counts left it out; the card could neither pause an
 * active offer nor resume a paused one. Pause and Resume now call
 * `PATCH /offers/:id/pause` and `/resume`, and a refusal says the server's
 * reason and its reference. Driven through the real hooks, with only the HTTP
 * service replaced and the real toaster rendering what the merchant sees.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMerchantOffers: jest.fn(),
    getMyEstablishment: jest.fn(),
    getOfferShortcuts: jest.fn(),
    pauseOffer: jest.fn(),
    resumeOffer: jest.fn(),
  },
}));
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: Record<
      | 'getMerchantOffers'
      | 'getMyEstablishment'
      | 'getOfferShortcuts'
      | 'pauseOffer'
      | 'resumeOffer',
      jest.Mock
    >;
  }
).dashboardService;

jest.mock('../one-off-offer-panel', () => ({ OneOffOfferPanel: () => null }));
// Under test in daily-bags/__tests__/bag-listings-section.test.tsx; here, only that the page shows it.
jest.mock('../daily-bags/bag-listings-section', () => ({
  BagListingsSection: () => <section aria-label='Surprise Bags section' />,
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));
// The card is under test in offer-card-status.test.tsx; here the page wires it.
jest.mock('../offer-card', () => ({
  OfferCard: (props: Record<string, () => void>) => (
    <div>
      {['onPause', 'onResume'].map(action => (
        <button key={action} type='button' onClick={props[action]}>
          card {action}
        </button>
      ))}
    </div>
  ),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const OFFER: MerchantOffer = {
  id: 'offer-1',
  title: 'Panier du jour',
  type: 'surprise_bag',
  pricing: { originalPrice: 20, discountedPrice: 8 } as MerchantOffer['pricing'],
  totalQuantity: 5,
  availableQuantity: 5,
  availableFrom: '2026-10-25T08:00:00.000Z',
  availableUntil: '2026-10-25T12:00:00.000Z',
  status: 'paused',
  isFeatured: false,
  establishment: { name: 'Boulangerie A' },
  ctaState: 'available',
};

/** How many offers the API counts in each status (the tab counts ask with limit 1). */
const COUNTS: Record<OfferStatus, number> = {
  [OfferStatus.ACTIVE]: 4,
  [OfferStatus.PAUSED]: 2,
  [OfferStatus.DRAFT]: 1,
  [OfferStatus.SOLD_OUT]: 3,
  [OfferStatus.EXPIRED]: 5,
  [OfferStatus.CANCELLED]: 6,
  [OfferStatus.SUSPENDED]: 7,
};
const ALL = Object.values(COUNTS).reduce((sum, n) => sum + n, 0);

const refused = (message: string) => ({
  isAxiosError: true,
  message: 'Request failed with status code 400',
  response: {
    status: 400,
    data: { status: 400, code: 'OFFER_WINDOW_PASSED', message, errorId: 'ERR-PAUSE-7' },
  },
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of Object.values(mockDashboard)) fn.mockReset();
  mockDashboard.getMerchantOffers.mockImplementation(
    (_page: number, limit: number, status?: OfferStatus) =>
      Promise.resolve({
        data: {
          data: limit > 1 ? [OFFER] : [],
          meta: {
            page: 1,
            limit,
            total: limit > 1 ? 1 : status ? COUNTS[status] : ALL,
            totalPages: 1,
            hasNext: false,
            hasPrev: false,
          },
        },
      }),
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

async function renderPage(locale: Locale): Promise<void> {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <MerchantOffersView />
        <Toaster />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  await screen.findByRole('button', { name: 'card onPause' });
}

/** A status tab's button: its label, then its count. */
const tab = (label: string) =>
  screen.getByRole('button', { name: new RegExp(`^${label}\\s*\\d+$`) });

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].dashboard.merchantOffers;
  const TAB_LABEL: Record<OfferStatus, string> = {
    [OfferStatus.ACTIVE]: t.tabActive,
    [OfferStatus.PAUSED]: t.tabPaused,
    [OfferStatus.DRAFT]: t.tabDraft,
    [OfferStatus.SOLD_OUT]: t.tabSoldOut,
    [OfferStatus.EXPIRED]: t.tabExpired,
    [OfferStatus.CANCELLED]: t.tabCancelled,
    [OfferStatus.SUSPENDED]: t.tabSuspended,
  };

  it('every status has a tab with its own count, and All counts them all', async () => {
    await renderPage(locale);

    for (const status of Object.values(OfferStatus)) {
      await waitFor(() => expect(tab(TAB_LABEL[status])).toHaveTextContent(`${COUNTS[status]}`));
    }
    await waitFor(() => expect(tab(t.tabAll)).toHaveTextContent(`${ALL}`));
  });

  it('shows the Surprise Bags section above the offer list', async () => {
    await renderPage(locale);

    const section = screen.getByRole('region', { name: 'Surprise Bags section' });
    const firstCard = screen.getByRole('button', { name: 'card onPause' });
    // DOCUMENT_POSITION_FOLLOWING: the list comes after the section.
    expect(
      section.compareDocumentPosition(firstCard) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('the Paused tab lists the paused offers', async () => {
    await renderPage(locale);

    fireEvent.click(tab(t.tabPaused));

    await waitFor(() =>
      expect(mockDashboard.getMerchantOffers).toHaveBeenCalledWith(
        1,
        10,
        OfferStatus.PAUSED,
        undefined,
        expect.anything(),
      ),
    );
  });

  it.each([
    ['onPause', 'pauseOffer'],
    ['onResume', 'resumeOffer'],
  ] as const)('%s calls its route for that offer', async (action, call) => {
    mockDashboard[call].mockResolvedValue({ data: { data: { _id: 'offer-1' } } });
    await renderPage(locale);

    fireEvent.click(screen.getByRole('button', { name: `card ${action}` }));

    await waitFor(() => expect(mockDashboard[call]).toHaveBeenCalledWith('offer-1'));
    expect(screen.queryByText(t.actionFailed)).toBeNull();
  });

  it.each([
    ['onPause', 'pauseOffer'],
    ['onResume', 'resumeOffer'],
  ] as const)("a refused %s shows the server's reason and its reference", async (action, call) => {
    const reason = `${locale}: the pickup window has passed (${action})`;
    mockDashboard[call].mockRejectedValue(refused(reason));
    await renderPage(locale);

    fireEvent.click(screen.getByRole('button', { name: `card ${action}` }));

    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(screen.getByText(/ERR-PAUSE-7/)).toBeInTheDocument();
    expect(screen.queryByText(/status code/)).toBeNull();
  });
});
