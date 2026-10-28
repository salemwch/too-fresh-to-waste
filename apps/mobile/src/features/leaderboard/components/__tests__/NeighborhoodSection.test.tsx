/**
 * NeighborhoodSection - the people ranked just around the viewer.
 *
 * Its rows repeat LeaderboardRow's two language rules: a known badge type is
 * named in the reader's language (the server only sends an English name), and
 * points go through a plural and are formatted in the reader's language. In
 * English the badge name and the translation read the same, so the badge cases
 * run in French and Arabic.
 *
 * Number formatting runs in French: Node's ICU formats 'ar' with Latin digits
 * and a comma, the same as 'en', so Arabic cannot tell `toLocaleString()` from
 * `toLocaleString('ar')`. French groups with a narrow no-break space.
 */
import { render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import { BadgeType } from '@/features/loyalty/types/loyalty.types';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { NeighborhoodSection } from '../NeighborhoodSection';

import type { LeaderboardNeighborhoodEntry } from '../../types/leaderboard.types';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

const entry = (over: Partial<LeaderboardNeighborhoodEntry> = {}): LeaderboardNeighborhoodEntry => ({
  rank: 41,
  userId: 'u1',
  firstName: 'Amine',
  lastName: 'B',
  profileImage: null,
  currentBadge: null,
  currentBadgeType: null,
  currentTier: 'bronze',
  totalPoints: 1234,
  isCurrentUser: false,
  isAnchor: false,
  ...over,
});

const RAW_KEY = /^(leaderboard|loyalty)\.[A-Za-z_.]+$/u;

const renderSection = (entries: LeaderboardNeighborhoodEntry[]) =>
  render(<NeighborhoodSection entries={entries} isLoading={false} />);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

it('in ar, titles the section in Arabic', async () => {
  await i18n.changeLanguage('ar');

  const { getByText, queryByText } = renderSection([entry()]);

  expect(getByText(ar.leaderboard.yourNeighborhood)).toBeTruthy();
  expect(getByText(ar.leaderboard.nearbyCompetitors)).toBeTruthy();
  expect(queryByText(RAW_KEY)).toBeNull();
});

describe('the badge line', () => {
  it.each([
    ['fr', fr.loyalty.badges.streakMaster.title],
    ['ar', ar.loyalty.badges.streakMaster.title],
  ])(
    'in %s, names a known badge in the reader language, not the server name',
    async (locale, title) => {
      await i18n.changeLanguage(locale);

      const { getByText, queryByText } = renderSection([
        entry({ currentBadge: 'Streak Master', currentBadgeType: BadgeType.STREAK_MASTER }),
      ]);

      expect(title).not.toBe('Streak Master');
      expect(getByText(title)).toBeTruthy();
      expect(queryByText('Streak Master')).toBeNull();
      expect(queryByText(RAW_KEY)).toBeNull();
    },
  );

  it('in ar, keeps the server name for a badge type the app does not know yet', async () => {
    await i18n.changeLanguage('ar');

    const { getByText } = renderSection([
      entry({ currentBadge: 'Zero Waste Hero', currentBadgeType: 'zero_waste_hero' }),
    ]);

    expect(getByText('Zero Waste Hero')).toBeTruthy();
  });

  // Each row resolves its own badge; one known type must not leak into the next.
  it('in ar, translates each row on its own', async () => {
    await i18n.changeLanguage('ar');

    const { getByText } = renderSection([
      entry({ userId: 'a', currentBadge: 'Reviewer', currentBadgeType: BadgeType.REVIEWER }),
      entry({ userId: 'b', currentBadge: 'Zero Waste Hero', currentBadgeType: 'zero_waste_hero' }),
      entry({ userId: 'c', currentBadge: 'Night Owl', currentBadgeType: BadgeType.NIGHT_OWL }),
    ]);

    expect(getByText(ar.loyalty.badges.reviewer.title)).toBeTruthy();
    expect(getByText('Zero Waste Hero')).toBeTruthy();
    expect(getByText(ar.loyalty.badges.nightOwl.title)).toBeTruthy();
  });
});

describe('the points', () => {
  it('in fr, groups the digits the French way', async () => {
    await i18n.changeLanguage('fr');
    const formatted = (1234).toLocaleString('fr');
    // Preconditions: French grouping differs from English and from this
    // runtime's default, so the case can tell the two calls apart.
    expect(formatted).not.toBe((1234).toLocaleString('en'));
    expect(formatted).not.toBe((1234).toLocaleString());

    const { getByText, queryByText } = renderSection([entry()]);

    expect(
      getByText(fr.leaderboard.pointsCompact_other.replace('{{formatted}}', formatted)),
    ).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it.each([
    [7, ar.leaderboard.pointsCompact_few],
    [11, ar.leaderboard.pointsCompact_many],
  ])('in ar, %i points read in the right plural form', async (points, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = renderSection([entry({ totalPoints: points })]);

    expect(getByText(template.replace('{{formatted}}', points.toLocaleString('ar')))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

it('renders no rows while loading', () => {
  const { queryByText } = render(
    <NeighborhoodSection entries={[entry({ firstName: 'Amine' })]} isLoading />,
  );

  expect(queryByText('Amine B')).toBeNull();
});
