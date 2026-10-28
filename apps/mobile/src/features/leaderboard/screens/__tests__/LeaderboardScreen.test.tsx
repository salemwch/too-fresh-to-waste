/**
 * LeaderboardScreen - which season each number on the screen describes.
 *
 * Two seasons can be on the wire at once: the one running (the live voting
 * cycle) and the latest closed one (the prize claim status). The tier cards,
 * the prize info sheet and the discount-band rule describe the season in
 * play, so they print the running season's own percent; the claim status's
 * percent belongs to the closed season's claim only. The "your tier" marker
 * follows what the server decided (`eligiblePrizeType`, which reads
 * `hasGrandPrize`) once a season has closed, and while one runs it marks no
 * tier for an account the server would not list (0 points, or no bag saved).
 *
 * The seam is the data hooks: every child the screen passes values to
 * (PrizeTierCards, PrizeInfoModal, DiscountClaimModal, the list rows) renders
 * for real, so a wrong value passed down shows up as wrong text.
 */
import { PrizeType, type PrizeClaimStatusResponse } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render as renderUnthemed, within } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';

import { LeaderboardScreen } from '../LeaderboardScreen';

import type { SeasonProgress } from '../../services/seasonProgressService';
import type { LeaderboardEntry } from '../../types/leaderboard.types';
import type { VotingCycleData } from '@/features/voting/types/voting.types';
import type { MainStackNavigationProp } from '@/navigation/types';

/** The Text atom reads the theme, so every render here gets the provider. */
const ThemeWrapper = ({ children }: { children: React.ReactNode }) => (
  <ThemeProvider defaultTheme='light'>{children}</ThemeProvider>
);
const render: typeof renderUnthemed = (ui, options) =>
  renderUnthemed(ui, { wrapper: ThemeWrapper, ...options });

// FlashList renders nothing under the test renderer without a size; the
// FlatList shim keeps the rows (and the discount-band rule) in the tree.
jest.mock('@shopify/flash-list', () => {
  const { FlatList } = jest.requireActual('react-native');
  return { FlashList: FlatList };
});

// The real Text atom: it is what sets each role's type.
jest.mock('@/design-system/components/atoms', () => ({
  Icon: () => null,
  Text: jest.requireActual<typeof import('@/design-system/components/atoms/Text')>(
    '@/design-system/components/atoms/Text',
  ).Text,
}));

// The shimmer runs an endless animation; the state under test is only whether it shows.
jest.mock('../../components/SkeletonLeaderboardScreen', () => {
  const { View } = jest.requireActual('react-native');
  return { SkeletonLeaderboardScreen: () => <View testID='leaderboard-skeleton' /> };
});

