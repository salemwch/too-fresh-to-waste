/**
 * VotingCard Component - Unit Tests
 * Tests all 8 display states: loading, no-cycle, ACTIVE (with/without eligibility hint),
 * BALLOT_OPEN (canVote / voted / not-eligible), COMPLETED Victory Lap, COMPLETED Anticipation Hook.
 *
 * Voting stays open until the season ends (fixed half-years, Tunis time), so
 * the open ballot names its closing day ("Voting open until 30 June") instead
 * of counting hours down, and a player below the bar is told they can still
 * vote once they reach it.
 */

import { act, render, fireEvent } from '@testing-library/react-native';
import React from 'react';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import fr from '@/i18n/locales/fr.json';

// ---------------------------------------------------------------------------
// Mock design-system atoms — avoids ThemeProvider dependency
// Variable names must be prefixed with 'mock' to be allowed in jest.mock factories
// ---------------------------------------------------------------------------
jest.mock('@/design-system/components/atoms', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const MockText = ({ children, style }: { children?: unknown; style?: any }) =>
    mockReact.createElement(mockRN.Text, { style }, children as React.ReactNode);
  const MockIcon = () => mockReact.createElement(mockRN.View, null);
  return { Text: MockText, Icon: MockIcon };
});

/*
 * The colour tokens are deliberately NOT mocked.
 *
 * There was a partial stub here. It was removed on 2026-08-28 for two reasons.
 *
 * It was wrong: its neutral ramp was Tailwind (#F9FAFB, #E5E7EB, #D1D5DB,
 * #4B5563, #1F2937) while the real ramp is Material (#FAFAFA, #EEEEEE,
 * #E0E0E0, #757575, #424242). Anything this suite proved about colour, it
 * proved about values the app has never rendered.
 *
 * And it was fragile in the way partial stubs always are: it declared only
 * `base`, so the moment a module in this import graph read `colorTokens.light`
 * the whole suite failed to load - which is how it surfaced.
 *
 * `tokens/colors` is a plain constants module with no side effects and nothing
 * to isolate from, so the real one is used.
 */

// ---------------------------------------------------------------------------
// Mock voting hook + VoteBottomSheet
// ---------------------------------------------------------------------------
const mockUseActiveVotingCycle = jest.fn();
jest.mock('../../hooks/useVoting', () => ({
  useActiveVotingCycle: () => mockUseActiveVotingCycle(),
  useVoteMutation: () => ({ mutateAsync: jest.fn(), isPending: false }),
}));

// Mock prize hooks — default to non-winner so they are transparent for
// non-prize tests; the prize test file uses its own overrides.
jest.mock('../../hooks/useVotingPrize', () => ({
  useVotingPrizeStatus: () => ({ data: undefined }),
  useClaimVotingPrize: () => ({ mutate: jest.fn(), isPending: false, error: null }),
  votingPrizeToClaimData: () => null,
}));

// VotingCard reads identity through useCurrentUser (only firstName is used).
// Mocking the hook rather than providing a QueryClientProvider keeps this a
// unit test: no real /auth/me request, and apiClient → i18n → mmkv stays out
// of the module graph. A null user exercises the anonymous fallback ('').
jest.mock('@/features/auth/hooks/useCurrentUser', () => ({
  useCurrentUser: () => ({ user: null, isRefreshing: false, isFresh: true }),
}));

// Mock DiscountClaimModal — only rendered when isPrizeWinner, so a no-op
// stub keeps the rest of the test suite fast and dependency-free.
jest.mock('@/features/leaderboard/components/DiscountClaimModal', () => ({
  DiscountClaimModal: () => null,
}));

jest.mock('../VoteBottomSheet', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  const MockVoteBottomSheet = ({ visible }: { visible: boolean }) =>
    visible
      ? mockReact.createElement(mockRN.View, {
          testID: 'vote-bottom-sheet',
          accessibilityLabel: 'VoteBottomSheet',
        })
      : null;
  return { VoteBottomSheet: MockVoteBottomSheet };
});

// ---------------------------------------------------------------------------
// Import component under test AFTER mocks
// ---------------------------------------------------------------------------
import { VotingCard } from '../VotingCard';

