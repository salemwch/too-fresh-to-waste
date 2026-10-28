/**
 * FloatingPositionBar - the viewer's own rank, pinned to the bottom while their
 * row is scrolled out of view.
 *
 * What it says has to read right in each language: the points go through a
 * plural (Arabic has six forms) and are formatted in the reader's language, and
 * the percentile pill carries its own translated phrase.
 *
 * Number formatting runs in French: Node's ICU formats 'ar' with Latin digits
 * and a comma, the same as 'en', so Arabic cannot tell `toLocaleString()` from
 * `toLocaleString('ar')`. French groups with a narrow no-break space.
 */
import { render as renderUnthemed, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import fr from '@/i18n/locales/fr.json';

import { FloatingPositionBar } from '../FloatingPositionBar';

import type { LeaderboardEntry } from '../../types/leaderboard.types';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

const entry = (over: Partial<LeaderboardEntry> = {}): LeaderboardEntry => ({
  rank: 42,
  userId: 'me',
  firstName: 'Amine',
  lastName: 'B',
  profileImage: null,
  currentBadge: null,
  currentBadgeType: null,
  currentTier: 'bronze',
  totalPoints: 1234,
  isCurrentUser: true,
  ...over,
});

const RAW_KEY = /^leaderboard\.[A-Za-z_.]+$/u;

const renderBar = (over: Partial<LeaderboardEntry> = {}) =>
  render(<FloatingPositionBar entry={entry(over)} visible onPress={jest.fn()} />);

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('the points', () => {
  it('in fr, groups the digits the French way', async () => {
    await i18n.changeLanguage('fr');
    const formatted = (1234).toLocaleString('fr');
    // Preconditions: French grouping differs from English and from this
    // runtime's default, so the case can tell the two calls apart.
    expect(formatted).not.toBe((1234).toLocaleString('en'));
    expect(formatted).not.toBe((1234).toLocaleString());

    const { getByText, queryByText } = renderBar();

    expect(getByText(fr.leaderboard.points_other.replace('{{formatted}}', formatted))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('in fr, a single point is singular', async () => {
    await i18n.changeLanguage('fr');

    const { getByText } = renderBar({ totalPoints: 1 });

    expect(getByText(fr.leaderboard.points_one.replace('{{formatted}}', '1'))).toBeTruthy();
  });

  // "few" (3-10) is the Arabic form that differs from the rest, so the pair
  // proves the count reaches the plural rather than that some form renders.
  it.each([
    [7, ar.leaderboard.points_few],
    [11, ar.leaderboard.points_many],
  ])('in ar, %i points read in the right plural form', async (points, template) => {
    await i18n.changeLanguage('ar');

    const { getByText, queryByText } = renderBar({ totalPoints: points });

    expect(getByText(template.replace('{{formatted}}', points.toLocaleString('ar')))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });
});

describe('the percentile pill', () => {
  it.each([
    ['fr', fr.leaderboard.topPercentile],
    ['ar', ar.leaderboard.topPercentile],
  ])('in %s, says which top percent the viewer is in', async (locale, template) => {
    await i18n.changeLanguage(locale);

    const { getByText, queryByText } = renderBar({ percentile: 5 });

    expect(getByText(template.replace('{{percentile}}', '5'))).toBeTruthy();
    expect(queryByText(RAW_KEY)).toBeNull();
  });

  it('is absent when the server sent no percentile', async () => {
    await i18n.changeLanguage('ar');
    // The words before the number, so the same query finds the pill when it is there.
    const prefix = (ar.leaderboard.topPercentile.split('{{percentile}}')[0] ?? '').trim();
    expect(prefix).not.toBe('');

    expect(renderBar({ percentile: 5 }).queryByText(prefix, { exact: false })).not.toBeNull();
    expect(renderBar().queryByText(prefix, { exact: false })).toBeNull();
  });
});

it('in ar, announces the rank to a screen reader in Arabic', async () => {
  await i18n.changeLanguage('ar');

  renderBar();

  expect(
    screen.getByLabelText(ar.leaderboard.a11yYourPosition.replace('{{rank}}', '42')),
  ).toBeTruthy();
});