jest.mock('react-native-safe-area-context', () => ({
  ...jest.requireActual<Record<string, unknown>>('react-native-safe-area-context'),
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

// DiscountClaimModal lists partner businesses over HTTP when it opens.
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: () => Promise.resolve({ data: { status: 200, data: [], meta: { total: 0 } } }),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

interface MockState {
  entries: LeaderboardEntry[];
  currentUserEntry: LeaderboardEntry | null;
  isLoading: boolean;
  isError: boolean;
  goalEndDate: string | undefined;
  claimStatus: PrizeClaimStatusResponse | undefined;
  cycle: VotingCycleData | null;
  account: { totalBagsSaved: number } | undefined;
  seasonLoading: boolean;
  seasonFailed: boolean;
  claimLoading: boolean;
  claimFailed: boolean;
  /** GET /loyalty/season-progress: undefined while loading or failed, null with no season. */
  progress: SeasonProgress | null | undefined;
  progressFailed: boolean;
  hasSetConsent: boolean;
}

const mockState: MockState = {
  entries: [],
  currentUserEntry: null,
  isLoading: false,
  isError: false,
  goalEndDate: undefined,
  claimStatus: undefined,
  cycle: null,
  account: undefined,
  seasonLoading: false,
  seasonFailed: false,
  claimLoading: false,
  claimFailed: false,
  progress: undefined,
  progressFailed: false,
  hasSetConsent: true,
};
const mockMarkSeen = jest.fn();
const mockRefetchClaim = jest.fn(() => Promise.resolve());
const mockRefetchSeason = jest.fn(() => Promise.resolve());
const mockNavigate = jest.fn();
const mockRefetch = jest.fn(() => Promise.resolve());

const mockMutation = {
  mutate: jest.fn(),
  isPending: false,
  isSuccess: false,
  error: null,
  data: undefined,
};

jest.mock('../../hooks/useLeaderboard', () => ({
  useLeaderboard: () => ({
    data: mockState.isLoading
      ? undefined
      : {
          pages: [
            {
              entries: mockState.entries,
              currentUserEntry: mockState.currentUserEntry,
              total: mockState.entries.length,
              hasMore: false,
              hasSetConsent: mockState.hasSetConsent,
            },
          ],
        },
    isLoading: mockState.isLoading,
    isError: mockState.isError,
    refetch: mockRefetch,
    fetchNextPage: jest.fn(() => Promise.resolve()),
    hasNextPage: false,
    isFetchingNextPage: false,
  }),
}));

jest.mock('@/features/home/hooks/useMonthlyBagGoal', () => ({
  useMonthlyBagGoal: () => ({
    data: mockState.goalEndDate === undefined ? undefined : { endDate: mockState.goalEndDate },
  }),
}));

// Honours `enabled` the way React Query does: nothing is fetched while it is false.
jest.mock('../../hooks/usePrizeClaim', () => ({
  usePrizeClaimStatus: (enabled: boolean) => ({
    data:
      enabled && !mockState.claimLoading && !mockState.claimFailed
        ? mockState.claimStatus
        : undefined,
    isLoading: enabled && mockState.claimLoading,
    isError: enabled && mockState.claimFailed,
    refetch: mockRefetchClaim,
  }),
  useClaimDiscount: () => mockMutation,
}));

// As React Query does: a disabled query fetches nothing but keeps the data it
// had, so a season that closed while the screen was open still has progress.
jest.mock('../../hooks/useSeasonProgress', () => ({
  useSeasonProgress: (enabled: boolean) => ({
    data: mockState.progressFailed ? undefined : mockState.progress,
    isLoading: enabled && mockState.progress === undefined && !mockState.progressFailed,
    isError: enabled && mockState.progressFailed,
    refetch: jest.fn(() => Promise.resolve()),
  }),
  useMarkLockedInSeen: () => ({ mutate: mockMarkSeen }),
}));

jest.mock('@/features/voting/hooks/useVotingPrize', () => ({
  useVotingPrizeStatus: () => ({ data: undefined }),
  useClaimVotingPrize: () => mockMutation,
  votingPrizeToClaimData: () => null,
}));

jest.mock('@/features/voting/hooks/useVoting', () => ({
  useActiveVotingCycle: () => {
    const hasLoaded = !mockState.seasonLoading && !mockState.seasonFailed;
    return {
      cycle: hasLoaded ? mockState.cycle : null,
      hasLoaded,
      isLoading: mockState.seasonLoading,
      error: mockState.seasonFailed ? new Error('Network Error') : null,
      refetch: mockRefetchSeason,
    };
  },
}));

jest.mock('@/features/loyalty/hooks/useLoyalty', () => ({
  useLoyaltyAccount: () => ({ data: mockState.account }),
}));

jest.mock('@/hooks/useUserProfile', () => ({
  useUserProfile: () => ({ user: { firstName: 'Amine' } }),
}));

jest.mock('../../hooks/useUserRowTracking', () => ({
  useUserRowTracking: () => ({
    listRef: { current: null },
    showFloatingBar: false,
    userIsInList: false,
    neighborhoodEnabled: false,
    neighborhoodEntries: undefined,
    neighborhoodLoading: false,
    onViewableItemsChanged: undefined,
    viewabilityConfig: undefined,
    handleFloatingBarPress: jest.fn(),
  }),
}));

// ─── Fixtures ────────────────────────────────────────────────────────────────

const PAST = '2020-01-01T00:00:00.000Z';
const FUTURE = '2999-01-01T00:00:00.000Z';

const entry = (rank: number, totalPoints: number, isCurrentUser = false): LeaderboardEntry => ({
  rank,
  userId: `u${rank}`,
  firstName: `Player${rank}`,
  lastName: '',
  profileImage: null,
  currentBadge: null,
  currentBadgeType: null,
  currentTier: 'Bronze',
  totalPoints,
  isCurrentUser,
});

/** Ranks 1-7, so a 3-rank cutoff draws its rule above rank 4 and a 5-rank one above 6. */
const board = (me?: { rank: number; points: number }): LeaderboardEntry[] =>
  [1, 2, 3, 4, 5, 6, 7].map(rank =>
    me?.rank === rank ? entry(rank, me.points, true) : entry(rank, 800 - rank * 100),
  );

/** The running season, as GET /voting/active returns it. */
const runningSeason = (
  discountPercent: number | undefined,
  recipientCount = 3,
): VotingCycleData => ({
  _id: 'c2',
  name: 'Season 2',
  status: 'ACTIVE',
  cycleStartDate: '2026-10-01T00:00:00.000Z',
  cycleEndDate: FUTURE,
  seasonBagTarget: 30000,
  seasonBagProgress: 100,
  ballotOpensAt: null,
  ballotClosesAt: null,
  prizes: [],
  winner: null,
  recipientCount,
  minimumBags: 25,
  ...(discountPercent !== undefined && { discountPercent }),
});

/** GET /loyalty/prize-claim/status. */
const claimStatus = (over: Partial<PrizeClaimStatusResponse>): PrizeClaimStatusResponse => ({
  hasClaimed: false,
  claim: null,
  eligiblePrizeType: null,
  rank: null,
  targetReached: false,
  recipientCount: 3,
  discountPercent: 10,
  ...over,
});

/** What the server sends when no season has closed yet (prize-claim.service.ts). */
const NO_CLOSED_SEASON = claimStatus({ recipientCount: null, discountPercent: 10 });

// ─── Helpers ─────────────────────────────────────────────────────────────────

const fill = (template: string, values: Record<string, string | number>): string =>
  Object.entries(values).reduce(
    (out, [key, value]) => out.replace(`{{${key}}}`, String(value)),
    template,
  );

let queryClient: QueryClient;
let setOptions: jest.Mock;

const renderScreen = () => {
  setOptions = jest.fn();
  const navigation = { setOptions, navigate: mockNavigate } as unknown as MainStackNavigationProp;
  return render(
    <QueryClientProvider client={queryClient}>
      <LeaderboardScreen navigation={navigation} />
    </QueryClientProvider>,
  );
};

/** Presses the header's info button, which lives in the navigation header. */
const openPrizeInfo = () => {
  const options = setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => React.ReactElement };
  const header = render(options.headerRight());
  act(() => {
    fireEvent.press(header.getByTestId('leaderboard-info-button'));
  });
};

beforeEach(() => {
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  mockRefetch.mockClear();
  mockRefetchSeason.mockClear();
  mockRefetchClaim.mockClear();
  mockNavigate.mockClear();
  mockMarkSeen.mockClear();
  Object.assign(mockState, {
    entries: board(),
    currentUserEntry: null,
    isLoading: false,
    isError: false,
    goalEndDate: FUTURE,
    claimStatus: undefined,
    cycle: null,
    account: undefined,
    seasonLoading: false,
    seasonFailed: false,
    claimLoading: false,
    claimFailed: false,
    progress: undefined,
    progressFailed: false,
    hasSetConsent: true,
  });
});

afterEach(async () => {
  queryClient.clear();
  await i18n.changeLanguage('en');
});

// ─── L1-11: the percent each part of the screen prints ───────────────────────

describe('the discount percent', () => {
  const L = en.leaderboard;

  /*
   * The case the finding is about: no season has closed, so the claim status
   * sends the default 10, which is a valid percent. It must not hide the
   * running season's own 15.
   */
  it('prints the running season percent while the claim status sends the default', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = NO_CLOSED_SEASON;
    mockState.cycle = runningSeason(15);

    const screen = renderScreen();

    expect(screen.getByText(fill(L.prizeDiscount, { percent: 15 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 4, percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(L.prizeDiscount, { percent: 10 }))).toBeNull();
  });

  it('prints the running season percent over an older closed season percent', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({ discountPercent: 20, hasClaimed: true });
    mockState.cycle = runningSeason(15);

    const screen = renderScreen();

    expect(screen.getByText(fill(L.prizeDiscount, { percent: 15 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 4, percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(L.prizeDiscount, { percent: 20 }))).toBeNull();
  });

  it('passes the running season percent to the prize info sheet', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = NO_CLOSED_SEASON;
    mockState.cycle = runningSeason(15);

    const screen = renderScreen();
    openPrizeInfo();

    // Once on the tier card, once in the sheet.
    expect(screen.getAllByText(fill(L.prizeDiscount, { percent: 15 }))).toHaveLength(2);
    expect(screen.getByText(fill(L.prizeDiscountDesc, { percent: 15 }))).toBeTruthy();
  });

  /*
   * The closed season's claim keeps the closed season's percent: a running
   * season at 15 must not reprice a claim for a season that ran at 20.
   */
  it('offers the closed season discount at the closed season percent', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({
      eligiblePrizeType: PrizeType.DISCOUNT,
      rank: 8,
      discountPercent: 20,
    });
    mockState.cycle = runningSeason(15);

    const screen = renderScreen();

    expect(screen.getByHintText(fill(L.a11yClaimDiscountHint, { percent: 20 }))).toBeTruthy();
    expect(screen.queryByHintText(fill(L.a11yClaimDiscountHint, { percent: 15 }))).toBeNull();
  });

  // No season running: the screen describes the closed season, at its percent.
  it('prints the closed season percent when no season is running', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({ discountPercent: 20, hasClaimed: true });

    const screen = renderScreen();

    expect(screen.getByText(fill(L.prizeDiscount, { percent: 20 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 4, percent: 20 }))).toBeTruthy();
  });

  it('prints 10 when neither season sends a percent (an older API)', () => {
    mockState.cycle = runningSeason(undefined);

    const screen = renderScreen();

    expect(screen.getByText(fill(L.prizeDiscount, { percent: 10 }))).toBeTruthy();
  });

  describe('in Arabic (RTL)', () => {
    const A = ar.leaderboard;

    beforeEach(async () => {
      await i18n.changeLanguage('ar');
    });

    it('prints the running season percent on the card, the rule and the sheet', () => {
      mockState.goalEndDate = PAST;
      mockState.claimStatus = NO_CLOSED_SEASON;
      mockState.cycle = runningSeason(15);

      const screen = renderScreen();
      openPrizeInfo();

      expect(screen.getAllByText(fill(A.prizeDiscount, { percent: 15 }))).toHaveLength(2);
      expect(screen.getByText(fill(A.prizeDiscountDesc, { percent: 15 }))).toBeTruthy();
      expect(screen.getByText(fill(A.discountBand, { rank: 4, percent: 15 }))).toBeTruthy();
      expect(screen.queryByText(fill(A.prizeDiscount, { percent: 10 }))).toBeNull();
    });
  });
});

// ─── L1-22 / L1-23: the "your tier" marker ───────────────────────────────────

describe('the your-tier marker', () => {
  const YOU = en.leaderboard.yourTierBadge;

  const markedTier = (screen: ReturnType<typeof renderScreen>): string => {
    const onGrand = within(screen.getByTestId('prize-tier-grand')).queryByText(YOU) !== null;
    const onDiscount = within(screen.getByTestId('prize-tier-discount')).queryByText(YOU) !== null;
    if (onGrand && onDiscount) return 'both';
    if (onGrand) return 'grandPrize';
    if (onDiscount) return 'discount';
    return 'none';
  };

  describe('while a season is running', () => {
    beforeEach(() => {
      mockState.cycle = runningSeason(10);
    });

    it.each([
      ['a top rank with points', 'grandPrize', 2, 300, 4],
      ['the last prize rank', 'grandPrize', 3, 300, 4],
      ['the first discount rank', 'discount', 4, 200, 4],
      // Owner rule 2026-10-25: 0 points earns nothing, whatever the rank.
      ['a top rank with 0 points', 'none', 1, 0, 4],
      // The server's NOT_LISTED: points but no bag saved.
      ['a top rank that saved no bag', 'none', 1, 300, 0],
      ['a discount rank that saved no bag', 'none', 4, 200, 0],
      // The boundary: one bag is the entry price.
      ['a discount rank that saved one bag', 'discount', 4, 200, 1],
    ])('marks %s on the %s tier', (_label, expected, rank, points, bags) => {
      mockState.entries = board({ rank, points });
      mockState.account = { totalBagsSaved: bags };

      expect(markedTier(renderScreen())).toBe(expected);
    });

    // The bag count is unknown until the loyalty account loads: no guess.
    it('keeps the rank tier while the loyalty account is loading', () => {
      mockState.entries = board({ rank: 4, points: 200 });

      expect(markedTier(renderScreen())).toBe('discount');
    });

    // No own entry (e.g. before consent): nothing to promise.
    it('marks no tier for a user with no entry on the board', () => {
      mockState.entries = board();
      mockState.currentUserEntry = null;
      mockState.account = { totalBagsSaved: 3 };

      expect(markedTier(renderScreen())).toBe('none');
    });

    it('marks the entry the server returns for a user below the first page', () => {
      mockState.currentUserEntry = entry(40, 50, true);
      mockState.account = { totalBagsSaved: 0 };

      expect(markedTier(renderScreen())).toBe('none');
    });

    // An older closed season's claim says nothing about the season in play.
    it('ignores an older closed season claim status', () => {
      mockState.goalEndDate = PAST;
      mockState.claimStatus = claimStatus({
        hasClaimed: true,
        eligiblePrizeType: null,
        targetReached: false,
      });
      mockState.entries = board({ rank: 1, points: 500 });
      mockState.account = { totalBagsSaved: 3 };

      expect(markedTier(renderScreen())).toBe('grandPrize');
    });
  });

  /*
   * After the close the server has decided, on the rank the season was frozen
   * at: `eligiblePrizeType` is GRAND_PRIZE only when the season elected a prize
   * (`hasGrandPrize`), and null for an account it does not list.
   */
  describe('once the season has closed', () => {
    beforeEach(() => {
      mockState.goalEndDate = PAST;
      mockState.entries = board({ rank: 1, points: 500 });
      mockState.account = { totalBagsSaved: 3 };
    });

    it.each([
      // Met its target, nobody voted: no grand prize, the top ranks get the discount.
      ['a season that met its target but elected no prize', PrizeType.DISCOUNT, true, 'discount'],
      ['a season that elected a prize', PrizeType.GRAND_PRIZE, true, 'grandPrize'],
      ['a claim written with the legacy spelling', PrizeType.SMARTPHONE, true, 'grandPrize'],
      ['an account the server did not list', null, true, 'none'],
      ['a season that fell short', PrizeType.DISCOUNT, false, 'discount'],
    ])('follows the server for %s', (_label, eligiblePrizeType, targetReached, expected) => {
      mockState.claimStatus = claimStatus({
        hasClaimed: true,
        eligiblePrizeType,
        targetReached,
        rank: eligiblePrizeType === null ? null : 1,
      });

      expect(markedTier(renderScreen())).toBe(expected);
    });
  });
});

// ─── The screen's states ─────────────────────────────────────────────────────

describe('states', () => {
  it('shows the skeleton and no header while loading', () => {
    mockState.isLoading = true;

    const screen = renderScreen();

    expect(screen.queryByTestId('leaderboard-skeleton')).not.toBeNull();
    expect(screen.queryByText(en.leaderboard.rankings)).toBeNull();
  });

  it('hides the skeleton once loaded', () => {
    const screen = renderScreen();

    expect(screen.queryByTestId('leaderboard-skeleton')).toBeNull();
    expect(screen.getByText(en.leaderboard.rankings)).toBeTruthy();
  });

  it('offers a retry on error, in Arabic, and retries on press', async () => {
    await i18n.changeLanguage('ar');
    mockState.isError = true;
    mockState.entries = [];

    const screen = renderScreen();
    fireEvent.press(screen.getByText(ar.leaderboard.tapToRetry));

    expect(mockRefetch).toHaveBeenCalledTimes(1);
  });

  it('shows the prize tiers and no winning band for an empty board', () => {
    mockState.entries = [];
    mockState.cycle = runningSeason(15);

    const screen = renderScreen();

    expect(screen.getByText(fill(en.leaderboard.prizeDiscount, { percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(en.leaderboard.winningBand_other, { count: 3 }))).toBeNull();
    expect(screen.queryByText(en.leaderboard.tapToRetry)).toBeNull();
  });
});

// ─── The prize cutoff while a season runs ────────────────────────────────────

/*
 * How many top ranks win is the running season's own `recipientCount`. The
 * claim status's belongs to the closed season, and is 0 when none has closed:
 * the screen then said "Top 0", drew the rule above rank 1 and projected every
 * rank as the discount.
 */
describe('the prize cutoff', () => {
  const L = en.leaderboard;

  it.each([
    ['no season has closed', NO_CLOSED_SEASON],
    ['an older closed season had 3 winners', claimStatus({ recipientCount: 3, hasClaimed: true })],
  ])('follows the running season when %s', (_label, status) => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = status;
    mockState.cycle = runningSeason(15, 5);
    mockState.entries = board({ rank: 5, points: 300 });
    mockState.account = { totalBagsSaved: 2 };

    const screen = renderScreen();

    expect(screen.getByText(fill(L.tierTopWinners, { count: 5 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 6, percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(L.discountBand, { rank: 1, percent: 15 }))).toBeNull();
    expect(
      within(screen.getByTestId('prize-tier-grand')).queryByText(L.yourTierBadge),
    ).not.toBeNull();
  });

  it('keeps the closed season cutoff when no season is running', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({ recipientCount: 5, hasClaimed: true });

    const screen = renderScreen();

    expect(screen.getByText(fill(L.tierTopWinners, { count: 5 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 6, percent: 10 }))).toBeTruthy();
  });
});

// ─── The prize section before the season is known ────────────────────────────

/*
 * Until GET /voting/active answers, the screen cannot tell a running season
 * from none, so it must not print the closed season's percent, cutoff or tier
 * as if they were the running season's.
 */
describe('the prize section before the season is known', () => {
  beforeEach(() => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({
      discountPercent: 20,
      recipientCount: 5,
      hasClaimed: true,
    });
    mockState.entries = board({ rank: 1, points: 700 });
  });

  it('shows the loading state while the season loads', () => {
    mockState.seasonLoading = true;

    const screen = renderScreen();

    expect(screen.queryByTestId('leaderboard-skeleton')).not.toBeNull();
    expect(screen.queryByTestId('prize-tier-grand')).toBeNull();
    expect(screen.queryByText(fill(en.leaderboard.prizeDiscount, { percent: 20 }))).toBeNull();
  });

  describe('when the season failed to load', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('ar');
      mockState.seasonFailed = true;
    });

    const A = ar.leaderboard;

    it('shows the error state in Arabic instead of the closed season values', () => {
      const screen = renderScreen();

      expect(screen.getByText(A.prizesLoadError)).toBeTruthy();
      expect(screen.queryByTestId('prize-tier-grand')).toBeNull();
      expect(screen.queryByTestId('prize-tier-discount')).toBeNull();
      expect(screen.queryByText(fill(A.prizeDiscount, { percent: 20 }))).toBeNull();
      expect(screen.queryByText(fill(A.discountBand, { rank: 6, percent: 20 }))).toBeNull();
      // The board itself still shows.
      expect(screen.getByText(A.rankings)).toBeTruthy();
      expect(screen.queryByTestId('leaderboard-skeleton')).toBeNull();
    });

    it('retries the season on press', () => {
      const screen = renderScreen();
      fireEvent.press(screen.getByText(A.prizesLoadError));

      expect(mockRefetchSeason).toHaveBeenCalledTimes(1);
      expect(mockRefetch).not.toHaveBeenCalled();
    });

    it('offers no prize info sheet until the season is known', () => {
      renderScreen();

      const options = setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => unknown };
      expect(options.headerRight()).toBeNull();
    });
  });
});

