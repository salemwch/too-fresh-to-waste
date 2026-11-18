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

  // The API answers null when no pool exists (a read never creates one).
  it('says no season is running, not an endless skeleton, when the API has no pool', () => {
    mockState.data = null;

    renderScreen();

    expect(screen.getByText(en.donations.noSeasonTitle)).toBeTruthy();
    expect(screen.getByText(en.donations.noSeasonBody)).toBeTruthy();
    expect(
      screen.queryByTestId('donation-impact-loading', { includeHiddenElements: true }),
    ).toBeNull();
    expect(screen.queryByText(en.donations.loadFailed)).toBeNull();
  });

  it('retries the request from the error state', () => {
    mockState.isError = true;

    renderScreen();
    fireEvent.press(screen.getByText(en.common.retry));

    expect(mockState.refetch).toHaveBeenCalledTimes(1);
  });
});
