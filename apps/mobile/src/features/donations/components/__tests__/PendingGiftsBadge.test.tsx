/**
 * PendingGiftsBadge - the red number on the Profile tab.
 *
 * Real hooks, `donationsApi` and query client; only the HTTP routes are
 * faked. It counts the waiting gifts, and in every other case (none, still
 * loading, failed, not a consumer) it draws the fallback instead: the live
 * vote dot, so the number wins when both apply.
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, render, screen, waitFor } from '@testing-library/react-native';
import React from 'react';
import { View } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import { fakeDonationsServer, resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import { PendingGiftsBadge } from '../PendingGiftsBadge';

jest.mock('@/services/apiClient', () => ({
  ...jest.requireActual<Record<string, unknown>>('@/services/apiClient'),
  apiClient: jest.requireActual<{ fakeApiClient: unknown }>('@/test-utils/fakeDonationsApi')
    .fakeApiClient,
}));

let mockRole: string | undefined = 'consumer';
jest.mock('@/hooks/redux', () => ({
  useAppDispatch: () => jest.fn(),
  useAppSelector: (fn: (s: unknown) => unknown) => fn({ auth: { user: { role: mockRole } } }),
}));

const waiting = (count: number) => ({
  count,
  amount: 0.07 * count,
  currency: 'TND',
  earliestDeadline: '2026-12-12T10:00:00.000Z',
  autoGoalCategory: 'TSHIRTS' as const,
});

let queryClient: QueryClient;
const VOTE_DOT = <View testID='vote-dot' />;

const renderBadge = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme='light'>
        <PendingGiftsBadge fallback={VOTE_DOT} />
      </ThemeProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  mockRole = 'consumer';
  resetDonationsServer(waiting(1));
  queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  queryClient.clear();
  await i18n.changeLanguage('en');
});

describe('PendingGiftsBadge', () => {
  it('shows how many gifts wait, named for a screen reader, instead of the vote dot', async () => {
    resetDonationsServer(waiting(3));
    renderBadge();

    const badge = await screen.findByTestId('pending-gifts-badge');
    expect(badge).toHaveTextContent('3');
    expect(badge.props['accessibilityLabel']).toBe('3 gifts waiting for your choice');
    expect(screen.queryByTestId('vote-dot')).toBeNull();
  });

  it('one gift reads in the singular', async () => {
    renderBadge();

    const badge = await screen.findByTestId('pending-gifts-badge');
    expect(badge.props['accessibilityLabel']).toBe('1 gift waiting for your choice');
  });

  it('caps the number at 99+', async () => {
    resetDonationsServer(waiting(120));
    renderBadge();

    expect(await screen.findByTestId('pending-gifts-badge')).toHaveTextContent('99+');
  });

  it('draws the fallback when nothing waits', async () => {
    resetDonationsServer(waiting(0));
    renderBadge();

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.queryByTestId('pending-gifts-badge')).toBeNull();
    expect(screen.getByTestId('vote-dot')).toBeTruthy();
  });

  it('draws no number while the request is in flight', () => {
    fakeDonationsServer.pending = null;
    renderBadge();

    expect(screen.queryByTestId('pending-gifts-badge')).toBeNull();
    expect(screen.getByTestId('vote-dot')).toBeTruthy();
  });

  it('draws no number when the request fails', async () => {
    fakeDonationsServer.pendingFailure = 500;
    renderBadge();

    await waitFor(() =>
      expect(queryClient.getQueryState(['donations', 'me', 'pending'])?.status).toBe('error'),
    );
    expect(screen.queryByTestId('pending-gifts-badge')).toBeNull();
    expect(screen.getByTestId('vote-dot')).toBeTruthy();
  });

  it('asks nothing for a role that has no gifts', async () => {
    mockRole = 'merchant';
    renderBadge();

    await act(async () => {
      await Promise.resolve();
    });
    expect(fakeDonationsServer.pendingReads).toBe(0);
    expect(screen.queryByTestId('pending-gifts-badge')).toBeNull();
  });

  it('names the count in Arabic, with its plural form', async () => {
    await i18n.changeLanguage('ar');
    resetDonationsServer(waiting(2));
    renderBadge();

    const badge = await screen.findByTestId('pending-gifts-badge');
    expect(badge.props['accessibilityLabel']).toBe(ar.donations.choice.badgeA11y_two);
  });
});
