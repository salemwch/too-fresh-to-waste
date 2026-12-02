import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminAnalyticsPage from '../page';

/**
 * The Reports tab listed its four reports by English names and descriptions
 * in every language. Each now comes from `adminAnalytics.reports.<id>`.
 */

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('tab=reports'),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/analytics',
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/services/admin.service', () => ({ adminService: { exportAuditLogs: jest.fn() } }));
jest.mock('@/hooks/use-admin', () => ({
  usePlatformAnalytics: () => ({ data: undefined, isLoading: false, isRefetchError: false }),
}));

const MESSAGES = { en, fr, ar } as const;
const IDS = ['daily', 'weekly', 'monthly', 'quarterly'] as const;
const OLD_ENGLISH = [
  'Daily Summary',
  'Weekly Impact Report',
  'Monthly Revenue Report',
  'Quarterly ESG Report',
  'Orders, revenue, and waste saved for the day',
  'Environmental impact metrics for stakeholder reporting',
];

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

describe.each(['en', 'fr', 'ar'] as const)('the reports tab in %s', locale => {
  it('names and describes every report in the page language', () => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider
          locale={locale}
          messages={MESSAGES[locale]}
          timeZone='Africa/Tunis'
          onError={error => intlErrors.push(error)}
        >
          <AdminAnalyticsPage />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    const reports = MESSAGES[locale].adminAnalytics.reports;

    for (const id of IDS) {
      expect(screen.getByText(reports[id].name)).toBeInTheDocument();
      expect(screen.getByText(reports[id].description)).toBeInTheDocument();
    }
    // No route produces these reports, so no card offers a download that does nothing.
    expect(screen.queryByRole('button', { name: /CSV/u })).toBeNull();
    expect(screen.queryByRole('button', { name: /PDF/u })).toBeNull();
    if (locale !== 'en') {
      const text = document.body.textContent ?? '';
      for (const line of OLD_ENGLISH) expect(text).not.toContain(line);
    }
  });
});
