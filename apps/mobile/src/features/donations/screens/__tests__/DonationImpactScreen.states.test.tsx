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
 *
 * Five goals are open at once (owner, 2026-12-11): the screen draws them as
 * equal cards from `goals[]`, never one "Active" goal from the legacy
 * single-pool fields.
 */

import { DonationGoalCategory } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react-native';
import React from 'react';
import { StyleSheet } from 'react-native';

import i18n from '@/i18n';
import ar from '@/i18n/locales/ar.json';
import { donationStats, FIVE_GOALS } from '@/test-utils/donationStatsFixture';
import { fakeDonationsServer, resetDonationsServer } from '@/test-utils/fakeDonationsApi';

import en from '../../../../i18n/locales/en.json';
import { GOAL_CATEGORIES } from '../../constants/goalCategories';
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

const pool = () => donationStats();

/** The rendered width of a goal's bar, as the style the screen sets. */
const barWidthOf = (category: DonationGoalCategory): unknown =>
  (
    StyleSheet.flatten(screen.getByTestId(`goal-bar-${category}`).props['style']) as {
      width?: unknown;
    }
  ).width;

const cardOrder = () =>
  screen.getAllByTestId(/^goal-card-/u).map(card => card.props['testID'] as string);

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

  afterEach(async () => {
    queryClient.clear();
    await i18n.changeLanguage('en');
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

  it('draws the five goals as equal cards, in sequence order, each with its own figures', () => {
    mockState.data = pool();

    renderScreen();

    expect(cardOrder()).toEqual(GOAL_CATEGORIES.map(category => `goal-card-${category}`));
    // Each card reads its own entry of goals[]: money, items and round.
    const tshirts = within(screen.getByTestId('goal-card-TSHIRTS'));
    expect(tshirts.getByText(en.donations.categories.TSHIRTS)).toBeTruthy();
    expect(tshirts.getByText('120.00 TND of 400.00 TND')).toBeTruthy();
    expect(tshirts.getByText('12 of 40 funded')).toBeTruthy();
    expect(tshirts.getByText('Round 2')).toBeTruthy();
    expect(tshirts.getByText(en.donations.goalRoundsCompleted_one)).toBeTruthy();
    const medicine = within(screen.getByTestId('goal-card-MEDICINE'));
    expect(medicine.getByText('250.00 TND of 500.00 TND')).toBeTruthy();
    expect(medicine.getByText('10 of 20 funded')).toBeTruthy();
    expect(medicine.getByText('Round 1')).toBeTruthy();
    expect(medicine.queryByText(/^Reached/u)).toBeNull();
    expect(barWidthOf(DonationGoalCategory.TSHIRTS)).toBe('30%');
    expect(barWidthOf(DonationGoalCategory.MEDICINE)).toBe('50%');
  });

  it('marks no goal as "the" goal and shows nothing of the legacy single pool', () => {
    mockState.data = pool();

    renderScreen();

    // The hero: the all-time totals, not the AUTO goal's pool.
    expect(screen.getByText('815.30')).toBeTruthy();
    expect(screen.getByText('42')).toBeTruthy();
    expect(screen.queryByText('987.65')).toBeNull();
    expect(screen.queryByText('99')).toBeNull();
    expect(screen.queryByText('Legacy single-pool cause')).toBeNull();
    expect(screen.queryByText('Active')).toBeNull();
    // Every card has the same style: none is set apart.
    const looks = screen
      .getAllByTestId(/^goal-card-/u)
      .map(card => JSON.stringify(StyleSheet.flatten(card.props['style'])));
    expect(new Set(looks).size).toBe(1);
  });

  it('a goal left out of the answer shows its name and no figures, never zeros', () => {
    mockState.data = donationStats({
      goals: FIVE_GOALS.filter(goal => goal.category !== DonationGoalCategory.PANTS),
    });

    renderScreen();

    const pants = within(screen.getByTestId('goal-card-PANTS'));
    expect(pants.getByText(en.donations.categories.PANTS)).toBeTruthy();
    expect(pants.getByText(en.donations.goalNoFigures)).toBeTruthy();
    expect(pants.queryByText(/TND/u)).toBeNull();
    expect(pants.queryByText(/funded/u)).toBeNull();
    expect(pants.queryByText(/Round/u)).toBeNull();
    expect(screen.queryByTestId('goal-bar-PANTS')).toBeNull();
    // The others keep their figures.
    expect(screen.getAllByText(/funded$/u)).toHaveLength(4);
  });

  it('a malformed goals answer shows the five names without figures', () => {
    mockState.data = donationStats({ goals: undefined as never });

    renderScreen();

    expect(screen.getAllByText(en.donations.goalNoFigures)).toHaveLength(5);
    expect(screen.queryAllByTestId(/^goal-bar-/u)).toHaveLength(0);
  });

  it('a goal with a few millimes draws a visible sliver; a goal with none draws nothing', () => {
    mockState.data = pool();

    renderScreen();

    // SHOES: 0.30 TND of 800 (0.04%) - a bar under one pixel would read as empty.
    expect(barWidthOf(DonationGoalCategory.SHOES)).toBe('1.5%');
    expect(barWidthOf(DonationGoalCategory.CHILDREN_STUDIES)).toBe('0%');
  });

  it('says the money still waiting for its goal, and nothing when none waits', () => {
    mockState.data = donationStats({ pendingAmount: 3.5 });
    renderScreen();
    expect(screen.getByTestId('donation-impact-waiting')).toHaveTextContent(
      '3.50 TND waiting for its goal',
    );
    screen.unmount();

    mockState.data = pool();
    renderScreen();
    expect(screen.queryByTestId('donation-impact-waiting')).toBeNull();
  });

  it('reads in Arabic: the goals in sequence order, every figure in Arabic copy', async () => {
    await i18n.changeLanguage('ar');
    mockState.data = pool();

    renderScreen();

    expect(screen.getByText(ar.donations.goalsTitle)).toBeTruthy();
    expect(cardOrder()).toEqual(GOAL_CATEGORIES.map(category => `goal-card-${category}`));
    const tshirts = within(screen.getByTestId('goal-card-TSHIRTS'));
    expect(tshirts.getByText(ar.donations.categories.TSHIRTS)).toBeTruthy();
    // Money as every consumer price and push prints it: the API's currency, in every locale.
    expect(tshirts.getByText('120.00 TND من 400.00 TND')).toBeTruthy();
    expect(tshirts.getByText('تم تمويل 12 من 40')).toBeTruthy();
    expect(tshirts.getByText('الجولة 2')).toBeTruthy();
    expect(tshirts.getByText(ar.donations.goalRoundsCompleted_one)).toBeTruthy();
    // No English copy left on the screen.
    expect(screen.queryByText(/funded|Round| of /u)).toBeNull();
  });

  it('retries the request from the error state', () => {
    mockState.isError = true;

    renderScreen();
    fireEvent.press(screen.getByText(en.common.retry));

    expect(mockState.refetch).toHaveBeenCalledTimes(1);
  });

  it('puts the goal choice first, above the stats, when gifts wait', async () => {
    resetDonationsServer(WAITING);
    mockState.data = pool();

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
    mockState.data = pool();

    renderScreen();

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.queryByTestId('goal-choice')).toBeNull();
  });
});
