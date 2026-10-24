/**
 * @jest-environment jsdom
 */

/**
 * The donation history and the progress cards on the merchant loyalty page,
 * rendered against what the backend actually returns.
 *
 * Both sections were written against shapes the API never sent. Donation rows
 * are raw `pointsHistory` entries (`{ amount: -50, reason, reasonCode?,
 * createdAt }`, no id, no meals, no anonymity flag), so every row read " pts"
 * (React renders the missing amount as nothing), shared the React key
 * `undefined` and never showed a
 * message. The progress cards read `loginStreak.current` and
 * `reviewTracking.count` from a response that has `currentStreak` and
 * `reviews`, so the section crashed the page as soon as it loaded.
 *
 * Only the service layer is mocked: the real hooks run under a real
 * QueryClient, and the real messages render in English and Arabic (RTL), with
 * any missing message failing the test instead of rendering its key.
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';

import type { GamificationStats, PointTransaction } from '@foodwaste/shared';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { loyaltyService } from '@/services/loyalty.service';

import { DonationSection, GamificationSection } from '../loyalty-page';

jest.mock('@/services/loyalty.service', () => ({
  loyaltyService: {
    getDonationHistory: jest.fn(),
    getStats: jest.fn(),
    getGamification: jest.fn(),
    donatePoints: jest.fn(),
  },
}));

const mockHistory = loyaltyService.getDonationHistory as jest.Mock;
const mockStats = loyaltyService.getStats as jest.Mock;
const mockGamification = loyaltyService.getGamification as jest.Mock;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const LOCALES: Locale[] = ['en', 'ar'];
/** The season-done line is new copy, so it is checked in every locale. */
const ALL_LOCALES: Locale[] = ['en', 'fr', 'ar'];

const envelope = <T,>(data: T) => Promise.resolve({ data: { data } });

/** The text a key renders to, from the same messages the provider gets. */
function tr(locale: Locale, namespace: string) {
  return createTranslator({
    locale,
    messages: MESSAGES[locale] as NonNullable<Parameters<typeof createTranslator>[0]['messages']>,
    namespace: namespace as never,
  }) as unknown as (key: string, values?: Record<string, unknown>) => string;
}

let intlErrors: IntlError[] = [];

function renderSection(ui: React.ReactElement, locale: Locale) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <div dir={locale === 'ar' ? 'rtl' : 'ltr'}>{ui}</div>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const DEFAULT_REASON = 'Donated to community food relief';

const row = (overrides: Partial<PointTransaction>): PointTransaction => ({
  amount: -50,
  type: 'donated',
  reason: DEFAULT_REASON,
  createdAt: '2026-10-01T10:00:00.000Z',
  ...overrides,
});

beforeEach(() => {
  jest.clearAllMocks();
  intlErrors = [];
  mockStats.mockReturnValue(
    envelope({ totalPoints: 900, availablePoints: 320, currentTier: 'Silver' }),
  );
});

/**
 * React's two list-key warnings: a missing key, and two rows sharing one.
 * React logs each once per component for the life of the module, so they are
 * captured in every test (restoreMocks removes the spy between tests): the
 * first test to render a bad list fails, whichever it is.
 */
const KEY_WARNING = /unique "key"|the same key/;
let keyWarnings: string[] = [];

beforeEach(() => {
  const original = console.error.bind(console);
  jest.spyOn(console, 'error').mockImplementation((...args: unknown[]) => {
    const text = args.map(String).join(' ');
    if (KEY_WARNING.test(text)) keyWarnings.push(text);
    else original(...args);
  });
});

afterEach(() => {
  const warnings = keyWarnings;
  keyWarnings = [];
  // A missing message renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
  expect(warnings).toEqual([]);
});

