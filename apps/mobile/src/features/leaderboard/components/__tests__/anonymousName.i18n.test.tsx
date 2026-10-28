/**
 * A player who hides their name, in the reader's language.
 *
 * The server sends `isAnonymous` and, for app versions that predate it, the
 * English "Anonymous" (or "Unknown") as `firstName`. Every view that prints a
 * leaderboard name must show the app's own word instead, so the four views run
 * from one table: a view added later, or one that reads `entry.firstName`
 * directly again, fails here in French and Arabic, where the English word is
 * visible.
 */
import { render as renderUnthemed } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

import { FloatingPositionBar } from '../FloatingPositionBar';
import { LeaderboardRow } from '../LeaderboardRow';
import { NeighborhoodSection } from '../NeighborhoodSection';
import { PodiumTop3 } from '../PodiumTop3';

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

jest.mock('../UserAvatar', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    UserAvatar: ({ firstName }: { firstName: string }) =>
      mockReact.createElement(mockRN.Text, null, `avatar:${firstName}`),
  };
});

const noop = (): void => undefined;

const entry = (over: Partial<LeaderboardEntry> = {}): LeaderboardEntry => ({
  rank: 1,
  userId: 'u1',
  firstName: 'Anonymous',
  lastName: '',
  profileImage: null,
  currentBadge: null,
  currentBadgeType: null,
  currentTier: 'Bronze',
  totalPoints: 1234,
  isCurrentUser: false,
  isAnonymous: true,
  ...over,
});

const runnerUp = entry({ rank: 2, userId: 'u2', firstName: 'Sara', isAnonymous: false });

const VIEWS: Array<[string, (player: LeaderboardEntry) => React.ReactElement]> = [
  ['LeaderboardRow', player => <LeaderboardRow entry={player} />],
  ['PodiumTop3', player => <PodiumTop3 entries={[player, runnerUp]} />],
  ['FloatingPositionBar', player => <FloatingPositionBar entry={player} visible onPress={noop} />],
  [
    'NeighborhoodSection',
    player => <NeighborhoodSection entries={[{ ...player, isAnchor: true }]} isLoading={false} />,
  ],
];

const LOCALES: Array<[string, string]> = [
  ['fr', fr.leaderboard.anonymousName],
  ['ar', ar.leaderboard.anonymousName],
];

afterEach(async () => {
  await i18n.changeLanguage('en');
});

it('the French and Arabic words are not the English one', () => {
  for (const [, word] of LOCALES) expect(word).not.toBe(en.leaderboard.anonymousName);
});

describe.each(VIEWS)('%s', (_view, view) => {
  it.each(LOCALES)('in %s, names a hidden player in the reader language', async (lng, word) => {
    await i18n.changeLanguage(lng);

    const { getAllByText, queryAllByText } = render(view(entry()));

    expect(getAllByText(new RegExp(word, 'u')).length).toBeGreaterThan(0);
    expect(queryAllByText(/Anonymous/u)).toHaveLength(0);
  });

  it('in ar, names an account with no name the same way, not "Unknown"', async () => {
    await i18n.changeLanguage('ar');

    const { getAllByText, queryAllByText } = render(view(entry({ firstName: 'Unknown' })));

    expect(getAllByText(new RegExp(ar.leaderboard.anonymousName, 'u')).length).toBeGreaterThan(0);
    expect(queryAllByText(/Unknown/u)).toHaveLength(0);
  });

  it('in ar, shows a named player as the server sent them', async () => {
    await i18n.changeLanguage('ar');

    const { getAllByText, queryAllByText } = render(
      view(entry({ firstName: 'Amine', lastName: 'B', isAnonymous: false })),
    );

    expect(getAllByText(/Amine/u).length).toBeGreaterThan(0);
    expect(queryAllByText(new RegExp(ar.leaderboard.anonymousName, 'u'))).toHaveLength(0);
  });

  // A server that predates the flag: nothing to go on but the name it sent.
  it('in ar, shows the name a server without the flag sent', async () => {
    await i18n.changeLanguage('ar');
    const { isAnonymous: _absent, ...withoutFlag } = entry();

    const { getAllByText } = render(view(withoutFlag));

    expect(getAllByText(/Anonymous/u).length).toBeGreaterThan(0);
  });
});
