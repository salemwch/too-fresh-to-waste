/**
 * DonationImpactCard - the Profile card says when gifts wait for their goal:
 * how much, and how long is left before the sequence rule chooses. Its tap
 * opens DonationImpact, where the choice is.
 *
 * Real hooks, `donationsApi` and query client; only the HTTP routes are faked.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import { donationStats } from '@/test-utils/donationStatsFixture';
import { fakeDonationsServer, resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import { DonationImpactCard } from '../DonationImpactCard';

jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/services/apiClient'),
  apiClient: jest.requireActual<{ fakeApiClient: unknown }>('@/test-utils/fakeDonationsApi')
    .fakeApiClient,
}));

jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: 'consumer' } } }),
}));

const NOW = Date.parse('2026-12-11T10:00:00.000Z');
const HOUR = 60 * 60 * 1000;

let queryClient: QueryClient;

const renderCard = (onPress = jest.fn()) => {
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme='light'>
        <DonationImpactCard onPress={onPress} />
      </ThemeProvider>
    </QueryClientProvider>,
  );
  return onPress;
};

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  resetDonationsServer({
    count: 1,
    amount: 0.14,
    currency: 'TND',
    earliestDeadline: new Date(NOW + 23 * HOUR + 1).toISOString(),
    autoGoalCategory: 'TSHIRTS',
  });
  // The stats are not this test's subject: they never answer.
  fakeDonationsServer.otherGet = () => new Promise(() => undefined);
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  queryClient.clear();
  jest.restoreAllMocks();
  await i18n.changeLanguage('en');
});

describe('DonationImpactCard notice', () => {
  it('says how much waits and the hours left, and the tap opens DonationImpact', async () => {
    const onPress = renderCard();

    const notice = await screen.findByTestId('donation-card-notice');
    expect(notice).toHaveTextContent('0.14 TND waiting for your choice, 24 h left');
    const card = screen.getByRole('button');
    expect(card.props['accessibilityLabel']).toContain(
      '0.14 TND waiting for your choice, 24 h left',
    );

    fireEvent.press(card);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  it('drops the hours once the deadline has passed', async () => {
    resetDonationsServer({
      count: 2,
      amount: 0.3,
      currency: 'TND',
      earliestDeadline: new Date(NOW - HOUR).toISOString(),
      autoGoalCategory: 'TSHIRTS',
    });
    fakeDonationsServer.otherGet = () => new Promise(() => undefined);
    renderCard();

    expect(await screen.findByTestId('donation-card-notice')).toHaveTextContent(
      '0.30 TND waiting for your choice',
    );
  });

  it('shows no notice when nothing waits', async () => {
    resetDonationsServer();
    fakeDonationsServer.otherGet = () => new Promise(() => undefined);
    renderCard();

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.queryByTestId('donation-card-notice')).toBeNull();
  });

  it('says it in Arabic', async () => {
    await i18n.changeLanguage('ar');
    renderCard();

    // 24 h is the "many" form in Arabic.
    expect(await screen.findByTestId('donation-card-notice')).toHaveTextContent(
      ar.donations.choice.cardNotice_many
        .replace('{{amount}}', '0.14 TND')
        .replace('{{count}}', '24'),
    );
  });
});

describe('DonationImpactCard hearts', () => {
  // Five goals open at once: everyone who gave to any goal, all time, not the
  // contributors of the one pool the legacy fields describe.
  it('counts everyone who ever gave, from the all-time total', async () => {
    fakeDonationsServer.otherGet = url =>
      url.endsWith('/donations/stats')
        ? Promise.resolve({ data: { status: 200, message: 'ok', data: donationStats() } })
        : new Promise(() => undefined);
    renderCard();

    expect(
      await screen.findByText(en.donations.heartsJoined_other.replace('{{count}}', '42')),
    ).toBeTruthy();
    expect(screen.queryByText(/99/u)).toBeNull();
  });
});