// ─── The empty board ─────────────────────────────────────────────────────────

describe('the empty board', () => {
  const A = ar.leaderboard;

  beforeEach(async () => {
    await i18n.changeLanguage('ar');
    mockState.entries = [];
    mockState.cycle = runningSeason(15);
  });

  it('says nobody is on the board yet, in Arabic', () => {
    const screen = renderScreen();

    expect(screen.getByText(A.emptyTitle)).toBeTruthy();
    expect(screen.getByText(A.emptyBody)).toBeTruthy();
    expect(screen.getByText(A.emptyCta)).toBeTruthy();
  });

  it('sends the user to find a bag', () => {
    const screen = renderScreen();
    fireEvent.press(screen.getByText(A.emptyCta));

    expect(mockNavigate).toHaveBeenCalledWith('Search');
  });

  it('shows the error state, not the empty one, when the board failed', () => {
    mockState.isError = true;

    const screen = renderScreen();

    expect(screen.getByText(A.tapToRetry)).toBeTruthy();
    expect(screen.queryByText(A.emptyTitle)).toBeNull();
  });

  it('shows no empty state on a board with players', () => {
    mockState.entries = board();

    const screen = renderScreen();

    expect(screen.queryByText(A.emptyTitle)).toBeNull();
  });
});

// ─── No season running: the prizes are the closed season's ───────────────────

