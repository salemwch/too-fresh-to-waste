/**
 * LeaderboardRow in the reader's language.
 *
 * The server sends a badge as an English display name (`currentBadge`) plus a
 * stable type (`currentBadgeType`). The row translates a known type and keeps
 * the server's name only for a type the app does not know yet. In English the
 * two read the same, so these run in French and Arabic, where showing the
 * server's name is visible.
 *
 * Points go through a plural (Arabic has six forms) and are formatted in the
 * reader's language. Node's ICU formats 'ar' with Latin digits and a comma,
 * exactly like 'en', so an Arabic assertion cannot tell `toLocaleString()` from
 * `toLocaleString('ar')`; French groups with a narrow no-break space, so the
 * formatting case runs in French.
 */
import { render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import { BadgeType } from '@/features/loyalty/types/loyalty.types';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { LeaderboardRow } from '../LeaderboardRow';

import type { LeaderboardEntry } from '../../../types/leaderboard.types';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

jest.mock('../../UserAvatar', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    UserAvatar: ({ firstName }: { firstName: string }) =>
      mockReact.createElement(mockRN.Text, null, `avatar:${firstName}`),
  };
});

const entry = (over: Partial<LeaderboardEntry> = {}): LeaderboardEntry => ({
  rank: 7,
  userId: 'u1',
  firstName: 'Amine',
  lastName: 'B',
  profileImage: null,
  currentBadge: null,
  currentBadgeType: null,
  currentTier: 'bronze',
  totalPoints: 1234,
  isCurrentUser: false,
  ...over,
});

/** Any text that is still an i18n key path rather than copy. */
const RAW_KEY = /^(leaderboard|loyalty)\.[A-Za-z_.]+$/u;

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the badge line', () => {
  it.each([
    ['fr', fr.loyalty.badges.ecoWarrior.title],
    ['ar', ar.loyalty.badges.ecoWarrior.title],
  ])(
    'in %s, names a known badge in the reader language, not the server name',
    async (locale, title) => {
      await i18n.changeLanguage(locale);

      const { getByText, queryByText } = render(
        <LeaderboardRow
          entry={entry({ currentBadge: 'Eco Warrior', currentBadgeType: BadgeType.ECO_WARRIOR })}
        />,
      );

      // Not vacuous: the translation is not the English name the server sent.
      expect(title).not.toBe('Eco Warrior');
      expect(getByText(title)).toBeTruthy();
      expect(queryByText('Eco Warrior')).toBeNull();
      expect(queryByText(RAW_KEY)).toBeNull();
    },
  );

  it('in ar, keeps the server name for a badge type the app does not know yet', async () => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(
      <LeaderboardRow
        entry={entry({ currentBadge: 'Zero Waste Hero', currentBadgeType: 'zero_waste_hero' })}
      />,
    );

    expect(getByText('Zero Waste Hero')).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('in ar, keeps the server name when the type is a member every object has', async () => {
    await i18n.changeLanguage('ar');

    const { getByText } = render(
      <LeaderboardRow
        entry={entry({ currentBadge: 'Eco Warrior', currentBadgeType: 'constructor' })}
      />,
    );

    expect(getByText('Eco Warrior')).toBeTruthy();
  });
});

describe('the points', () => {
  it('in fr, groups the digits the French way', async () => {
    await i18n.changeLanguage('fr');
    const formatted = (1234).toLocaleString('fr');
    // Preconditions, so the case can tell the two calls apart: French grouping
    // differs from English, and from whatever this runtime formats by default.
    expect(formatted).not.toBe((1234).toLocaleString('en'));
    expect(formatted).not.toBe((1234).toLocaleString());

    const { getByText, queryByText } = render(<LeaderboardRow entry={entry()} />);

    expect(
      getByText(fr.leaderboard.pointsCompact_other.replace('{{formatted}}', formatted)),
    ).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  // Only "few" (3-10) differs from the other forms in Arabic, so the pair
  // proves the count reaches the plural, not just that some form renders.
  it.each([
    [7, ar.leaderboard.pointsCompact_few],
    [11, ar.leaderboard.pointsCompact_many],
  ])('in ar, %i points read in the right plural form', async (points, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = render(
      <LeaderboardRow entry={entry({ totalPoints: points })} />,
    );

    expect(getByText(template.replace('{{formatted}}', points.toLocaleString('ar')))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('the Arabic few form is not the same word as the many form', () => {
    expect(ar.leaderboard.pointsCompact_few.replace('{{formatted}}', '')).not.toBe(
      ar.leaderboard.pointsCompact_many.replace('{{formatted}}', ''),
    );
  });
});