// ---------------------------------------------------------------------------
// Factory helpers
// ---------------------------------------------------------------------------
function makeCycle(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'c1',
    name: 'Summer Eco Championship',
    status: 'ACTIVE',
    cycleStartDate: '2025-12-31T23:00:00.000Z',
    cycleEndDate: '2026-06-30T23:00:00.000Z',
    seasonBagTarget: 30000,
    seasonBagProgress: 0,
    ballotOpensAt: null,
    ballotClosesAt: null,
    prizes: [
      {
        _id: 'p1',
        name: 'Eco Phone',
        description: 'A sustainable phone',
        imageUrl: '',
        category: 'tech',
        value: '500 TND',
      },
    ],
    winner: null,
    recipientCount: 5,
    minimumBags: 50,
    ...overrides,
  };
}

function makeEligibility(overrides: Record<string, unknown> = {}) {
  return {
    canVote: false,
    userBagsInCycle: 0,
    requiredBags: 50,
    pointsSnapshot: 1000,
    ...overrides,
  };
}

/*
 * The card reads the clock: an open ballot past its close is shown as being
 * counted. The fixtures' seasons end on 30 June 2026 and 2027, so the clock is
 * pinned inside them (only `Date` is faked; timers and animation frames run).
 */
const NOW = new Date('2026-05-15T10:00:00.000Z');
/** The modern fake timers' list of APIs left real. */
type DoNotFake = NonNullable<
  Extract<Parameters<typeof jest.useFakeTimers>[0], { doNotFake?: unknown }>
>['doNotFake'];
const ONLY_DATE: DoNotFake = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ONLY_DATE });
});