/*
 * With no season running, the prize section can only describe the latest
 * closed season, through the claim status. Until that has answered with a
 * season, nothing is projected: not the default 3 ranks, not the default 10 %.
 * The claim status is asked for whether or not the monthly challenge has
 * ended (the challenge's end date is not the voting season's).
 */
describe('no season running', () => {
  const L = en.leaderboard;
  const A = ar.leaderboard;

  beforeEach(() => {
    mockState.cycle = null;
    mockState.goalEndDate = FUTURE;
    mockState.entries = board({ rank: 4, points: 200 });
    mockState.account = { totalBagsSaved: 3 };
  });

  /** Nothing on screen claims a tier, a cutoff or a percent. */
  const expectNoPrizeProjected = (screen: ReturnType<typeof renderScreen>, T: typeof L) => {
    expect(screen.queryByTestId('prize-tier-grand')).toBeNull();
    expect(screen.queryByTestId('prize-tier-discount')).toBeNull();
    expect(screen.queryByText(T.yourTierBadge)).toBeNull();
    expect(screen.queryByText(fill(T.prizeDiscount, { percent: 10 }))).toBeNull();
    expect(screen.queryByText(fill(T.discountBand, { rank: 4, percent: 10 }))).toBeNull();
    expect(screen.queryByText(fill(T.winningBand_other, { count: 3 }))).toBeNull();
  };

  // Mutation: the claim status stays gated on the monthly challenge's end.
  it('describes the closed season while the monthly challenge is still on', () => {
    mockState.claimStatus = claimStatus({
      recipientCount: 5,
      discountPercent: 20,
      eligiblePrizeType: PrizeType.GRAND_PRIZE,
      rank: 4,
      hasClaimed: true,
    });

    const screen = renderScreen();

    expect(screen.getByText(fill(L.tierTopWinners, { count: 5 }))).toBeTruthy();
    expect(screen.getByText(fill(L.discountBand, { rank: 6, percent: 20 }))).toBeTruthy();
    expect(
      within(screen.getByTestId('prize-tier-grand')).queryByText(L.yourTierBadge),
    ).not.toBeNull();
  });

  // Mutation: the claim status's loading is not part of the first paint.
  it('shows the loading state while the claim status loads', () => {
    mockState.claimLoading = true;

    const screen = renderScreen();

    expect(screen.queryByTestId('leaderboard-skeleton')).not.toBeNull();
    expectNoPrizeProjected(screen, L);
  });

  describe('when the claim status failed, in Arabic', () => {
    beforeEach(async () => {
      await i18n.changeLanguage('ar');
      mockState.claimFailed = true;
    });

    it('shows the error state instead of a projected tier', () => {
      const screen = renderScreen();

      expect(screen.getByText(A.prizesLoadError)).toBeTruthy();
      expectNoPrizeProjected(screen, A);
      expect(screen.getByText(A.rankings)).toBeTruthy();
      expect(screen.queryByTestId('leaderboard-skeleton')).toBeNull();
    });

    it('retries the claim status on press', () => {
      const screen = renderScreen();
      fireEvent.press(screen.getByText(A.prizesLoadError));

      expect(mockRefetchClaim).toHaveBeenCalledTimes(1);
      expect(mockRefetchSeason).not.toHaveBeenCalled();
    });

    it('offers no prize info sheet', () => {
      renderScreen();

      const options = setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => unknown };
      expect(options.headerRight()).toBeNull();
    });
  });

  // RG-5: the server's null when no season has closed. Mutation: the cutoff
  // falls back to a default, and the cards read "Top 3" (or "Top 0").
  it.each([
    ['en', L],
    ['ar', A],
  ] as const)(
    'says no season is running when none has closed yet (%s), with no tier or percent',
    async (locale, T) => {
      await i18n.changeLanguage(locale);
      mockState.claimStatus = NO_CLOSED_SEASON;

      const screen = renderScreen();

      expect(screen.getByText(T.noSeasonTitle)).toBeTruthy();
      expect(screen.getByText(T.noSeasonBody)).toBeTruthy();
      expectNoPrizeProjected(screen, T);
      expect(screen.queryByText(fill(T.tierTopWinners, { count: 0 }))).toBeNull();
      expect(screen.queryByText(fill(T.tierTopWinners, { count: 3 }))).toBeNull();
      const options = setOptions.mock.calls.at(-1)?.[0] as { headerRight: () => unknown };
      expect(options.headerRight()).toBeNull();
    },
  );

  // The empty state is for the no-season case only.
  it('shows no no-season state while a season runs, though the claim status is fetched', () => {
    mockState.cycle = runningSeason(15);
    mockState.claimStatus = NO_CLOSED_SEASON;
    mockState.goalEndDate = PAST;

    const screen = renderScreen();

    expect(screen.queryByText(L.noSeasonTitle)).toBeNull();
    expect(screen.getByTestId('prize-tier-grand')).toBeTruthy();
  });
});

