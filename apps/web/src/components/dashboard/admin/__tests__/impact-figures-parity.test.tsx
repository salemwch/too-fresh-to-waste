import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';

import AdminAnalyticsPage from '@/app/[locale]/(admin)/admin/analytics/page';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { adminService } from '@/services/admin.service';
import type { WasteReductionMetrics } from '@/types/admin';

import { WasteImpactBanner } from '../waste-impact-banner';

/**
 * The dashboard's impact card and Analytics show one figure the same way.
 *
 * Production, 2026-11-07: three bags read "15.8" kg of CO₂ on the dashboard
 * (`fmt.compact`) and "16" on Analytics (`fmt.count`), and Analytics had no
 * water at all. Both now read the same API object through `fmt.impact`. This
 * renders the card and the real Analytics page from one body, in every locale,
 * and holds every figure Analytics shows to the card's.
 */

jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams('tab=impact'),
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children, href }: { children: ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
  usePathname: () => '/admin/analytics',
}));
jest.mock('@/services/admin.service', () => ({
  adminService: { getPlatformAnalytics: jest.fn(), exportAuditLogs: jest.fn() },
}));

const mockAnalytics = adminService.getPlatformAnalytics as jest.MockedFunction<
  typeof adminService.getPlatformAnalytics
>;

/** `bagImpact(n)` from the backend, as the API sends it: the parity spec there pins these. */
const THREE_BAGS: WasteReductionMetrics = {
  totalBagsSaved: 3,
  totalKgSaved: 4.5,
  totalMealsSaved: 8,
  co2ReductionKg: 15.8,
  waterLitersSaved: 6750,
  carKmEquivalent: 131,
  treeYearsEquivalent: 0.75,
  personDaysOfMeals: 2.7,
  estimatedValue: 22.5,
  actualRevenue: 12.5,
};
const THOUSAND_BAGS: WasteReductionMetrics = {
  totalBagsSaved: 1000,
  totalKgSaved: 1500,
  totalMealsSaved: 2505,
  co2ReductionKg: 5250,
  waterLitersSaved: 2_250_000,
  carKmEquivalent: 43_750,
  treeYearsEquivalent: 250,
  personDaysOfMeals: 835,
  estimatedValue: 7500,
  actualRevenue: 4200,
};

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

function wrap(locale: Locale, ui: ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        {ui}
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

/** The text of the Analytics KPI tile labelled `label`. */
async function kpiValue(label: string): Promise<string> {
  const tile = (await screen.findByText(label)).parentElement?.parentElement as HTMLElement;
  return (tile.textContent ?? '').replace(label, '').trim();
}

/** The text of the card's figure for `label`: value and unit, as one string. */
function cardTile(card: HTMLElement, label: string): string {
  const row = within(card).getByText(label);
  return row.nextElementSibling?.textContent ?? '';
}

describe.each(['en', 'fr', 'ar'] as const)('impact figures in %s', locale => {
  const impactCopy = MESSAGES[locale].adminDashboard.impact;
  const kpiCopy = MESSAGES[locale].adminAnalytics.kpi;

  afterEach(cleanup);

  it.each([
    ['3 bags', THREE_BAGS],
    ['1,000 bags', THOUSAND_BAGS],
  ])('%s: every figure Analytics shows reads the same on the dashboard card', async (_, impact) => {
    mockAnalytics.mockResolvedValue({
      data: { data: { offers: { wasteReductionImpact: impact } } },
    } as never);

    render(wrap(locale, <WasteImpactBanner impact={impact} periodLabel='-' />));
    const card = screen.getByRole('region', { name: impactCopy.title });
    const cardFigures = {
      meals: cardTile(card, impactCopy.meals),
      co2: cardTile(card, impactCopy.co2),
      water: cardTile(card, impactCopy.water),
    };
    // The hero: food in kg, value and unit in one line.
    const heroKg = within(card).getByText(impactCopy.foodRescued).previousElementSibling
      ?.textContent;
    cleanup();

    render(wrap(locale, <AdminAnalyticsPage />));
    const analytics = {
      kg: await kpiValue(kpiCopy.wasteSaved),
      co2: await kpiValue(kpiCopy.co2Reduced),
      meals: await kpiValue(kpiCopy.mealsSaved),
      water: await kpiValue(kpiCopy.waterSaved),
    };

    // Whitespace aside (the card sets its unit apart), the strings are equal.
    const squash = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, '');
    expect(squash(analytics.kg)).toBe(squash(heroKg));
    expect(squash(analytics.co2)).toBe(squash(cardFigures.co2));
    expect(squash(analytics.meals)).toBe(squash(cardFigures.meals));
    expect(squash(analytics.water)).toBe(squash(cardFigures.water));
  });
});

describe('the card states', () => {
  const copy = en.adminDashboard.impact;

  it('shows the production week: 15.8 kg of CO₂, never rounded to 16', () => {
    render(wrap('en', <WasteImpactBanner impact={THREE_BAGS} periodLabel='This week' />));
    const card = screen.getByRole('region', { name: copy.title });

    expect(cardTile(card, copy.co2)).toBe('15.8kg');
    expect(cardTile(card, copy.water)).toBe('6,750L');
    expect(cardTile(card, copy.trees)).toBe('0.75');
    expect(within(card).getByText('≈ 131 km not driven')).toBeInTheDocument();
    expect(within(card).getByText('≈ 2.7 days of meals for one person')).toBeInTheDocument();
    expect(card).toHaveTextContent('From 3 bags picked up or delivered.');
    // The bag count is the emphasised part, in the light-ground green.
    expect(within(card).getByText('3 bags')).toHaveClass('text-brand-green', 'dark:text-primary');
    expect(within(card).getByText('This week')).toBeInTheDocument();
    expect(card).toHaveTextContent('Customers paid TND 12.500 for food');
  });

  it('a period with nothing rescued shows the empty state, not a row of zeros', () => {
    const none = { ...THREE_BAGS, totalBagsSaved: 0, totalKgSaved: 0, co2ReductionKg: 0 };
    render(wrap('en', <WasteImpactBanner impact={none} periodLabel='Today' />));

    expect(screen.getByText(copy.emptyTitle)).toBeInTheDocument();
    expect(screen.queryByText(copy.co2)).not.toBeInTheDocument();
    // The period stays visible, so the admin can tell which one is empty.
    expect(screen.getByText('Today')).toBeInTheDocument();
  });

  it('while loading shows no figure at all', () => {
    render(wrap('en', <WasteImpactBanner impact={undefined} periodLabel='This week' loading />));

    expect(screen.queryByText(copy.co2)).not.toBeInTheDocument();
    expect(screen.queryByText(copy.emptyTitle)).not.toBeInTheDocument();
  });

  it('links to Analytics only when given the link', () => {
    const { rerender } = render(
      wrap('en', <WasteImpactBanner impact={THREE_BAGS} periodLabel='-' />),
    );
    expect(screen.queryByRole('link', { name: copy.seeAnalytics })).not.toBeInTheDocument();

    rerender(
      wrap(
        'en',
        <WasteImpactBanner impact={THREE_BAGS} periodLabel='-' analyticsHref='/admin/analytics' />,
      ),
    );
    expect(screen.getByRole('link', { name: copy.seeAnalytics })).toHaveAttribute(
      'href',
      '/admin/analytics',
    );
  });
});
