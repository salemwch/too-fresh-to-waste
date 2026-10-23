/**
 * StreakCard - the login and purchase streaks on the loyalty screen.
 *
 * Three of its labels are counts: days in the login streak, bags in the
 * purchase streak, and days left in the purchase period. Arabic has a separate
 * form for one, two, 3-10 and 11-99, and the one and two forms carry no number
 * at all, so a count that never reaches `t()` cannot produce them. Each case
 * picks a count whose Arabic form differs from its neighbours.
 */
import { cleanup, render } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { StreakCard } from '../StreakCard';

import type { GamificationStats } from '../../types/loyalty.types';

jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    Text: ({ children }: { children?: unknown }) =>
      mockReact.createElement(mockRN.Text, null, children as React.ReactNode),
  };
});

interface Counts {
  loginDays: number;
  bags: number;
  daysLeft: number;
}

const stats = ({ loginDays, bags, daysLeft }: Counts): GamificationStats => ({
  friendReferrals: { pending: 0, completed: 0, pointsReward: 0, pendingDetails: [] },
  businessReferrals: { pending: 0, completed: 0, pointsReward: 0, pendingDetails: [] },
  loginStreak: {
    currentStreak: loginDays,
    pointsEarnedThisMonth: 4,
    maxPointsPerMonth: 20,
    daysRequired: 10,
    longestStreak: loginDays,
  },
  purchaseStreak: {
    bagsThisPeriod: bags,
    bagsRequired: 15,
    daysRemaining: daysLeft,
    completedThisMonth: false,
    totalStreaksCompleted: 0,
  },
  reviews: { totalReviews: 0, totalPointsFromReviews: 0, pointsPerReview: 0, minWordsRequired: 0 },
});

const fill = (template: string, n: number) => template.replace('{{count}}', String(n));

const RAW_KEY = /^loyalty\.[A-Za-z_.]+$/u;

const L = ar.loyalty;

// The progress bars run a 1 s Animated.timing on mount. Under real timers its
// frames land after the assertions, outside act(); this suite reads text only,
// so the animation is simply never advanced.
beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(async () => {
  cleanup();
  jest.useRealTimers();
  await i18n.changeLanguage('en');
});

describe('in ar, the login streak', () => {
  it.each([
    [1, L.streakDays_one],
    [2, L.streakDays_two],
    [3, L.streakDays_few],
    [11, L.streakDays_many],
  ])('a streak of %i reads in its own form', async (days, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(
      <StreakCard gamification={stats({ loginDays: days, bags: 0, daysLeft: 0 })} />,
    );

    expect(getByText(fill(template, days))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

describe('in ar, the purchase streak', () => {
  it.each([
    [2, L.streakBags_two],
    [3, L.streakBags_few],
    [11, L.streakBags_many],
  ])('a bag count of %i reads in its own form', async (bags, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(
      <StreakCard gamification={stats({ loginDays: 0, bags, daysLeft: 0 })} />,
    );

    expect(getByText(fill(template, bags))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it.each([
    [1, L.purchaseStreakDetails_one],
    [2, L.purchaseStreakDetails_two],
    [3, L.purchaseStreakDetails_few],
    [11, L.purchaseStreakDetails_many],
  ])('%i remaining days read in their own form', async (daysLeft, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(
      <StreakCard gamification={stats({ loginDays: 0, bags: 0, daysLeft })} />,
    );

    expect(getByText(fill(template, daysLeft))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

// French has two forms; one day left must not read as "1 jours restants".
it('in fr, a single day left is singular and several are plural', async () => {
  await i18n.changeLanguage('fr');

  const one = render(<StreakCard gamification={stats({ loginDays: 1, bags: 1, daysLeft: 1 })} />);
  expect(one.getByText(fill(fr.loyalty.purchaseStreakDetails_one, 1))).toBeTruthy();
  expect(one.getByText(fill(fr.loyalty.streakDays_one, 1))).toBeTruthy();
  expect(one.getByText(fill(fr.loyalty.streakBags_one, 1))).toBeTruthy();

  const many = render(<StreakCard gamification={stats({ loginDays: 4, bags: 5, daysLeft: 6 })} />);
  expect(many.getByText(fill(fr.loyalty.purchaseStreakDetails_other, 6))).toBeTruthy();
  expect(many.getByText(fill(fr.loyalty.streakDays_other, 4))).toBeTruthy();
  expect(many.getByText(fill(fr.loyalty.streakBags_other, 5))).toBeTruthy();
});
