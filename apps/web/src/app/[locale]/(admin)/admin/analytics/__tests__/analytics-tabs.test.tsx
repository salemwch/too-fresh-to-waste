import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { PlatformAnalytics } from '@/types/admin';

import AdminAnalyticsPage from '../page';

/**
 * The analytics page has two tabs, Impact and Growth. It had a Reports tab
 * listing four reports no API produces, and an Export that saved the audit
 * log under an "analytics" file name. Both are gone; an old `?tab=reports`
 * link shows the Impact tab instead of a blank card.
 */

let mockQuery = '';
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockQuery),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href, ...rest }: { children: React.ReactNode; href: string }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
  usePathname: () => '/admin/analytics',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));

const ANALYTICS = {
  users: {
    totalUsers: 120,
    activeUsers: 80,
    newUsersThisWeek: 7,
    newUsersThisMonth: 30,
    retentionRate: 41,
  },
  establishments: {
    totalEstablishments: 12,
    activeEstablishments: 9,
    pendingApproval: 2,
    averageRating: 4.4,
  },
  orders: {
    totalOrders: 300,
    orderCompletionRate: 88,
    averageOrderValue: 12.5,
    orderTrends: [],
    ordersByStatus: {},
  },
  offers: {},
} as unknown as PlatformAnalytics;

jest.mock('@/hooks/use-admin', () => ({
  usePlatformAnalytics: () => ({ data: ANALYTICS, isLoading: false, isRefetchError: false }),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  mockQuery = '';
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderIn(locale: Locale) {
  render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <AdminAnalyticsPage />
    </NextIntlClientProvider>,
  );
  return MESSAGES[locale].adminAnalytics;
}

function tabLinks() {
  return within(screen.getByRole('navigation')).getAllByRole('link');
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  it('offers the impact and growth tabs only, and no export', () => {
    const t = renderIn(locale);

    expect(tabLinks().map(link => link.textContent)).toEqual([t.tabs.impact, t.tabs.growth]);
    expect(
      screen.queryByRole('button', { name: MESSAGES[locale].dashboard.adminShared.export }),
    ).toBeNull();
    expect(screen.getByText(t.impact.summary)).toBeInTheDocument();
  });

  it('shows the growth tab when asked for it', () => {
    mockQuery = 'tab=growth';
    const t = renderIn(locale);

    expect(screen.getByText(t.growth.userGrowth)).toBeInTheDocument();
    expect(screen.queryByText(t.impact.summary)).toBeNull();
    expect(screen.getByRole('link', { name: t.tabs.growth })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });

  it('an old ?tab=reports link shows the impact tab, not a blank page', () => {
    mockQuery = 'tab=reports';
    const t = renderIn(locale);

    expect(screen.getByText(t.impact.summary)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: t.tabs.impact })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});
