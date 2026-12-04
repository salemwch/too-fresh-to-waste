import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

import { MerchantOffersView } from '../offers-page';
import { shopPublishBlock, shopStatusBlock } from '../shop-publish-block';

/**
 * Why a shop cannot put offers on sale, by its state. The offers page used to
 * say "awaiting approval" for any shop that was not active: a suspended, a
 * refused or a closed shop was told to wait for an approval that would never
 * come. Each state now has its own words, mirroring the API's refusal codes
 * (`ESTABLISHMENT_PENDING_APPROVAL | _SUSPENDED | _REJECTED | _INACTIVE`).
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

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  for (const fn of Object.values(mockDashboard)) fn.mockReset();
  mockDashboard.getMerchantOffers.mockResolvedValue({
    data: {
      data: [],
      meta: { page: 1, limit: 10, total: 0, totalPages: 0, hasNext: false, hasPrev: false },
    },
  });
  mockDashboard.getOfferShortcuts.mockResolvedValue({
    data: { data: { usual: [], yesterday: [], truncated: false } },
  });
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale, shop: Partial<MyEstablishment>) {
  mockDashboard.getMyEstablishment.mockResolvedValue({
    data: { data: [myEstablishment({ _id: 'est-1', subscriptionStatus: 'paid', ...shop })] },
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <MerchantOffersView />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const BANNERS = [
  ['pending', 'approvalTitle', 'approvalMessage'],
  ['suspended', 'suspendedTitle', 'suspendedMessage'],
  ['rejected', 'rejectedTitle', 'rejectedMessage'],
  ['inactive', 'inactiveTitle', 'inactiveMessage'],
] as const;

describe('the offers page banner', () => {
  describe.each(['en', 'fr', 'ar'] as const)('%s', locale => {
    it.each(BANNERS)(
      '%s: its own title and message, no other state',
      async (status, title, message) => {
        renderPage(locale, { status });
        const t = MESSAGES[locale].dashboard.merchantOffers;

        expect(await screen.findByText(t[title])).toBeInTheDocument();
        expect(screen.getByText(t[message])).toBeInTheDocument();
        for (const [other, otherTitle] of BANNERS) {
          if (other !== status) expect(screen.queryByText(t[otherTitle])).toBeNull();
        }
      },
    );
  });

  it('an active shop shows no banner', async () => {
    renderPage('en', { status: 'active' });
    const t = en.dashboard.merchantOffers;

    await screen.findByText(t.newOffer);
    // The establishment answer has landed once the list query has been asked.
    await new Promise(resolve => setTimeout(resolve, 0));
    for (const [, title] of BANNERS) expect(screen.queryByText(t[title])).toBeNull();
  });
});

type ShopState = Pick<MyEstablishment, 'status' | 'subscriptionStatus'>;

describe('shopPublishBlock', () => {
  it.each<[ShopState, ReturnType<typeof shopPublishBlock>]>([
    [{ status: 'active', subscriptionStatus: 'paid' }, null],
    [{ status: 'active', subscriptionStatus: 'trial' }, null],
    [{ status: 'pending', subscriptionStatus: 'trial' }, 'pending'],
    [{ status: 'suspended', subscriptionStatus: 'paid' }, 'suspended'],
    [{ status: 'rejected', subscriptionStatus: 'trial' }, 'rejected'],
    [{ status: 'inactive', subscriptionStatus: 'paid' }, 'inactive'],
    // The API checks the subscription first; so does the page.
    [{ status: 'pending', subscriptionStatus: 'suspended' }, 'subscriptionSuspended'],
    [{ status: 'active', subscriptionStatus: 'suspended' }, 'subscriptionSuspended'],
  ])('%j -> %s', (shop, expected) => {
    expect(shopPublishBlock(shop)).toBe(expected);
  });

  it('a status a newer API adds reads as awaiting approval, not as open', () => {
    // The cast stands for a server that deployed a status before this page
    // learned it: the generated type cannot hold a value it does not know yet.
    const later = 'archived' as MyEstablishment['status'];
    expect(shopPublishBlock({ status: later, subscriptionStatus: 'paid' })).toBe('pending');
    expect(shopStatusBlock(later)).toBe('pending');
  });

  it('no shop status reads as awaiting approval', () => {
    expect(shopStatusBlock(undefined)).toBe('pending');
  });

  it.each([null, undefined])('says nothing before the shop is known (%p)', shop => {
    expect(shopPublishBlock(shop)).toBeNull();
  });

  it('shopStatusBlock ignores the subscription: the banner is about the shop', () => {
    expect(shopStatusBlock('active')).toBeNull();
    expect(shopStatusBlock('suspended')).toBe('suspended');
  });
});