afterEach(() => {
  jest.useRealTimers();
});

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------
describe('VotingCard', () => {
  beforeEach(() => {
    mockUseActiveVotingCycle.mockReset();
  });

  // 1. Loading → renders null
  it('renders null when loading', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: null,
      eligibility: null,
      myVote: null,
      isLoading: true,
    });

    const { toJSON } = render(<VotingCard />);
    expect(toJSON()).toBeNull();
  });

  // 2. No cycle → renders null
  it('renders null when no cycle', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: null,
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { toJSON } = render(<VotingCard />);
    expect(toJSON()).toBeNull();
  });

  // 3. ACTIVE state with progress
  it('renders ACTIVE state with progress bar and progress text', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 20400, seasonBagTarget: 30000 }),
      eligibility: makeEligibility({ userBagsInCycle: 60, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Summer Eco Championship')).toBeTruthy();
    // 20400/30000 = 68%
    expect(getByText('20,400 / 30,000 bags - 68%')).toBeTruthy();
  });

  // 4. ACTIVE state — eligibility hint when NOT enough bags
  it('renders ACTIVE state with eligibility hint when not enough bags', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 5000, seasonBagTarget: 30000 }),
      eligibility: makeEligibility({ userBagsInCycle: 10, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    // 50 - 10 = 40 more bags needed
    expect(getByText('Save 40 more bags to unlock voting')).toBeTruthy();
  });

  // 5. ACTIVE state — NO eligibility hint when already eligible
  it('renders ACTIVE state without eligibility hint when eligible', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 5000, seasonBagTarget: 30000 }),
      eligibility: makeEligibility({ userBagsInCycle: 60, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { queryByText } = render(<VotingCard />);
    expect(queryByText(/Save.*more bag.*to unlock voting/)).toBeNull();
  });

  // 6. BALLOT_OPEN + canVote, no vote yet → "Voting is live!" + "Vote Now" button
  it('renders BALLOT_OPEN + canVote state with Vote Now button', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60, pointsSnapshot: 1200 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Voting is live!')).toBeTruthy();
    expect(getByText('Vote Now')).toBeTruthy();
  });

  // 7. Vote Now button opens bottom sheet
  it('Vote Now button opens bottom sheet on press', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60, pointsSnapshot: 1200 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, getByTestId } = render(<VotingCard />);

    // Sheet not visible initially (VoteBottomSheet returns null when visible=false)
    // Press "Vote Now"
    fireEvent.press(getByText('Vote Now'));

    // VoteBottomSheet now rendered with visible=true
    expect(getByTestId('vote-bottom-sheet')).toBeTruthy();
  });

  // 8. BALLOT_OPEN + already voted
  it('renders BALLOT_OPEN + voted state showing prize name', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
        prizes: [
          {
            _id: 'p1',
            name: 'Eco Phone',
            description: 'Sustainable phone',
            imageUrl: '',
            category: 'tech',
            value: '500 TND',
          },
        ],
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: { prizeId: 'p1', pointsSnapshot: 1000, votedAt: '2026-06-01T00:00:00Z' },
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('You voted!')).toBeTruthy();
    expect(getByText('Eco Phone')).toBeTruthy();
  });

  // 9. BALLOT_OPEN + not eligible
  it('renders BALLOT_OPEN + not eligible state showing bags needed', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
      }),
      eligibility: makeEligibility({ canVote: false, userBagsInCycle: 5, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    // 50 - 5 = 45 more bags needed
    expect(getByText('Save 45 more bags and you can still vote.')).toBeTruthy();
  });

  // 10. COMPLETED — Victory Lap (winner announced ≤ 7 days ago)
  it('renders Victory Lap when COMPLETED within 7 days', () => {
    const announcedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('The community has spoken!')).toBeTruthy();
    expect(getByText(/Eco Phone/)).toBeTruthy();
  });

  // 11. COMPLETED — Anticipation Hook (winner announced > 7 days ago)
  it('renders Anticipation Hook when COMPLETED beyond 7 days', () => {
    const announcedAt = new Date(Date.now() - 10 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Next community championship vote coming soon')).toBeTruthy();
  });

  // 12. COMPLETED — Anticipation Hook when winner is null
  it('renders Anticipation Hook when COMPLETED without winner', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: null,
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Next community championship vote coming soon')).toBeTruthy();
  });

  // 13. Zero community goal target — no division error, shows 0%
  it('handles zero community goal target without crash', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 0, seasonBagTarget: 0 }),
      eligibility: makeEligibility({ userBagsInCycle: 60, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('0 / 0 bags - 0%')).toBeTruthy();
  });

  // 14-15. The closing day, not a countdown, in every open-ballot state.
  // 2026-06-30T23:00:00.000Z is 1 July 00:00 in Tunis: the season's end,
  // excluded, so the last day of voting is 30 June.
  describe.each([
    ['can vote', makeEligibility({ canVote: true, userBagsInCycle: 60 }), null],
    [
      'voted',
      makeEligibility({ canVote: false, reason: 'ALREADY_VOTED', userBagsInCycle: 60 }),
      { prizeId: 'p1', pointsSnapshot: 1000, votedAt: '2026-06-01T00:00:00Z' },
    ],
    [
      'not enough bags',
      makeEligibility({ canVote: false, reason: 'NOT_ENOUGH_BAGS', userBagsInCycle: 5 }),
      null,
    ],
  ])('BALLOT_OPEN, %s', (_state, eligibility, myVote) => {
    it('names the last day of the season, Tunis time', () => {
      mockUseActiveVotingCycle.mockReturnValue({
        cycle: makeCycle({
          status: 'BALLOT_OPEN',
          ballotClosesAt: '2026-06-30T23:00:00.000Z',
        }),
        eligibility,
        myVote,
        isLoading: false,
      });

      const { getByText, queryByText } = render(<VotingCard />);
      expect(getByText('Voting open until 30 June')).toBeTruthy();
      // The 48 h ballot is gone: no hours/minutes countdown, no "closing soon".
      expect(queryByText(/\d+h \d+m left|Closing soon/u)).toBeNull();
    });

    it('names 31 December for a season ending on the year end', () => {
      mockUseActiveVotingCycle.mockReturnValue({
        cycle: makeCycle({
          status: 'BALLOT_OPEN',
          cycleStartDate: '2027-06-30T23:00:00.000Z',
          cycleEndDate: '2027-12-31T23:00:00.000Z',
          ballotClosesAt: '2027-12-31T23:00:00.000Z',
        }),
        eligibility,
        myVote,
        isLoading: false,
      });

      const { getByText } = render(<VotingCard />);
      expect(getByText('Voting open until 31 December')).toBeTruthy();
    });
  });

  // An older season can close before its end: the card names the day the
  // server stops taking votes, not the season's last day.
  it('names the day from ballotClosesAt, not from the season end', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
        cycleEndDate: '2026-06-30T23:00:00.000Z',
        ballotClosesAt: '2026-06-20T23:00:00.000Z',
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, queryByText } = render(<VotingCard />);
    expect(getByText('Voting open until 20 June')).toBeTruthy();
    expect(queryByText('Voting open until 30 June')).toBeNull();
  });

  /*
   * The close job runs on a schedule: for a while after the close the season
   * still reads BALLOT_OPEN while the server answers every vote with
   * BALLOT_NOT_OPEN / BALLOT_CLOSED. The card shows the count, as for TALLYING.
   */
  describe.each([
    ['at its close instant', '2026-05-15T10:00:00.000Z', '2026-06-30T23:00:00.000Z'],
    ['a day past its close', '2026-05-14T10:00:00.000Z', '2026-06-30T23:00:00.000Z'],
    ['past the season end, with no ballotClosesAt', null, '2026-05-14T23:00:00.000Z'],
  ])('BALLOT_OPEN %s', (_when, ballotClosesAt, cycleEndDate) => {
    describe.each([
      ['who can vote', makeEligibility({ canVote: true, userBagsInCycle: 60 }), null],
      [
        'who voted',
        makeEligibility({ canVote: false, reason: 'ALREADY_VOTED', userBagsInCycle: 60 }),
        { prizeId: 'p1', pointsSnapshot: 0, votedAt: '2026-05-01T00:00:00Z' },
      ],
      [
        'below the bar',
        makeEligibility({ canVote: false, reason: 'NOT_ENOUGH_BAGS', userBagsInCycle: 5 }),
        null,
      ],
    ])('for a player %s', (_who, eligibility, myVote) => {
      it('says the votes are being counted, offers no vote and names no closing day', () => {
        mockUseActiveVotingCycle.mockReturnValue({
          cycle: makeCycle({ status: 'BALLOT_OPEN', ballotClosesAt, cycleEndDate }),
          eligibility,
          myVote,
          isLoading: false,
        });

        const { getByText, queryByText } = render(<VotingCard />);
        expect(getByText(en.voting.countingVotes)).toBeTruthy();
        expect(queryByText('Vote Now')).toBeNull();
        expect(queryByText('Voting is live!')).toBeNull();
        expect(queryByText(/Voting open until/u)).toBeNull();
        expect(queryByText(/you can still vote/u)).toBeNull();
      });
    });
  });

  it('turns to the count at the close instant while the card stays on screen', () => {
    jest.useFakeTimers({ now: new Date('2026-06-30T22:59:59.000Z') });
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ status: 'BALLOT_OPEN', ballotClosesAt: '2026-06-30T23:00:00.000Z' }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, queryByText } = render(<VotingCard />);
    expect(getByText('Vote Now')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(999);
    });
    expect(getByText('Vote Now')).toBeTruthy();

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(queryByText('Vote Now')).toBeNull();
    expect(getByText(en.voting.countingVotes)).toBeTruthy();
  });

  // ── Edge Cases & Weak Points ──

  // A player below the bar is not shut out: eligibility is live, so reaching
  // the minimum while voting is open lets them vote once.
  it('tells a player below the bar they can still vote once they reach it', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ status: 'BALLOT_OPEN' }),
      eligibility: makeEligibility({
        canVote: false,
        reason: 'NOT_ENOUGH_BAGS',
        userBagsInCycle: 12,
        requiredBags: 18,
      }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Save 6 more bags and you can still vote.')).toBeTruthy();
    expect(getByText('Voting open until 30 June')).toBeTruthy();
  });

  // A reason this app does not know (a newer server) with the bags already
  // there: the locked card, with no "Save 0 more bags".
  it('shows no bag count when nothing is missing but voting is refused', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ status: 'BALLOT_OPEN' }),
      eligibility: makeEligibility({
        canVote: false,
        reason: 'SOME_FUTURE_REASON',
        userBagsInCycle: 50,
        requiredBags: 50,
      }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, queryByText } = render(<VotingCard />);
    expect(getByText('Voting is live!')).toBeTruthy();
    expect(queryByText(/more bags? and you can still vote/u)).toBeNull();
    expect(getByText('Voting open until 30 June')).toBeTruthy();
  });

  // 16. Singular bag — "Save 1 more bag" not "bags"
  it('uses singular "bag" when only 1 bag needed (ACTIVE)', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 100, seasonBagTarget: 30000 }),
      eligibility: makeEligibility({ userBagsInCycle: 49, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Save 1 more bag to unlock voting')).toBeTruthy();
  });

  // 17. Singular bag — "Save 1 more bag" in BALLOT_OPEN not eligible
  it('uses singular "bag" when only 1 bag needed (BALLOT_OPEN)', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
      }),
      eligibility: makeEligibility({ canVote: false, userBagsInCycle: 49, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Save 1 more bag and you can still vote.')).toBeTruthy();
  });

  // 18. Voted prize not found in prizes array — fallback to "Your choice"
  it('shows "Your choice" when voted prize ID not found in prizes', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
        prizes: [
          {
            _id: 'p1',
            name: 'Eco Phone',
            description: 'Phone',
            imageUrl: '',
            category: 'tech',
            value: '500 TND',
          },
        ],
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: { prizeId: 'nonexistent', pointsSnapshot: 1000, votedAt: '2026-06-01T00:00:00Z' },
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Your choice')).toBeTruthy();
  });

  // 19. A missing or unreadable season end names no day (never "Invalid Date")
  it.each([
    ['missing', null],
    ['unreadable', 'not-a-date'],
  ])('renders no closing day when the season end is %s', (_label, cycleEndDate) => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ status: 'BALLOT_OPEN', cycleEndDate }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, queryByText } = render(<VotingCard />);
    expect(getByText('Vote Now')).toBeTruthy();
    expect(queryByText(/Voting open until|Invalid Date/u)).toBeNull();
  });

  // 20. Victory Lap renders confetti emoji
  it('renders confetti emoji in Victory Lap', () => {
    const announcedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('🎉')).toBeTruthy();
    expect(getByText('🎊')).toBeTruthy();
  });

  // 21. Victory Lap exactly at day 7 boundary (edge)
  //
  // Time is frozen here on purpose. The component computes
  // `(Date.now() - announcedAt) / MS_PER_DAY <= 7`, so a timestamp built from a
  // live `Date.now()` is already >7 days old by the time render runs — this test
  // could only pass if setup and render landed in the same millisecond, which
  // made it fail depending on machine speed. Freezing the clock makes the
  // boundary exact and the assertion meaningful.
  it('renders Victory Lap at exactly 7 days since announcement', () => {
    jest.useFakeTimers();
    const now = new Date('2026-07-25T12:00:00.000Z');
    jest.setSystemTime(now);

    const exactlySevenDays = new Date(now.getTime() - 7 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt: exactlySevenDays,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('The community has spoken!')).toBeTruthy();

    jest.useRealTimers();
  });

  // 22. Victory Lap at day 7 + 1ms → Anticipation Hook
  it('renders Anticipation Hook just past 7 days', () => {
    const justPastSeven = new Date(Date.now() - 7 * 86_400_000 - 1000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt: justPastSeven,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Next community championship vote coming soon')).toBeTruthy();
  });

  // 23. ACTIVE with progress exceeding target (clamped to 100%)
  it('clamps progress to 100% when progress exceeds target', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ seasonBagProgress: 35000, seasonBagTarget: 30000 }),
      eligibility: makeEligibility({ userBagsInCycle: 60, requiredBags: 50 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('35,000 / 30,000 bags - 100%')).toBeTruthy();
  });

  // 24. BALLOT_OPEN + canVote: bottom sheet not shown before pressing Vote Now
  it('does not render bottom sheet before pressing Vote Now', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
      }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60, pointsSnapshot: 1200 }),
      myVote: null,
      isLoading: false,
    });

    const { queryByTestId } = render(<VotingCard />);
    expect(queryByTestId('vote-bottom-sheet')).toBeNull();
  });

  // 25. Victory Lap section label shows "Community champion"
  it('shows Community champion section label in Victory Lap', () => {
    const announcedAt = new Date(Date.now() - 1 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: 'Eco Phone',
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Community champion')).toBeTruthy();
  });

  // 26. Anticipation Hook section label shows "Coming soon"
  it('shows Coming soon section label in Anticipation Hook', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: null,
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Coming soon')).toBeTruthy();
  });

  // 27. Anticipation Hook renders motivational subtext
  it('shows motivational subtext in Anticipation Hook', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: null,
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(
      getByText('Keep saving surplus bags this season to be ready for the next vote!'),
    ).toBeTruthy();
  });

  // 28. Eligibility null fallback uses cycle.minimumBags
  it('falls back to cycle.minimumBags when eligibility is null (ACTIVE)', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        seasonBagProgress: 100,
        seasonBagTarget: 30000,
        minimumBags: 50,
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    // With null eligibility: userBags=0, requiredBags=50 (from minimumBags)
    expect(getByText('Save 50 more bags to unlock voting')).toBeTruthy();
  });

  // 29. BALLOT_OPEN with null eligibility shows not-eligible state
  it('renders not eligible when eligibility is null in BALLOT_OPEN', () => {
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'BALLOT_OPEN',
        minimumBags: 50,
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText('Save 50 more bags and you can still vote.')).toBeTruthy();
  });

  // 30. Winner name null-coalesce fallback in Victory Lap
  it('shows "Winner announced!" fallback when winner name is nullish', () => {
    const announcedAt = new Date(Date.now() - 2 * 86_400_000).toISOString();

    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({
        status: 'COMPLETED',
        winner: {
          prizeId: 'p1',
          name: null as unknown as string,
          totalWeightedVotes: 500,
          voterCount: 100,
          announcedAt,
        },
      }),
      eligibility: null,
      myVote: null,
      isLoading: false,
    });

    const { getByText } = render(<VotingCard />);
    expect(getByText(/Winner announced!/)).toBeTruthy();
  });
});

