/**
 * DonationImpactScreen - the states before there is data.
 *
 * A failed stats request used to fall into the loading branch (`!stats` is true
 * on error too) and spin forever with no way out. It now shows an error with a
 * retry, and the loading state stays for the real wait.
 *
 * Gifts waiting for their goal: the choice comes first, above the stats, and
 * in the error state too (it needs only the waiting gifts). The stats are
 * stubbed; the choice runs on the real hooks over the faked HTTP routes.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import React from 'react';

import { fakeDonationsServer, resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import en from '../../../../i18n/locales/en.json';
import { ThemeProvider } from '../../../../design-system/providers';
import { DonationImpactScreen } from '../DonationImpactScreen';

jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/services/apiClient'),
  apiClient: jest.requireActual<{ fakeApiClient: unknown }>('@/test-utils/fakeDonationsApi')
    .fakeApiClient,
}));

jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));

const mockState: {
  data: unknown;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
} = { data: undefined, isLoading: false, isError: false, refetch: jest.fn() };

jest.mock('../../hooks/useDonations', () => ({
  ...jest.requireActual<Record<string, unknown>>('../../hooks/useDonations'),
  useDonationStats: () => mockState,
}));

/** A pool as `GET /donations/stats` answers it, in `status`. */
const pool = (status: 'active' | 'season_complete') => ({
  totalDonations: 480,
  targetAmount: 480,
  mealCount: 120,
  contributorCount: 9,
  progressPercentage: 100,
  status,
  cause: 'Medicine for elderly people',
  activeGoalCategory: 'MEDICINE',
  currency: 'TND',
  categoryProgress: [],
  season: 2,
  goalIndex: 4,
  completedGoals: [],
});

let queryClient: QueryClient;

const renderScreen = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <DonationImpactScreen />
      </ThemeProvider>
    </QueryClientProvider>,
  );

const WAITING = {
  count: 1,
  amount: 0.14,
  currency: 'TND',
  earliestDeadline: '2026-12-12T10:00:00.000Z',
  autoGoalCategory: 'TSHIRTS' as const,
};

describe('DonationImpactScreen states', () => {
  beforeEach(() => {
    mockState.data = undefined;
    mockState.isLoading = false;
    mockState.isError = false;
    mockState.refetch = jest.fn().mockResolvedValue(undefined);
    resetDonationsServer();
    queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  });

  afterEach(() => {
    queryClient.clear();
  });

  it('holds the skeleton while the first request is in flight', () => {
    mockState.isLoading = true;

    renderScreen();

    // Unseen for its first 300 ms (useSkeletonReveal), so a fast answer shows nothing.
    expect(
      screen.getByTestId('donation-impact-loading', { includeHiddenElements: true }),
    ).toHaveStyle({ opacity: 0 });
    expect(screen.queryByText(en.donations.loadFailed)).toBeNull();
  });

  it('shows an error, not an endless spinner, when the request fails', () => {
    mockState.isError = true;

    renderScreen();

    expect(screen.getByText(en.donations.loadFailed)).toBeTruthy();
    expect(
      screen.queryByTestId('donation-impact-loading', { includeHiddenElements: true }),
    ).toBeNull();
  });

  // The API answers null only before the first donation ever (a read never creates one).
  it('says no donation has come in yet, not an endless skeleton, when the API has no pool', () => {
    mockState.data = null;

    renderScreen();

    expect(screen.getByText(en.donations.noPoolTitle)).toBeTruthy();
    expect(screen.getByText(en.donations.noPoolBody)).toBeTruthy();
    expect(
      screen.queryByTestId('donation-impact-loading', { includeHiddenElements: true }),
    ).toBeNull();
    expect(screen.queryByText(en.donations.loadFailed)).toBeNull();
  });

  it('a running pool: its goal carries the "Active" pill and the cause is the current campaign', () => {
    mockState.data = pool('active');

    renderScreen();

    expect(screen.getAllByText(en.donations.active)).toHaveLength(1);
    expect(screen.getByText(en.donations.currentCampaign)).toBeTruthy();
    expect(screen.queryByText(en.donations.goalReached)).toBeNull();
  });

  /*
   * The pool never ends (owner, 2026-11-18): only a pool stored before the
   * endless rounds can still be season_complete, and the next donation
   * continues it. Until then it is not shown as running today.
   */
  it('a completed round (legacy season_complete): no "Active" pill, its goal reads as reached', () => {
    mockState.data = pool('season_complete');

    renderScreen();

    expect(screen.queryByText(en.donations.active)).toBeNull();
    expect(screen.queryByText(en.donations.currentCampaign)).toBeNull();
    expect(screen.getByText(en.donations.goalReached)).toBeTruthy();
    expect(screen.getByText('Medicine for elderly people')).toBeTruthy();
  });

  it('retries the request from the error state', () => {
    mockState.isError = true;

    renderScreen();
    fireEvent.press(screen.getByText(en.common.retry));

    expect(mockState.refetch).toHaveBeenCalledTimes(1);
  });

  it('puts the goal choice first, above the stats, when gifts wait', async () => {
    resetDonationsServer(WAITING);
    mockState.data = pool('active');

    renderScreen();

    const choice = await screen.findByTestId('goal-choice');
    expect(within(choice).getAllByRole('radio')).toHaveLength(5);
    // First on the screen: before the hero's title.
    const texts = screen.getAllByText(/./u).map(node => node.props['children'] as unknown);
    expect(texts.indexOf(en.donations.choice.title)).toBeLessThan(
      texts.indexOf(en.donations.togetherWeGive),
    );
  });

  it('offers the choice in the error state too: it needs only the waiting gifts', async () => {
    resetDonationsServer(WAITING);
    mockState.isError = true;

    renderScreen();

    expect(await screen.findByTestId('goal-choice')).toBeTruthy();
    expect(screen.getByText(en.donations.loadFailed)).toBeTruthy();
  });

  it('shows no choice when nothing waits', async () => {
    mockState.data = pool('active');

    renderScreen();

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.queryByTestId('goal-choice')).toBeNull();
  });
});
