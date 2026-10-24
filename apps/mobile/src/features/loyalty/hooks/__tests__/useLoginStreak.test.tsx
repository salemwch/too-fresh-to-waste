/**
 * useLoginStreak - the optimistic update after a paid login.
 *
 * The login cap became per season on 2026-10-24. A new app can still meet a
 * backend from before that change (a failed release step, a rollback), whose
 * stats carry only the month names. The optimistic update must then build on
 * the month count, never add to an absent season count (NaN on the card).
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react-native';
import React from 'react';

import type { GamificationStats, LoyaltyAccount } from '../../types/loyalty.types';

const mockRecordLoginStreak = jest.fn();
jest.mock('../../services/loyaltyService', () => ({
  loyaltyService: { recordLoginStreak: () => mockRecordLoginStreak() },
}));

jest.mock('@/utils/logger', () => ({
  Logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { useLoginStreak } from '../useLoginStreak';

const ACCOUNT_KEY = ['loyalty', 'account'] as const;
const GAMIFICATION_KEY = ['loyalty', 'gamification'] as const;

type LoginStats = GamificationStats['loginStreak'];

const newBackendLogin: LoginStats = {
  currentStreak: 3,
  pointsEarnedThisSeason: 46,
  maxPointsPerSeason: 120,
  pointsEarnedThisMonth: 46,
  maxPointsPerMonth: 120,
  daysRequired: 10,
  longestStreak: 3,
};

// What a backend from before the per-season caps sends: no season names.
const oldBackendLogin: LoginStats = {
  currentStreak: 3,
  pointsEarnedThisMonth: 6,
  maxPointsPerMonth: 20,
  daysRequired: 10,
  longestStreak: 3,
};

const gamificationWith = (loginStreak: LoginStats): GamificationStats => ({
  friendReferrals: { pending: 0, completed: 0, pointsReward: 0, pendingDetails: [] },
  businessReferrals: { pending: 0, completed: 0, pointsReward: 0, pendingDetails: [] },
  loginStreak,
  purchaseStreak: {
    bagsThisPeriod: 0,
    bagsRequired: 15,
    daysRemaining: 15,
    completedThisMonth: false,
    totalStreaksCompleted: 0,
  },
  reviews: { totalReviews: 0, totalPointsFromReviews: 0, pointsPerReview: 0, minWordsRequired: 0 },
});

// Only the fields the hook reads or writes; the cast stands in for the rest.
const accountWith = (loginStreak: Partial<LoyaltyAccount['loginStreak']>): LoyaltyAccount =>
  ({
    availablePoints: 100,
    totalPoints: 100,
    lifetimePointsEarned: 100,
    loginStreak: {
      currentStreak: 3,
      longestStreak: 3,
      lastLoginDate: null,
      pointsEarnedThisMonth: 6,
      ...loginStreak,
    },
  }) as unknown as LoyaltyAccount;

const clients: QueryClient[] = [];

function setup(gamification: GamificationStats, account: LoyaltyAccount) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  queryClient.setQueryData(GAMIFICATION_KEY, gamification);
  queryClient.setQueryData(ACCOUNT_KEY, account);
  // The hook refetches both after the optimistic write; keep what it wrote.
  jest.spyOn(queryClient, 'invalidateQueries').mockResolvedValue(undefined);
  clients.push(queryClient);
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  renderHook(() => useLoginStreak(), { wrapper });
  return queryClient;
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRecordLoginStreak.mockResolvedValue({ streakDays: 4, pointsAwarded: 2 });
});

afterEach(() => {
  clients.forEach(c => c.clear());
  clients.length = 0;
  jest.restoreAllMocks();
});

describe('after a paid login, the cached season count', () => {
  it('grows from the season count a current backend sent', async () => {
    const client = setup(
      gamificationWith(newBackendLogin),
      accountWith({ pointsEarnedThisSeason: 46 }),
    );

    await waitFor(() => {
      expect(
        client.getQueryData<GamificationStats>(GAMIFICATION_KEY)?.loginStreak.currentStreak,
      ).toBe(4);
    });
    expect(
      client.getQueryData<GamificationStats>(GAMIFICATION_KEY)?.loginStreak.pointsEarnedThisSeason,
    ).toBe(48);
    expect(
      client.getQueryData<LoyaltyAccount>(ACCOUNT_KEY)?.loginStreak.pointsEarnedThisSeason,
    ).toBe(48);
  });

  it('grows from the month count when an older backend sent no season count', async () => {
    const client = setup(gamificationWith(oldBackendLogin), accountWith({}));

    await waitFor(() => {
      expect(
        client.getQueryData<GamificationStats>(GAMIFICATION_KEY)?.loginStreak.currentStreak,
      ).toBe(4);
    });
    const login = client.getQueryData<GamificationStats>(GAMIFICATION_KEY)?.loginStreak;
    expect(login?.pointsEarnedThisSeason).toBe(8);
    expect(Number.isNaN(login?.pointsEarnedThisSeason)).toBe(false);
    expect(
      client.getQueryData<LoyaltyAccount>(ACCOUNT_KEY)?.loginStreak.pointsEarnedThisSeason,
    ).toBe(8);
  });

  it('is left alone when the login paid nothing', async () => {
    mockRecordLoginStreak.mockResolvedValue({ streakDays: 3, pointsAwarded: 0 });
    const client = setup(gamificationWith(oldBackendLogin), accountWith({}));

    await waitFor(() => {
      expect(mockRecordLoginStreak).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(client.getQueryData<GamificationStats>(GAMIFICATION_KEY)?.loginStreak).toEqual(
      oldBackendLogin,
    );
  });
});
