import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { DonationPoolStatus } from '@/types/dashboard';

import CommunityPage from '../page';

/**
 * The fund section of the merchant Community page shows the pool
 * `GET /donations/stats` answers. The pool never ends (owner, 2026-11-18), so
 * a pool that is not `active` is a round the old season stop left complete:
 * it is not running today, and its progress reads "Goal reached", not
 * "Collection progress".
 */

const mockGetDonationStats = jest.fn();
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getDonationStats: () => mockGetDonationStats(),
    getMonthlyBagGoalStats: () => Promise.reject(new Error('not under test')),
  },
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  ...jest.requireActual('@/hooks/use-merchant-dashboard'),
  useSocialImpact: () => ({ data: undefined }),
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));

const LOCALES = { en, fr, ar } as const;

function pool(status: DonationPoolStatus) {
  return {
    totalDonations: 480,
    targetAmount: 480,
    mealCount: 120,
    contributorCount: 9,
    progressPercentage: 100,
    status,
    cause: 'Medicine for elderly people',
    activeGoalCategory: 'MEDICINE',
    currency: 'TND',
    categoryProgress: [],
    season: 2,
    goalIndex: 4,
    completedGoals: [],
  };
}

let intlErrors: IntlError[] = [];
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: keyof typeof LOCALES) {
  intlErrors = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={LOCALES[locale]}
        onError={error => intlErrors.push(error)}
      >
        <CommunityPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe.each(Object.keys(LOCALES) as Array<keyof typeof LOCALES>)(
  'the solidarity fund in %s',
  locale => {
    const copy = LOCALES[locale].dashboard.merchantCommunity;

    it('a running pool: its collection progress', async () => {
      mockGetDonationStats.mockResolvedValue({ data: { data: pool('active') } });
      renderPage(locale);

      expect(await screen.findByText(copy.collectionProgress)).toBeInTheDocument();
      expect(screen.queryByText(copy.goalReached)).toBeNull();
    });

    it('a completed round (legacy season_complete): goal reached, not a collection in progress', async () => {
      mockGetDonationStats.mockResolvedValue({ data: { data: pool('season_complete') } });
      renderPage(locale);

      expect(await screen.findByText(copy.goalReached)).toBeInTheDocument();
      expect(screen.queryByText(copy.collectionProgress)).toBeNull();
    });
  },
);
