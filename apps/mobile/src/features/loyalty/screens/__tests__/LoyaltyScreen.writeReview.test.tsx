/**
 * LoyaltyScreen - the Write Review card and the sheet it opens.
 *
 * - The card's "Up to +N" is the most one bag earns: the review points and a
 *   post's (a video), two separate awards, both from the server's box.
 * - Pressing the card opens the Write Review sheet.
 * - A `social_post_decided` push lands here with `openWriteReview`: the sheet
 *   opens once, and the param is cleared, so coming back to the screen does
 *   not open it again.
 *
 * The box runs through the real hook and cache; only the HTTP client is faked.
 * The account and the cards around the grid are stubbed: they are not what
 * this file tests.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen } from '@testing-library/react-native';
import i18next from 'i18next';
import React, { useState } from 'react';
import { Pressable, Text as RNText } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import en from '@/i18n/locales/en.json';

import { LoyaltyScreen } from '../LoyaltyScreen';

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock('@react-navigation/native', () => ({ useFocusEffect: () => undefined }));
jest.mock('@/lib/react-query', () => jest.requireActual('@/lib/react-query/hooks'));

let mockBox: unknown = null;
jest.mock('@/services/apiClient', () => ({
  apiClient: {
    get: () =>
      mockBox === null
        ? new Promise(() => undefined)
        : Promise.resolve({ data: { status: 200, message: 'ok', data: mockBox } }),
    post: jest.fn(),
  },
  unwrapBackendResponse: (r: { data: { data: unknown } }) => r.data.data,
}));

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
jest.mock('../../components/ImpactStatsRow', () => ({ ImpactStatsRow: () => null }));
jest.mock('../../components/StreakCard', () => ({ StreakCard: () => null }));
jest.mock('../../components/BadgeScroll', () => ({ BadgeScroll: () => null }));
jest.mock('../../components/RecentActivityList', () => ({ RecentActivityList: () => null }));
jest.mock('../../components/ReferralBottomSheet', () => ({ ReferralBottomSheet: () => null }));
// The sheet itself has its own tests; here only whether it is open matters.
jest.mock('../../components/WriteReviewSheet', () => {
  const mockReact = jest.requireActual<typeof import('react')>('react');
  const mockRN = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    WriteReviewSheet: ({ visible, onClose }: { visible: boolean; onClose: () => void }) =>
      visible
        ? mockReact.createElement(
            mockRN.Pressable,
            { testID: 'write-review-sheet', onPress: onClose },
            mockReact.createElement(mockRN.Text, null, 'close'),
          )
        : null,
  };
});

const BOX = {
  order: null,
  open: false,
  claim: null,
  points: { video: 30, photo: 15, review: 10 },
};

type Params = { openWriteReview?: true | undefined } | undefined;

/**
 * The screen under a stand-in for its stack: `setParams` changes the params
 * the screen is rendered with, as React Navigation does, and "Remount" mounts
 * the screen again with whatever params the route holds now.
 */
const Harness: React.FC<{ initial: Params }> = ({ initial }) => {
  const [params, setParams] = useState<Params>(initial);
  const [mount, setMount] = useState(0);
  const navigation = {
    setParams: (next: Partial<NonNullable<Params>>) => setParams(prev => ({ ...prev, ...next })),
  };
  return (
    <>
      <Pressable testID='remount' accessibilityRole='button' onPress={() => setMount(n => n + 1)}>
        <RNText>remount</RNText>
      </Pressable>
      <LoyaltyScreen
        key={mount}
        navigation={navigation as never}
        route={{ key: 'Loyalty-1', name: 'Loyalty', params } as never}
      />
    </>
  );
};

let queryClient: QueryClient;
function renderScreen(initial: Params = undefined) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <Harness initial={initial} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  mockBox = BOX;
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});
afterEach(() => {
  queryClient.clear();
});

describe('LoyaltyScreen Write Review card', () => {
  it("shows the most a bag earns: the review's points plus a video's", async () => {
    renderScreen();

    expect(
      await screen.findByText(i18next.t('loyalty.earnWriteReviewUpTo', { sign: '+', count: 40 })),
    ).toBeTruthy();
  });

  it('says "See how" until the box answers', () => {
    mockBox = null;
    renderScreen();

    expect(screen.getByText(en.loyalty.earnWriteReviewSeeHow)).toBeTruthy();
  });

  it('opens the Write Review sheet when pressed', () => {
    renderScreen();
    expect(screen.queryByTestId('write-review-sheet')).toBeNull();

    fireEvent.press(screen.getByRole('button', { name: en.loyalty.earnWriteReview }));

    expect(screen.getByTestId('write-review-sheet')).toBeTruthy();
  });
});

describe('LoyaltyScreen from a social_post_decided push', () => {
  it('opens the Write Review sheet, where the decision is', () => {
    renderScreen({ openWriteReview: true });

    expect(screen.getByTestId('write-review-sheet')).toBeTruthy();
  });

  it('does not open it again once closed, even when the screen mounts again', () => {
    renderScreen({ openWriteReview: true });

    fireEvent.press(screen.getByTestId('write-review-sheet'));
    expect(screen.queryByTestId('write-review-sheet')).toBeNull();

    fireEvent.press(screen.getByTestId('remount'));

    expect(screen.queryByTestId('write-review-sheet')).toBeNull();
  });

  it('a plain visit leaves it closed', () => {
    renderScreen({});

    expect(screen.queryByTestId('write-review-sheet')).toBeNull();
  });
});
