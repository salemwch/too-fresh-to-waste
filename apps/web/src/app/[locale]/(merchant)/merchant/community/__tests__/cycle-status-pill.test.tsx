import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MonthlyGoalStatus } from '@/types/dashboard';

import CommunityPage from '../page';

/**
 * The community cycle's status pill says the status in the reader's language
 * (it showed the server's raw word, "completed"), and is painted with the
 * primary token and an opacity step (DESIGN.md hard rule 4), not with a hex
 * copy of the brand teal: solid for a completed cycle, a 10% tint otherwise.
 */

const mockGoal = jest.fn();
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMonthlyBagGoalStats: () => mockGoal(),
    getDonationStats: () => Promise.resolve({ data: { data: null } }),
  },
}));
jest.mock('@/hooks/use-merchant-dashboard', () => ({
  ...jest.requireActual('@/hooks/use-merchant-dashboard'),
  useSocialImpact: () => ({ data: undefined }),
}));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

function goal(status: string) {
  return {
    data: {
      data: {
        currentCount: 40,
        targetCount: 100,
        progressPercentage: 40,
        remaining: 60,
        cycleNumber: 3,
        status,
        lastUpdatedAt: '2026-12-01T10:00:00.000Z',
      },
    },
  };
}

let intlErrors: IntlError[] = [];
afterEach(() => {
  expect(intlErrors.map(error => error.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  intlErrors = [];
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        onError={error => intlErrors.push(error)}
      >
        <CommunityPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** Every status the enum has, with the classes it is drawn in. */
const STATUSES: ReadonlyArray<readonly [MonthlyGoalStatus, readonly string[]]> = [
  ['completed', ['bg-primary-500', 'text-white']],
  ['active', ['bg-primary-500/10', 'text-primary-500']],
  ['archived', ['bg-primary-500/10', 'text-primary-500']],
];

describe.each(Object.keys(MESSAGES) as Locale[])(
  'the community cycle status pill in %s',
  locale => {
    const words = MESSAGES[locale].dashboard.merchantCommunity.cycleStatus;

    it.each(STATUSES)(
      'a %s cycle says so in the language, in the primary token',
      async (status, classes) => {
        mockGoal.mockResolvedValue(goal(status));
        renderPage(locale);

        const pill = await screen.findByText(words[status]);
        expect(pill).toHaveClass(...classes);
        expect(pill).not.toHaveAttribute('style');
        if (locale !== 'en') expect(screen.queryByText(status)).toBeNull();
      },
    );

    it('a status the enum does not know shows no pill, not a raw word', async () => {
      mockGoal.mockResolvedValue(goal('paused_by_admin'));
      renderPage(locale);

      expect(await screen.findByText(/#3/u)).toBeInTheDocument();
      expect(screen.queryByText('paused_by_admin')).toBeNull();
      for (const word of Object.values(words)) expect(screen.queryByText(word)).toBeNull();
    });
  },
);

it('the three locales word every status of the enum', () => {
  for (const messages of Object.values(MESSAGES)) {
    expect(Object.keys(messages.dashboard.merchantCommunity.cycleStatus).sort()).toEqual(
      STATUSES.map(([status]) => status).sort(),
    );
  }
});
