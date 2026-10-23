/**
 * @jest-environment jsdom
 */

/**
 * The merchant loyalty page's tier card, rendered through `LoyaltyPage` with
 * the stats the API returns.
 *
 * The page indexed `TIER_CONFIG` with the tier exactly as sent, so a tier this
 * build does not know crashed the whole page; it now goes through
 * `toLoyaltyTier` and the card is left out instead. The bar's share is clamped
 * both ways: a tier kept after points were spent sits below its threshold, and
 * must read 0, not a negative width.
 *
 * Only the service layer is mocked. The other sections are left loading (their
 * requests never settle), so this file is about the tier card alone.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import { loyaltyService } from '@/services/loyalty.service';

import { LoyaltyPage } from '../loyalty-page';

jest.mock('@/services/loyalty.service', () => ({
  loyaltyService: {
    getAccount: jest.fn(),
    getStats: jest.fn(),
    getGamification: jest.fn(),
    getReferralCode: jest.fn(),
    getDonationHistory: jest.fn(),
    donatePoints: jest.fn(),
  },
}));

const mockStats = loyaltyService.getStats as jest.Mock;

const MESSAGES = { en, ar } as const;
type Locale = keyof typeof MESSAGES;
const LOCALES: Locale[] = ['en', 'ar'];

const envelope = <T,>(data: T) => Promise.resolve({ data: { data } });
const never = () => new Promise<never>(() => {});

function tr(locale: Locale) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
    namespace: 'dashboard.loyalty' as never,
  }) as unknown as (key: string, values?: Record<string, unknown>) => string;
}

let intlErrors: IntlError[] = [];

function renderPage(locale: Locale) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <div dir={locale === 'ar' ? 'rtl' : 'ltr'}>
          <LoyaltyPage />
        </div>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const stats = (currentTier: unknown, totalPoints: number) => ({
  totalPoints,
  availablePoints: 120,
  lifetimePointsEarned: totalPoints,
  totalOrdersCount: 4,
  totalBagsSaved: 5,
  totalAmountSpent: 40,
  currentTier,
  badgeCount: 0,
  referralCount: 0,
  joinedAt: '2026-01-10T10:00:00.000Z',
});

beforeEach(() => {
  jest.clearAllMocks();
  intlErrors = [];
  for (const method of [
    'getAccount',
    'getGamification',
    'getReferralCode',
    'getDonationHistory',
  ] as const) {
    (loyaltyService[method] as jest.Mock).mockImplementation(never);
  }
});

afterEach(() => {
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

describe.each(LOCALES)('LoyaltyPage tier card (%s)', locale => {
  const t = tr(locale);

  it.each([
    ['halfway from Silver to Gold', 'Silver', 800, 'silver', 50],
    ['a lower-case tier', 'silver', 800, 'silver', 50],
    ['points below the tier it kept', 'Silver', 300, 'silver', 0],
    ['points past the next tier', 'Gold', 5000, 'gold', 100],
    ['the top tier', 'Platinum', 3000, 'platinum', 100],
  ])('reads %s', async (_label, tier, points, name, value) => {
    mockStats.mockReturnValue(envelope(stats(tier, points)));
    renderPage(locale);

    const bar = await screen.findByRole('progressbar', { name: t('stats.currentTier') });
    expect(bar).toHaveAttribute('aria-valuenow', String(value));
    // The card also lists every tier on a scale; the current one sits by its heading.
    const heading = screen.getByRole('heading', { name: t('stats.currentTier') });
    expect(within(heading.parentElement!).getByText(t(`tier.names.${name}`))).toBeInTheDocument();
  });

  it('names the next tier, and none after the top one', async () => {
    mockStats.mockReturnValue(envelope(stats('Gold', 1500)));
    const { unmount } = renderPage(locale);

    const next = await screen.findByText(t('stats.nextTier'));
    expect(within(next.parentElement!).getByText(t('tier.names.platinum'))).toBeInTheDocument();
    unmount();

    mockStats.mockReturnValue(envelope(stats('Platinum', 3000)));
    renderPage(locale);

    await screen.findByRole('progressbar');
    expect(screen.queryByText(t('stats.nextTier'))).not.toBeInTheDocument();
  });

  it.each([['Diamond'], [''], [null], [7]])(
    'leaves the card out for a tier this build does not know (%j), and still shows the page',
    async tier => {
      mockStats.mockReturnValue(envelope(stats(tier, 800)));
      renderPage(locale);

      expect(await screen.findByText(t('stats.totalPoints'))).toBeInTheDocument();
      expect(screen.queryByRole('progressbar')).not.toBeInTheDocument();
    },
  );
});
