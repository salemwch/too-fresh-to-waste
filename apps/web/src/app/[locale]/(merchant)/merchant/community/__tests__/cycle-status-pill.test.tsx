import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import type { MonthlyGoalStatus } from '@/types/dashboard';

import CommunityPage from '../page';

/**
 * The community cycle's status pill is painted with the primary token and an
 * opacity step (DESIGN.md hard rule 4), not with a hex copy of the brand teal
 * in an inline style: solid for a completed cycle, a 10% tint otherwise.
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

function goal(status: MonthlyGoalStatus) {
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

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale='en' messages={en} onError={() => undefined}>
        <CommunityPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe('the community cycle status pill', () => {
  it.each([
    ['completed', ['bg-primary-500', 'text-white']],
    ['active', ['bg-primary-500/10', 'text-primary-500']],
    ['archived', ['bg-primary-500/10', 'text-primary-500']],
  ] as const)('a %s cycle is drawn with the primary token', async (status, classes) => {
    mockGoal.mockResolvedValue(goal(status));
    renderPage();

    const pill = await screen.findByText(status);
    expect(pill).toHaveClass(...classes);
    expect(pill).not.toHaveAttribute('style');
  });
});