describe('VotingCard in fr and ar', () => {
  afterEach(async () => {
    await i18n.changeLanguage('en');
  });

  const arDigits = (n: number): string => n.toLocaleString('ar');
  const fill = (template: string, values: Record<string, string>): string =>
    Object.entries(values).reduce(
      (text, [key, value]) => text.replace(`{{${key}}}`, value),
      template,
    );

  it.each([
    ['fr', '2027-06-30T23:00:00.000Z', fill(fr.voting.openUntil, { date: '30 juin' })],
    ['fr', '2027-12-31T23:00:00.000Z', fill(fr.voting.openUntil, { date: '31 décembre' })],
    [
      'ar',
      '2027-06-30T23:00:00.000Z',
      fill(ar.voting.openUntil, { date: `${arDigits(30)} يونيو` }),
    ],
    [
      'ar',
      '2027-12-31T23:00:00.000Z',
      fill(ar.voting.openUntil, { date: `${arDigits(31)} ديسمبر` }),
    ],
  ])('in %s, a season ending %s reads "%s"', async (language, end, expected) => {
    await i18n.changeLanguage(language);
    mockUseActiveVotingCycle.mockReturnValue({
      cycle: makeCycle({ status: 'BALLOT_OPEN', cycleEndDate: end }),
      eligibility: makeEligibility({ canVote: true, userBagsInCycle: 60 }),
      myVote: null,
      isLoading: false,
    });

    const { getByText, unmount } = render(<VotingCard />);
    expect(getByText(expected)).toBeTruthy();
    // Unmounted before afterEach switches back to English, outside act().
    unmount();
  });

  // Arabic has six plural forms; "few" (3-10) is the one that differs from
  // "many", so the pair proves the count reaches the plural.
  it.each([
    ['fr', 6, fill(fr.voting.saveToStillVote_other, { count: '6' })],
    ['ar', 6, fill(ar.voting.saveToStillVote_few, { count: '6' })],
    ['ar', 2, ar.voting.saveToStillVote_two],
    ['ar', 12, fill(ar.voting.saveToStillVote_many, { count: '12' })],
  ])(
    'in %s, %i missing bags still say the vote stays open',
    async (language, missing, expected) => {
      await i18n.changeLanguage(language);
      mockUseActiveVotingCycle.mockReturnValue({
        cycle: makeCycle({ status: 'BALLOT_OPEN', minimumBags: 18 }),
        eligibility: makeEligibility({
          canVote: false,
          reason: 'NOT_ENOUGH_BAGS',
          userBagsInCycle: 18 - missing,
          requiredBags: 18,
        }),
        myVote: null,
        isLoading: false,
      });

      const { getByText, unmount } = render(<VotingCard />);
      expect(getByText(expected)).toBeTruthy();
      // Unmounted before afterEach switches back to English, outside act().
      unmount();
    },
  );
});
