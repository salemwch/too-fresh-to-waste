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
    pointsEarnedThisSeason: 4,
    maxPointsPerSeason: 120,
    pointsEarnedThisMonth: 4,
    maxPointsPerMonth: 120,
    daysRequired: 10,
    longestStreak: loginDays,
  },
  purchaseStreak: {
    bagsThisPeriod: bags,
    bagsRequired: 15,
    daysRemaining: daysLeft,
    completionsThisSeason: 0,
    maxCompletionsPerSeason: 6,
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

/*
 * The login cap is per season (2026-10-24): the row reads the season count and
 * the season cap, not the deprecated month names the backend still sends for
 * older app versions. The fixture gives the two different values, so reading
 * the wrong one shows the wrong numbers.
 */
describe.each(['en', 'fr', 'ar'] as const)('in %s, the login streak details', locale => {
  it('show the points earned this season out of the season cap', async () => {
    await i18n.changeLanguage(locale);
    const base = stats({ loginDays: 3, bags: 0, daysLeft: 5 });
    const gamification: GamificationStats = {
      ...base,
      loginStreak: {
        ...base.loginStreak,
        pointsEarnedThisSeason: 46,
        maxPointsPerSeason: 120,
        pointsEarnedThisMonth: 6,
        maxPointsPerMonth: 20,
      },
    };

    const { getByText, queryByText } = render(<StreakCard gamification={gamification} />);

    expect(getByText(i18n.t('loyalty.loginStreakDetails', { used: 46, max: 120 }))).toBeTruthy();
    expect(queryByText(/46\/120/u)).toBeTruthy();
    expect(queryByText(/6\/20/u)).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

/*
 * A new app can meet a backend from before the per-season caps (a failed
 * release step, a rollback). Its stats carry only the month names, and the
 * card must read them rather than show "undefined/undefined".
 */
describe.each(['en', 'fr', 'ar'] as const)(
  'in %s, against a backend without season fields',
  locale => {
    it('the login row falls back to the month count and cap', async () => {
      await i18n.changeLanguage(locale);
      const base = stats({ loginDays: 3, bags: 0, daysLeft: 5 });
      const gamification: GamificationStats = {
        ...base,
        loginStreak: {
          currentStreak: 3,
          pointsEarnedThisMonth: 6,
          maxPointsPerMonth: 20,
          daysRequired: 10,
          longestStreak: 3,
        },
        purchaseStreak: {
          bagsThisPeriod: 0,
          bagsRequired: 15,
          daysRemaining: 5,
          completedThisMonth: true,
          totalStreaksCompleted: 1,
        },
      };

      const { getByText, queryByText } = render(<StreakCard gamification={gamification} />);

      expect(getByText(i18n.t('loyalty.loginStreakDetails', { used: 6, max: 20 }))).toBeTruthy();
      expect(queryByText(/undefined|NaN/u)).toBeNull();
      // Without the season count the season state is unknown: the usual line.
      expect(getByText(i18n.t('loyalty.purchaseStreakDetails', { count: 5 }))).toBeTruthy();
      expect(queryByText(i18n.t('loyalty.purchaseStreakSeasonDone'))).toBeNull();
    });
  },
);

/*
 * After the sixth bonus of the season the row must not keep promising
 * "+10 pts bonus": no further bonus can be paid until the next season.
 */
describe.each([
  ['en', 'All bonuses earned this season'],
  ['fr', fr.loyalty.purchaseStreakSeasonDone],
  ['ar', ar.loyalty.purchaseStreakSeasonDone],
] as const)('in %s, the purchase row', (locale, doneText) => {
  const withCompletions = (completionsThisSeason: number): GamificationStats => {
    const base = stats({ loginDays: 3, bags: 4, daysLeft: 5 });
    return { ...base, purchaseStreak: { ...base.purchaseStreak, completionsThisSeason } };
  };

  it('says the season is done once all six bonuses are paid', async () => {
    await i18n.changeLanguage(locale);

    const { getByText, queryByText } = render(<StreakCard gamification={withCompletions(6)} />);

    expect(getByText(doneText)).toBeTruthy();
    expect(queryByText(i18n.t('loyalty.purchaseStreakDetails', { count: 5 }))).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('still offers the bonus at five of six', async () => {
    await i18n.changeLanguage(locale);

    const { getByText, queryByText } = render(<StreakCard gamification={withCompletions(5)} />);

    expect(getByText(i18n.t('loyalty.purchaseStreakDetails', { count: 5 }))).toBeTruthy();
    expect(queryByText(doneText)).toBeNull();
  });
});

/*
 * At the season's 120 login points the row must not keep promising "+2 pts/day":
 * no further login point can be paid until the next season. The wording is
 * pinned literally, not read from the locale under test, so a locale that
 * reverted to "this month" fails here.
 */
describe.each([
  ['en', '+2 pts/day • 119/120 pts this season', '120/120 pts • all earned this season'],
  ['fr', '+2 pts/jour • 119/120 pts cette saison', '120/120 pts • tous gagnés cette saison'],
  ['ar', 'نقطتان يوميًا • 119/120 نقطة هذا الموسم', '120/120 نقطة • حصلت عليها كلها هذا الموسم'],
] as const)('in %s, the login row at the season cap', (locale, openText, doneText) => {
  const withPoints = (pointsEarnedThisSeason: number): GamificationStats => {
    const base = stats({ loginDays: 3, bags: 0, daysLeft: 5 });
    return { ...base, loginStreak: { ...base.loginStreak, pointsEarnedThisSeason } };
  };

  it('says the season is done once all 120 points are paid', async () => {
    await i18n.changeLanguage(locale);

    const { getByText, queryByText } = render(<StreakCard gamification={withPoints(120)} />);

    expect(getByText(doneText)).toBeTruthy();
    expect(queryByText(openText.replace('119', '120'))).toBeNull();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('still offers points one below the cap', async () => {
    await i18n.changeLanguage(locale);

    const { getByText, queryByText } = render(<StreakCard gamification={withPoints(119)} />);

    expect(getByText(openText)).toBeTruthy();
    expect(queryByText(doneText)).toBeNull();
  });
});
