/**
 * GoalChoice - the customer chooses where every waiting gift goes.
 *
 * Runs the real hooks, `donationsApi` and query client; only the HTTP routes
 * are faked (`fakeDonationsApi`, the backend's answers), and the signed-in
 * role is read from a stubbed store (react-redux is ESM and does not load in
 * Jest).
 *
 * - nothing waits: nothing renders (a non-consumer is never asked);
 * - the five goals, the amount, the deadline and the final line;
 * - confirm sends the selected goal, and the thank-you replaces the choice
 *   while the Profile number goes;
 * - a 409 (already given) and a network failure say so in the user's
 *   language and keep the goal selected;
 * - Arabic: the copy and the goal names in Arabic, the rows mirrored by the
 *   layout engine (row direction, never a hand-placed side).
 */

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react-native';
import i18next from 'i18next';
import React from 'react';
import { StyleSheet } from 'react-native';

import { ThemeProvider } from '@/design-system/providers';
import i18n from '@/i18n';
import { setAppDirection } from '@/i18n/direction';
import ar from '@/i18n/locales/ar.json';
import en from '@/i18n/locales/en.json';
import {
  fakeDonationsServer,
  holdNextChoice,
  resetDonationsServer,
} from '@/test-utils/fakeDonationsApi';

import { GoalChoice } from '../GoalChoice';
import { PendingGiftsBadge } from '../PendingGiftsBadge';

import type { PendingDonations } from '../../services/donationsApi';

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

const choice = en.donations.choice;
const HOUR = 60 * 60 * 1000;
const NOW = Date.parse('2026-12-11T10:00:00.000Z');

/** Two gifts waiting, the first deadline 5 h away (4 h 20 min, rounded up). */
const WAITING: PendingDonations = {
  count: 2,
  amount: 0.14,
  currency: 'TND',
  earliestDeadline: new Date(NOW + 4 * HOUR + 20 * 60 * 1000).toISOString(),
  autoGoalCategory: 'PANTS',
};

let queryClient: QueryClient;

const renderChoice = (withBadge = false) =>
  render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider defaultTheme='light'>
        {withBadge ? <PendingGiftsBadge /> : null}
        <GoalChoice />
      </ThemeProvider>
    </QueryClientProvider>,
  );

beforeEach(() => {
  jest.spyOn(Date, 'now').mockReturnValue(NOW);
  mockRole = 'consumer';
  resetDonationsServer(WAITING);
  queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
});

afterEach(async () => {
  queryClient.clear();
  jest.restoreAllMocks();
  setAppDirection('ltr');
  await i18n.changeLanguage('en');
});

describe('GoalChoice: what it shows', () => {
  it('renders nothing while nothing waits', async () => {
    resetDonationsServer();
    renderChoice();

    await waitFor(() => expect(fakeDonationsServer.pendingReads).toBe(1));
    expect(screen.queryByTestId('goal-choice')).toBeNull();
  });

  it('asks nothing of a non-consumer: no request, nothing rendered', async () => {
    mockRole = 'merchant';
    renderChoice();

    await act(async () => {
      await Promise.resolve();
    });
    expect(fakeDonationsServer.pendingReads).toBe(0);
    expect(screen.queryByTestId('goal-choice')).toBeNull();
  });

  it('shows the amount, the five goals, the deadline and that it is final', async () => {
    renderChoice();

    expect(await screen.findByText(choice.title)).toBeTruthy();
    expect(
      screen.getByText(i18next.t('donations.choice.waiting', { amount: '0.14 TND' })),
    ).toBeTruthy();
    expect(screen.getAllByRole('radio')).toHaveLength(5);
    for (const name of Object.values(en.donations.categories)) {
      expect(screen.getByRole('radio', { name })).toBeTruthy();
    }
    expect(screen.getByTestId('goal-choice-deadline')).toHaveTextContent(
      'If you do not choose within 5 hours, it goes to Trousers.',
    );
    expect(screen.getByText(choice.final)).toBeTruthy();
    // Nothing selected yet: the button asks for a goal and cannot send.
    expect(screen.getByTestId('goal-choice-confirm')).toHaveTextContent(choice.pickGoal);
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));
    expect(fakeDonationsServer.choices).toEqual([]);
  });

  it('says the time is up once the deadline has passed and the sweep has not run', async () => {
    resetDonationsServer({ ...WAITING, earliestDeadline: new Date(NOW - 60_000).toISOString() });
    renderChoice();

    expect(await screen.findByTestId('goal-choice-deadline')).toHaveTextContent(
      'Time is up: unless you choose now, it goes to Trousers.',
    );
  });

  it('reads the server again when it mounts, even with a fresh count cached', async () => {
    queryClient.setQueryData(['donations', 'me', 'pending'], { ...WAITING, count: 0 });
    renderChoice();

    expect(await screen.findByText(choice.title)).toBeTruthy();
    expect(fakeDonationsServer.pendingReads).toBe(1);
  });
});

