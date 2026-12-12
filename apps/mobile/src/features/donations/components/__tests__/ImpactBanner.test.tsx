/**
 * ImpactBanner (Home) - five goals are open at once (owner, 2026-12-11), so
 * the banner says everyone's gifts to all of them: the all-time totals of
 * `GET /donations/stats`, never the single-pool fields of the one goal an
 * unchosen gift would go to.
 *
 * The stats hook is stubbed: the banner's states are this test's subject.
 */

import { render, screen } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { donationStats } from '@/test-utils/donationStatsFixture';

import { ImpactBanner } from '../ImpactBanner';

const mockState: { data: unknown; isLoading: boolean; isError: boolean } = {
  data: undefined,
  isLoading: false,
  isError: false,
};

jest.mock('../../hooks/useDonations', () => ({
  useDonationStats: () => mockState,
}));

const renderBanner = () =>
  render(
    <ThemeProvider defaultTheme='light'>
      <ImpactBanner />
    </ThemeProvider>,
  );

beforeEach(() => {
  mockState.data = donationStats();
  mockState.isLoading = false;
  mockState.isError = false;
});

afterEach(async () => {
  await i18n.changeLanguage('en');
});

describe('ImpactBanner', () => {
  it('says everyone has given to the five goals, from the all-time totals', () => {
    renderBanner();

    expect(screen.getByText('815.30 TND')).toBeTruthy();
    expect(screen.getByText(/for 5 goals/u)).toBeTruthy();
    expect(screen.getByText('42 contributors')).toBeTruthy();
  });

  it('shows nothing of the AUTO goal pool the legacy fields describe', () => {
    renderBanner();

    expect(screen.queryByText(/987\.65/u)).toBeNull();
    expect(screen.queryByText(/99 contributors/u)).toBeNull();
    expect(screen.queryByText(/raised/u)).toBeNull();
  });

  it('counts one contributor in the singular', () => {
    mockState.data = donationStats({ totalContributors: 1 });

    renderBanner();

    expect(screen.getByText(en.home.contributorCount_one.replace('{{count}}', '1'))).toBeTruthy();
  });

  it('reads in Arabic, with the plural forms of five goals and of the contributors', async () => {
    await i18n.changeLanguage('ar');

    renderBanner();

    expect(screen.getByText(`815.30 TND`)).toBeTruthy();
    // 5 is "few" in Arabic; 42 is "many".
    expect(
      screen.getByText(new RegExp(ar.home.forGoals_few.replace('{{count}}', '5'), 'u')),
    ).toBeTruthy();
    expect(screen.getByText(ar.home.contributorCount_many.replace('{{count}}', '42'))).toBeTruthy();
  });

  it('holds the skeleton while the stats load', () => {
    mockState.data = undefined;
    mockState.isLoading = true;

    renderBanner();

    expect(
      screen.getByTestId('skeleton-impact-banner', { includeHiddenElements: true }),
    ).toBeTruthy();
    expect(screen.queryByTestId('impact-banner-card')).toBeNull();
  });

  it('draws nothing on a failed request or before the first donation ever', () => {
    mockState.isError = true;
    renderBanner();
    expect(screen.toJSON()).toBeNull();
    screen.unmount();

    mockState.isError = false;
    mockState.data = null;
    renderBanner();
    expect(screen.toJSON()).toBeNull();
  });
});