// ─── Concept D: the race for the grand prize ─────────────────────────────────

/** GET /loyalty/season-progress for the running season (runningSeason: 3 winners, 25 bags). */
const seasonProgress = (over: Partial<SeasonProgress> = {}): SeasonProgress => ({
  cycleId: 'c2',
  startsAt: '2026-10-01T00:00:00.000Z',
  endsAt: FUTURE,
  minimumBags: 25,
  recipientCount: 3,
  discountPercent: 15,
  bagsThisSeason: 19,
  bagsToQualify: 6,
  qualified: false,
  rank: 2,
  prizeNow: false,
  winsOnceQualified: true,
  lockedInSeen: false,
  ...over,
});
const LOCKED_IN: Partial<SeasonProgress> = {
  bagsThisSeason: 25,
  bagsToQualify: 0,
  qualified: true,
  prizeNow: true,
};

describe('lock in your spot', () => {
  const L = en.leaderboard;

  beforeEach(() => {
    mockState.cycle = runningSeason(15);
    mockState.entries = board({ rank: 2, points: 700 });
    mockState.currentUserEntry = mockState.entries[1] ?? null;
  });

  it('shows the season card from the server progress while a season runs', () => {
    mockState.progress = seasonProgress();

    const screen = renderScreen();

    expect(screen.getByTestId('season-lock-inZone')).toBeTruthy();
    expect(screen.getByText(fill(L.lockBodyInZone_other, { count: 6 }))).toBeTruthy();
  });

  it('shows the card loading, then a retry when the progress failed', () => {
    expect(renderScreen().getByTestId('season-lock-loading')).toBeTruthy();

    mockState.progressFailed = true;
    expect(renderScreen().getByTestId('season-lock-error')).toBeTruthy();
  });

  it("ignores a closed season's leftover progress: no card, no chip, no sheet", () => {
    mockState.cycle = null;
    mockState.claimStatus = claimStatus({});
    mockState.progress = seasonProgress(LOCKED_IN);

    const screen = renderScreen();

    expect(screen.queryByTestId(/^season-lock-/)).toBeNull();
    expect(screen.queryByText(/bags? to go$/)).toBeNull();
    expect(screen.queryByText(L.lockedInSheetTitle)).toBeNull();
  });

  it('marks the sheet seen for the season it was shown for', () => {
    mockState.progress = seasonProgress(LOCKED_IN);

    const screen = renderScreen();
    act(() => {
      fireEvent.press(screen.getByText(L.lockedInSheetCta));
    });

    expect(mockMarkSeen).toHaveBeenCalledWith('c2');
  });

  it.each<[string, Partial<PrizeClaimStatusResponse>]>([
    ['discount', { eligiblePrizeType: PrizeType.DISCOUNT, rank: 8 }],
    ['winner', { eligiblePrizeType: PrizeType.GRAND_PRIZE, rank: 1 }],
  ])('waits for the closed season %s sheet rather than stacking on it', (_label, over) => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus(over);
    mockState.progress = seasonProgress(LOCKED_IN);

    expect(renderScreen().queryByText(L.lockedInSheetTitle)).toBeNull();
  });

  it('draws the discount rule below the last player in line for the prize, not at rank N', () => {
    // Three slots; rank 3 is short of the bags, so rank 5 is the third in line.
    mockState.entries = board().map(row =>
      [1, 2, 5].includes(row.rank) ? { ...row, prizeNow: true } : row,
    );
    mockState.progress = seasonProgress({ lockedInSeen: true });

    const screen = renderScreen();

    expect(screen.getByText(fill(L.discountBand, { rank: 6, percent: 15 }))).toBeTruthy();
    expect(screen.queryByText(fill(L.discountBand, { rank: 4, percent: 15 }))).toBeNull();
  });

  it('tells the player on their own row how many bags they still need', () => {
    mockState.progress = seasonProgress();

    const screen = renderScreen();

    expect(screen.getByText(fill(L.bagsToGoChip_other, { count: 6 }))).toBeTruthy();
  });

  it('drops the bags chip once qualified', () => {
    mockState.progress = seasonProgress({ ...LOCKED_IN, lockedInSeen: true });

    expect(renderScreen().queryByText(/bags? to go$/)).toBeNull();
  });

  it('opens the spot-locked-in sheet once, and records it seen when closed', () => {
    mockState.progress = seasonProgress(LOCKED_IN);

    const screen = renderScreen();
    expect(screen.getByText(L.lockedInSheetTitle)).toBeTruthy();

    act(() => {
      fireEvent.press(screen.getByText(L.lockedInSheetCta));
    });

    expect(mockMarkSeen).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(L.lockedInSheetTitle)).toBeNull();
  });

  it.each<[string, Partial<SeasonProgress>]>([
    ['it was seen this season already', { ...LOCKED_IN, lockedInSeen: true }],
    ['the player is not winning yet', { ...LOCKED_IN, prizeNow: false }],
    ['the player is winning but not qualified', { prizeNow: true }],
  ])('keeps the sheet shut when %s', (_label, over) => {
    mockState.progress = seasonProgress(over);

    expect(renderScreen().queryByText(L.lockedInSheetTitle)).toBeNull();
    expect(mockMarkSeen).not.toHaveBeenCalled();
  });

  it('waits for the privacy consent sheet rather than stacking on it', () => {
    mockState.hasSetConsent = false;
    mockState.progress = seasonProgress(LOCKED_IN);

    expect(renderScreen().queryByText(L.lockedInSheetTitle)).toBeNull();
  });

  it('states the season rule in the prize info sheet, from the running season', () => {
    mockState.progress = seasonProgress({ lockedInSeen: true });

    const screen = renderScreen();
    openPrizeInfo();

    expect(screen.getByTestId('prize-info-season-rule')).toBeTruthy();
    expect(screen.getByText(L.whoCanWinTitle)).toBeTruthy();
    // The running season's own minimum (25 in the fixture), not the default 18.
    const day: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
    expect(
      screen.getByText(
        fill(L.qualifyRule_other, {
          count: 25,
          start: new Date('2026-10-01T00:00:00.000Z').toLocaleDateString('en', day),
          end: new Date(FUTURE).toLocaleDateString('en', day),
        }),
      ),
    ).toBeTruthy();
    expect(screen.getByText(fill(L.winnersRule_other, { count: 3 }))).toBeTruthy();
  });

  it('tells a discount winner whose rank won the grand prize why the bags kept it', () => {
    mockState.goalEndDate = PAST;
    mockState.claimStatus = claimStatus({
      eligiblePrizeType: PrizeType.DISCOUNT,
      rank: 2,
      bagsShort: 4,
      grandPrizeMiss: {
        bagsSaved: 14,
        minimumBags: 18,
        seasonStartsAt: '2026-09-01T00:00:00.000Z',
        seasonEndsAt: '2026-09-30T00:00:00.000Z',
      },
    });
    mockState.progress = seasonProgress({ lockedInSeen: true });

    const screen = renderScreen();

    const day: Intl.DateTimeFormatOptions = { day: 'numeric', month: 'short' };
    expect(
      screen.getByText(
        fill(L.grandPrizeMissBody_other, {
          rank: 2,
          count: 18,
          start: new Date('2026-09-01T00:00:00.000Z').toLocaleDateString('en', day),
          end: new Date('2026-09-30T00:00:00.000Z').toLocaleDateString('en', day),
          saved: 14,
        }),
      ),
    ).toBeTruthy();
    expect(screen.getByText(fill(L.grandPrizeMissShort_other, { count: 4 }))).toBeTruthy();
  });
});