describe.each(LOCALES)('DonationSection (%s)', locale => {
  const t = tr(locale, 'dashboard.loyalty.donations');
  const tCommon = tr(locale, 'common');

  it('shows a coded message, the points as a positive translated amount, and no anonymity marker', async () => {
    mockHistory.mockReturnValue(
      envelope([row({ amount: -50, reason: 'For the kids', reasonCode: 'DONATION_MESSAGE' })]),
    );
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(within(item).getByText(t('points', { count: 50 }))).toBeInTheDocument();
    expect(within(item).getByText(t('quote', { message: 'For the kids' }))).toBeInTheDocument();
    expect(item.textContent).not.toMatch(/undefined|NaN|-50|pts|anonymous/);
  });

  it('never shows the default text of a DONATION row as a message', async () => {
    mockHistory.mockReturnValue(envelope([row({ reasonCode: 'DONATION' })]));
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(within(item).getByText(t('points', { count: 50 }))).toBeInTheDocument();
    expect(item.textContent).not.toContain(DEFAULT_REASON);
  });

  it('never shows the default text of a row stored before reason codes existed', async () => {
    mockHistory.mockReturnValue(envelope([row({ amount: -120 })]));
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(within(item).getByText(t('points', { count: 120 }))).toBeInTheDocument();
    expect(item.textContent).not.toContain(DEFAULT_REASON);
  });

  it("shows the donor's own words kept in a row stored before reason codes existed", async () => {
    // Before codes, a donation with a message stored the message as `reason`.
    mockHistory.mockReturnValue(envelope([row({ amount: -40, reason: ' Pour Sfax ' })]));
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(within(item).getByText(t('quote', { message: 'Pour Sfax' }))).toBeInTheDocument();
  });

  it('shows no message for a coded row of a kind that never carries one', async () => {
    mockHistory.mockReturnValue(
      envelope([row({ reason: 'Admin note', reasonCode: 'ADMIN_ADJUSTMENT' })]),
    );
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(item.textContent).not.toContain('Admin note');
  });

  it('lists the five most recent donations, newest first, each with its own key', async () => {
    // Oldest first, as the backend stores them; two share a timestamp.
    const history = [1, 2, 3, 4, 5, 6].map(day =>
      row({ amount: -day * 10, createdAt: `2026-10-0${day}T10:00:00.000Z` }),
    );
    history.push(row({ amount: -70, createdAt: '2026-10-06T10:00:00.000Z' }));
    mockHistory.mockReturnValue(envelope(history));
    renderSection(<DonationSection />, locale);

    const items = await screen.findAllByRole('listitem');
    expect(items).toHaveLength(5);
    expect(items[0]!.textContent).toContain(t('points', { count: 60 }));
    expect(items[4]!.textContent).toContain(t('points', { count: 30 }));
    expect(screen.queryByText(t('points', { count: 10 }))).not.toBeInTheDocument();
  });

  it('sorts a row with an unparseable date as the oldest, without scrambling the rest', async () => {
    const history = [1, 2, 3, 4, 5, 6].map(day =>
      row({ amount: -day * 10, createdAt: `2026-10-0${day}T10:00:00.000Z` }),
    );
    // Second oldest: a NaN comparison here lifted the oldest row to the top.
    history.splice(1, 0, row({ amount: -999, createdAt: 'not a date' }));
    mockHistory.mockReturnValue(envelope(history));
    renderSection(<DonationSection />, locale);

    const items = await screen.findAllByRole('listitem');
    expect(items.map(item => item.querySelector('p')?.textContent)).toEqual(
      [60, 50, 40, 30, 20].map(count => t('points', { count })),
    );
  });

  it('shows a dash rather than NaN for a row with no usable amount', async () => {
    mockHistory.mockReturnValue(envelope([row({ amount: Number.NaN })]));
    renderSection(<DonationSection />, locale);

    const item = await screen.findByRole('listitem');
    expect(item.textContent).not.toContain('NaN');
  });

  it('shows the empty state when nothing has been donated yet', async () => {
    mockHistory.mockReturnValue(envelope([]));
    renderSection(<DonationSection />, locale);

    expect(await screen.findByText(t('noDonations'))).toBeInTheDocument();
    expect(screen.getByText(t('emptyDescription'))).toBeInTheDocument();
    expect(screen.queryByRole('listitem')).not.toBeInTheDocument();
  });

  it('shows a skeleton while the history loads', () => {
    mockHistory.mockReturnValue(new Promise(() => {}));
    renderSection(<DonationSection />, locale);

    expect(screen.getByTestId('donations-skeleton')).toBeInTheDocument();
    expect(screen.queryByText(t('noDonations'))).not.toBeInTheDocument();
  });

  it('shows a translated error with a retry that loads the history again', async () => {
    mockHistory.mockRejectedValueOnce(new Error('Request failed with status code 500'));
    renderSection(<DonationSection />, locale);

    expect(await screen.findByText(t('loadError'))).toBeInTheDocument();
    expect(screen.queryByText(/500|Request failed/)).not.toBeInTheDocument();

    mockHistory.mockReturnValueOnce(envelope([row({ reasonCode: 'DONATION' })]));
    fireEvent.click(screen.getByRole('button', { name: tCommon('retry') }));

    await waitFor(() => expect(screen.getByRole('listitem')).toBeInTheDocument());
    expect(mockHistory).toHaveBeenCalledTimes(2);
  });
});

const GAMIFICATION: GamificationStats = {
  referralCode: 'ABC123',
  friendReferrals: { pending: 1, completed: 2, pointsReward: 50, pendingDetails: [] },
  businessReferrals: { pending: 2, completed: 4, pointsReward: 100, pendingDetails: [] },
  loginStreak: {
    currentStreak: 4,
    pointsEarnedThisSeason: 10,
    maxPointsPerSeason: 120,
    pointsEarnedThisMonth: 10,
    maxPointsPerMonth: 120,
    daysRequired: 7,
    longestStreak: 9,
  },
  purchaseStreak: {
    bagsThisPeriod: 6,
    bagsRequired: 15,
    daysRemaining: 12,
    completionsThisSeason: 0,
    maxCompletionsPerSeason: 6,
    completedThisMonth: false,
    totalStreaksCompleted: 0,
  },
  reviews: {
    totalReviews: 5,
    totalPointsFromReviews: 50,
    pointsPerReview: 10,
    minWordsRequired: 10,
  },
};

