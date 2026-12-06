import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { apiResponse } from '@/test-support/api-response';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MerchantOffer } from '@/types/dashboard';

import { MerchantOffersView } from '../offers-page';

/**
 * The picture on each offer card of the Offers page (DESIGN.md §13.18): the
 * offer's photo, else its own shop's photo, else that shop's cover. `my-offers`
 * names the shop but sends no id, so the page finds the shop among the
 * merchant's own (`offerShop`), from the list it already holds: no request per
 * card. Driven through the real page and hooks, only the HTTP service replaced.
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

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const OFFER_PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/o1.webp';
const SHOP_A_PHOTO = 'https://example.supabase.co/storage/v1/object/public/shops/a.webp';
const SHOP_A = myEstablishment({
  _id: 'est-A',
  name: 'Boulangerie A',
  type: 'bakery',
  subscriptionStatus: 'paid',
  images: [SHOP_A_PHOTO],
});
const SHOP_B = myEstablishment({
  _id: 'est-B',
  name: 'Café B',
  type: 'cafe',
  subscriptionStatus: 'paid',
  images: [],
});

function offer(id: string, shopName: string, over: Partial<MerchantOffer> = {}): MerchantOffer {
  return {
    id,
    title: `Panier ${id}`,
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 5,
    availableQuantity: 3,
    availableUntil: '2026-12-06T20:00:00.000Z',
    status: 'active',
    isFeatured: false,
    establishment: { name: shopName },
    ctaState: 'available',
    ...over,
  };
}

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  useAuthStore.setState({ activeEstablishmentId: null });
  for (const fn of Object.values(mockDashboard)) fn.mockReset();
  mockDashboard.getOfferShortcuts.mockResolvedValue(
    apiResponse({ usual: [], yesterday: [], truncated: false }),
  );
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(offers: MerchantOffer[], locale: Locale = 'en') {
  mockDashboard.getMerchantOffers.mockResolvedValue(
    apiResponse(offers, {
      page: 1,
      limit: 10,
      total: offers.length,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    }),
  );
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <div dir={locale === 'ar' ? 'rtl' : 'ltr'}>
          <MerchantOffersView />
        </div>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** The card of the offer titled `title`: its outer box. */
async function cardOf(title: string): Promise<HTMLElement> {
  const name = await screen.findByText(title, { selector: 'p' });
  return name.closest('.rounded-xl') as HTMLElement;
}

describe('the picture on each offer card', () => {
  it("the offer's own photo first, with the offer's title as its alt", async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP_A]));
    renderPage([offer('o1', 'Boulangerie A', { image: OFFER_PHOTO })]);
    const card = await cardOf('Panier o1');
    expect(within(card).getByRole('img', { name: 'Panier o1' })).toHaveAttribute(
      'src',
      OFFER_PHOTO,
    );
  });

  it("all shops, several of them: each offer shows its own shop's photo or cover, by name", async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP_A, SHOP_B]));
    renderPage([offer('o1', 'Boulangerie A'), offer('o2', 'Café B')]);

    const first = await cardOf('Panier o1');
    await waitFor(() =>
      expect(within(first).getByRole('img', { name: 'Panier o1' })).toHaveAttribute(
        'src',
        SHOP_A_PHOTO,
      ),
    );
    const second = await cardOf('Panier o2');
    const cover = within(second).getByRole('img', { name: 'Café B' });
    expect(cover).toHaveAttribute('data-cover-type', 'cafe');
    expect(second.querySelector('img')).toBeNull();
  });

  it('the shop picked in the switcher is the shop of every offer listed, whatever its name', async () => {
    useAuthStore.setState({ activeEstablishmentId: 'est-A' });
    mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP_A, SHOP_B]));
    renderPage([offer('o1', 'Ancien nom')]);
    const card = await cardOf('Panier o1');
    await waitFor(() =>
      expect(within(card).getByRole('img', { name: 'Panier o1' })).toHaveAttribute(
        'src',
        SHOP_A_PHOTO,
      ),
    );
  });

  it('reads the shops once, not once per card', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP_A, SHOP_B]));
    renderPage([offer('o1', 'Boulangerie A'), offer('o2', 'Café B'), offer('o3', 'Café B')]);
    await cardOf('Panier o3');
    expect(mockDashboard.getMyEstablishment).toHaveBeenCalledTimes(1);
  });

  it.each(['fr', 'ar'] as const)('the cover is named by the shop in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP_B]));
    renderPage([offer('o2', 'Café B')], locale);
    const card = await cardOf('Panier o2');
    expect(await within(card).findByRole('img', { name: 'Café B' })).toBe(
      within(card).getByTestId('offer-cover'),
    );
  });
});