describe('GoalChoice: sending the choice', () => {
  it('sends the selected goal, names it on the button, then thanks and clears the badge', async () => {
    renderChoice(true);
    expect(await screen.findByTestId('pending-gifts-badge')).toHaveTextContent('2');

    fireEvent.press(screen.getByRole('radio', { name: 'Shoes' }));
    expect(screen.getByRole('radio', { name: 'Shoes' })).toBeChecked();
    expect(screen.getByTestId('goal-choice-confirm')).toHaveTextContent('Send 0.14 TND to Shoes');

    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(
      await screen.findByText(
        i18next.t('donations.choice.sent', { amount: '0.14 TND', goal: 'Shoes' }),
      ),
    ).toBeTruthy();
    expect(fakeDonationsServer.choices).toEqual(['SHOES']);
    expect(screen.queryByTestId('pending-gifts-badge')).toBeNull();
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
  });

  it('the goals and the button are locked while the choice is on its way', async () => {
    const release = holdNextChoice();
    renderChoice();
    fireEvent.press(await screen.findByRole('radio', { name: 'Medicine' }));
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    await waitFor(() => expect(screen.getByRole('radio', { name: 'Shoes' })).toBeDisabled());
    fireEvent.press(screen.getByRole('radio', { name: 'Shoes' }));
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));
    expect(fakeDonationsServer.choices).toEqual(['MEDICINE']);

    await act(async () => {
      release();
    });
    expect(await screen.findByTestId('goal-choice-sent')).toBeTruthy();
  });

  it('a 409 says the gift already has its goal, and the choice and badge go once pending is read again', async () => {
    fakeDonationsServer.choiceFailure = { status: 409, code: 'DONATION_NOTHING_PENDING' };
    renderChoice(true);
    fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    // The server already gave them their goal (another phone, or the 24 h rule).
    fakeDonationsServer.pending = { ...WAITING, count: 0, amount: 0, earliestDeadline: null };

    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(await screen.findByText(choice.errorAlreadyGiven)).toBeTruthy();
    // Pending was read again: nothing waits, so the badge and the goals go,
    // and the message stays.
    await waitFor(() => expect(screen.queryByTestId('pending-gifts-badge')).not.toBeOnTheScreen());
    expect(screen.queryAllByRole('radio')).toHaveLength(0);
    expect(screen.getByText(choice.errorAlreadyGiven)).toBeTruthy();
  });

  it('a 409 seen before the read again keeps the chosen goal selected', async () => {
    fakeDonationsServer.choiceFailure = { status: 409, code: 'DONATION_NOTHING_PENDING' };
    renderChoice();
    fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    // The read after the 409 never answers: the choice is still on screen.
    fakeDonationsServer.pending = null;

    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(await screen.findByTestId('goal-choice-error')).toHaveTextContent(
      choice.errorAlreadyGiven,
    );
    expect(screen.getByRole('radio', { name: 'Shoes' })).toBeChecked();
  });

  it('a network failure says so, keeps the goal selected, and the same goal can be sent again', async () => {
    fakeDonationsServer.choiceFailure = 'network';
    renderChoice(true);
    fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(await screen.findByTestId('goal-choice-error')).toHaveTextContent(choice.errorNetwork);
    expect(screen.getByRole('radio', { name: 'Shoes' })).toBeChecked();
    expect(screen.getByTestId('goal-choice-confirm')).toHaveTextContent('Send 0.14 TND to Shoes');
    // Nothing moved: the badge still counts the gifts.
    expect(screen.getByTestId('pending-gifts-badge')).toHaveTextContent('2');

    fireEvent.press(screen.getByTestId('goal-choice-confirm'));
    expect(await screen.findByTestId('goal-choice-sent')).toBeTruthy();
    expect(fakeDonationsServer.choices).toEqual(['SHOES', 'SHOES']);
  });

  it('any other refusal says the choice could not be sent', async () => {
    fakeDonationsServer.choiceFailure = { status: 500, code: undefined };
    renderChoice();
    fireEvent.press(await screen.findByRole('radio', { name: 'Shoes' }));
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(await screen.findByTestId('goal-choice-error')).toHaveTextContent(choice.errorGeneric);
    expect(screen.getByRole('radio', { name: 'Shoes' })).toBeChecked();
  });
});

describe('GoalChoice in Arabic (RTL)', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('ar');
    setAppDirection('rtl');
  });

  it('speaks Arabic, names the goals in Arabic, and lays its rows out by row direction', async () => {
    renderChoice();

    expect(await screen.findByText(ar.donations.choice.title)).toBeTruthy();
    expect(screen.getByText(ar.donations.choice.final)).toBeTruthy();
    expect(screen.getByTestId('goal-choice-deadline')).toHaveTextContent(
      'إن لم تختر خلال 5 ساعات، يذهب إلى سراويل.',
    );
    const shoes = screen.getByRole('radio', { name: ar.donations.categories.SHOES });
    // `row`, mirrored by the layout engine; no left/right placed by hand.
    const style = StyleSheet.flatten(shoes.props['style'] as never) as Record<string, unknown>;
    expect(style['flexDirection']).toBe('row');
    expect(style).not.toHaveProperty('left');
    expect(style).not.toHaveProperty('right');

    fireEvent.press(shoes);
    expect(screen.getByTestId('goal-choice-confirm')).toHaveTextContent(
      `أرسل 0.14 TND إلى ${ar.donations.categories.SHOES}`,
    );
  });

  it('says a network failure in Arabic', async () => {
    fakeDonationsServer.choiceFailure = 'network';
    renderChoice();
    fireEvent.press(await screen.findByRole('radio', { name: ar.donations.categories.SHOES }));
    fireEvent.press(screen.getByTestId('goal-choice-confirm'));

    expect(await screen.findByTestId('goal-choice-error')).toHaveTextContent(
      ar.donations.choice.errorNetwork,
    );
  });
});
