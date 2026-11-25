/**
 * LoyaltyScreen - the account's `impact` (`GET /loyalty/account`) reaches the
 * real ImpactStatsRow: the CO2 and water cards show the account's own figures,
 * not bags x the per-bag estimate. Everything else on the screen is stubbed.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import { LoyaltyScreen } from '../LoyaltyScreen';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));
jest.mock('@/services/apiClient', () => ({
  apiClient: { get: () => new Promise(() => undefined), post: jest.fn() },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

// 4 bags would be estimated at 10 kg CO2 and 760 L: the account says otherwise.
jest.mock('../../hooks/useLoyalty', () => ({
  useLoyalty: () => ({
    account: {
      availablePoints: 120,
      lifetimePointsEarned: 300,
      currentTier: 'bronze',
      totalBagsSaved: 4,
      totalOrdersCount: 4,
      badges: [],
      pointsHistory: [],
      impact: { foodKg: 14.8, co2Kg: 37, waterLitres: 312 },
    },
    gamification: null,
    isLoading: false,
    isRefetching: false,
    error: null,
    refetch: jest.fn(),
  }),
}));
jest.mock('../../hooks/useLoginStreak', () => ({ useLoginStreak: () => undefined }));
jest.mock('../../../voting/hooks/useVoting', () => ({
  useActiveVotingCycle: () => ({ cycle: null }),
}));
jest.mock('../../../voting/components/VotingCard', () => ({ VotingCard: () => null }));
jest.mock('../../components/PremiumPointsCard', () => ({ PremiumPointsCard: () => null }));
jest.mock('../../components/StreakCard', () => ({ StreakCard: () => null }));
jest.mock('../../components/BadgeScroll', () => ({ BadgeScroll: () => null }));
jest.mock('../../components/RecentActivityList', () => ({ RecentActivityList: () => null }));
jest.mock('../../components/ReferralBottomSheet', () => ({ ReferralBottomSheet: () => null }));
jest.mock('../../components/WriteReviewSheet', () => ({ WriteReviewSheet: () => null }));

it("shows the account's own CO2 and water figures, not the per-bag estimate", () => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <LoyaltyScreen
          navigation={{ setParams: jest.fn() } as never}
          route={{ key: 'Loyalty-1', name: 'Loyalty', params: undefined } as never}
        />
      </ThemeProvider>
    </QueryClientProvider>,
  );

  expect(screen.getByText('37')).toBeTruthy();
  expect(screen.getByText('312')).toBeTruthy();
  expect(screen.queryByText('10')).toBeNull();
  queryClient.clear();
});
