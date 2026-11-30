/**
 * DonationImpactScreen - the states before there is data.
 *
 * A failed stats request used to fall into the loading branch (`!stats` is true
 * on error too) and spin forever with no way out. It now shows an error with a
 * retry, and the loading state stays for the real wait.
 */

import { fireEvent, render, screen } from '@testing-library/react-native';
import React from 'react';

import en from '../../../../i18n/locales/en.json';
import { ThemeProvider } from '../../../../design-system/providers';
import { DonationImpactScreen } from '../DonationImpactScreen';

const mockState: {
  data: unknown;
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
} = { data: undefined, isLoading: false, isError: false, refetch: jest.fn() };

jest.mock('../../hooks/useDonations', () => ({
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

const renderScreen = () =>
  render(
    <ThemeProvider>
      <DonationImpactScreen />
    </ThemeProvider>,
  );

describe('DonationImpactScreen states', () => {
  beforeEach(() => {
    mockState.data = undefined;
    mockState.isLoading = false;
    mockState.isError = false;
    mockState.refetch = jest.fn().mockResolvedValue(undefined);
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
});