/** A progress card, from its label: the label sits in the card's header row. */
const cardOf = (label: HTMLElement): HTMLElement => label.parentElement!.parentElement!;

/** A count as the page formats it (`useFormat().count`). */
const count = (locale: Locale, value: number): string =>
  new Intl.NumberFormat(locale).format(value);

describe.each(LOCALES)('GamificationSection (%s)', locale => {
  const t = tr(locale, 'dashboard.loyalty');
  const tCommon = tr(locale, 'common');

  it('renders the streaks, referrals and reviews from the real response', async () => {
    mockGamification.mockReturnValue(envelope(GAMIFICATION));
    renderSection(<GamificationSection />, locale);

    expect(await screen.findByText(t('gamification.streakDays', { count: 4 }))).toBeInTheDocument();
    expect(screen.getByText(t('gamification.best', { count: 9 }))).toBeInTheDocument();
    expect(
      screen.getByText(t('gamification.bagsProgress', { current: 6, target: 15 })),
    ).toBeInTheDocument();
    expect(screen.getByText(t('gamification.daysLeft', { count: 12 }))).toBeInTheDocument();
    // Friend and business referrals add up: 2 + 4 completed, 1 + 2 pending.
    const referrals = cardOf(screen.getByText(t('stats.referrals')));
    expect(within(referrals).getByText(count(locale, 6))).toBeInTheDocument();
    expect(
      within(referrals).getByText(t('gamification.pending', { count: 3 })),
    ).toBeInTheDocument();
    const reviews = cardOf(screen.getByText(t('gamification.reviewsWritten')));
    expect(within(reviews).getByText(count(locale, 5))).toBeInTheDocument();
    expect(
      within(reviews).getByText(t('gamification.pointsEarned', { count: 50 })),
    ).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/undefined|NaN|\bpts\b/);
  });

  it('shows a translated error with a retry instead of crashing or vanishing', async () => {
    mockGamification.mockRejectedValueOnce(new Error('Network Error'));
    renderSection(<GamificationSection />, locale);

    expect(await screen.findByText(t('gamification.loadError'))).toBeInTheDocument();
    mockGamification.mockReturnValueOnce(envelope(GAMIFICATION));
    fireEvent.click(screen.getByRole('button', { name: tCommon('retry') }));

    expect(await screen.findByText(t('gamification.streakDays', { count: 4 }))).toBeInTheDocument();
  });
});

/*
 * The purchase-streak bonus is capped at 6 a season (2026-10-24). Once the
 * sixth is paid no window can pay another, so the card says the season is
 * done instead of counting down to a bonus, as the mobile app does.
 */
describe.each(ALL_LOCALES)('GamificationSection purchase streak (%s)', locale => {
  const t = tr(locale, 'dashboard.loyalty');

  const withPurchase = (
    purchase: Partial<GamificationStats['purchaseStreak']>,
  ): GamificationStats => ({
    ...GAMIFICATION,
    purchaseStreak: { ...GAMIFICATION.purchaseStreak, daysRemaining: 5, ...purchase },
  });

  it('says the season is done once all six bonuses are paid', async () => {
    mockGamification.mockReturnValue(
      envelope(withPurchase({ completionsThisSeason: 6, completedThisMonth: true })),
    );
    renderSection(<GamificationSection />, locale);

    const card = cardOf(await screen.findByText(t('gamification.purchaseStreak')));
    expect(within(card).getByText(t('gamification.seasonDone'))).toBeInTheDocument();
    expect(within(card).queryByText(t('gamification.daysLeft', { count: 5 }))).toBeNull();
  });

  it('still counts down to the bonus at five of six', async () => {
    mockGamification.mockReturnValue(envelope(withPurchase({ completionsThisSeason: 5 })));
    renderSection(<GamificationSection />, locale);

    const card = cardOf(await screen.findByText(t('gamification.purchaseStreak')));
    expect(within(card).getByText(t('gamification.daysLeft', { count: 5 }))).toBeInTheDocument();
    expect(within(card).queryByText(t('gamification.seasonDone'))).toBeNull();
  });

  // A backend from before the per-season caps sends no season fields: the
  // state is unknown, so the usual line shows, never a false done.
  it('keeps the usual line when the backend sends no season fields', async () => {
    const {
      completionsThisSeason: _c,
      maxCompletionsPerSeason: _m,
      ...oldBackend
    } = {
      ...GAMIFICATION.purchaseStreak,
      daysRemaining: 5,
      completedThisMonth: true,
    };
    mockGamification.mockReturnValue(envelope({ ...GAMIFICATION, purchaseStreak: oldBackend }));
    renderSection(<GamificationSection />, locale);

    const card = cardOf(await screen.findByText(t('gamification.purchaseStreak')));
    expect(within(card).getByText(t('gamification.daysLeft', { count: 5 }))).toBeInTheDocument();
    expect(within(card).queryByText(t('gamification.seasonDone'))).toBeNull();
  });
});
