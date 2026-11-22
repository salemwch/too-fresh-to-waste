import { CycleStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { toast } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { votingAdminService } from '@/services/voting.service';

import { CycleTable } from '../CycleTable';
import { VotingDashboard } from '../VotingDashboard';

import type { CycleStatsData, VotingCycleRow } from '@/types/voting';

/**
 * The live season on the admin pages, as the half-year seasons run it.
 *
 * Voting opens at the season's bag target and stays open until the season
 * ends, so the dashboard says until which day (the last day in Tunis, the
 * stored end being the next season's first midnight), not a ballot window.
 * One person one vote: results rank by voters, a tie goes to the prize listed
 * first, and the copy speaks of votes, never points.
 *
 * Auto mode is a switch on each season, in every status: it answers at once,
 * saves `{ autoNextSeason }`, and a refused save puts the switch back and says
 * so in the page's language.
 */

jest.mock('@/services/voting.service', () => ({
  votingAdminService: { getCycleStats: jest.fn(), updateCycle: jest.fn() },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const service = votingAdminService as jest.Mocked<typeof votingAdminService>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** 1 January - 30 June 2027, midnight to midnight in Tunis. */
const H1_2027 = { start: '2026-12-31T23:00:00.000Z', end: '2027-06-30T23:00:00.000Z' };

const cycle = (over: Partial<VotingCycleRow> = {}): VotingCycleRow => ({
  _id: 'c1',
  name: 'Summer 2027',
  status: CycleStatus.BALLOT_OPEN,
  cycleNumber: 5,
  cycleStartDate: H1_2027.start,
  cycleEndDate: H1_2027.end,
  seasonBagTarget: 30000,
  seasonBagProgress: 30000,
  minimumBags: 18,
  recipientCount: 3,
  discountPercent: 10,
  autoNextSeason: true,
  prizes: [
    { _id: 'p1', name: 'Scooter', description: 'A', category: 'ELECTRIC_SCOOTER', value: '1' },
    { _id: 'p2', name: 'Phone', description: 'B', category: 'PHONE', value: '2' },
    { _id: 'p3', name: 'Hotel', description: 'C', category: 'HOTEL_STAY', value: '3' },
  ],
  winner: null,
  ballotOpensAt: '2027-03-10T09:00:00.000Z',
  ballotClosesAt: H1_2027.end,
  snapshotReady: true,
  createdAt: '2026-12-01T00:00:00.000Z',
  ...over,
});

const stats = (results: CycleStatsData['results']) =>
  ({
    data: {
      data: {
        results,
        totalVoters: results.reduce((sum, r) => sum + r.voterCount, 0),
        totalEligible: 40,
        participationRate: 0.1,
      },
    },
  }) as unknown as Awaited<ReturnType<typeof votingAdminService.getCycleStats>>;

const result = (prizeId: string, name: string, votes: number) => ({
  prizeId,
  name,
  totalWeightedVotes: votes,
  voterCount: votes,
});

const newClient = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });

function renderDashboard(row: VotingCycleRow, locale: Locale = 'en') {
  return render(
    <QueryClientProvider client={newClient()}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]}>
        <VotingDashboard cycle={row} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  service.getCycleStats.mockResolvedValue(stats([]));
});

describe('VotingDashboard - voting runs until the season ends', () => {
  it.each<[Locale, string]>([
    ['en', 'Voting open until June 30, 2027'],
    ['fr', 'Vote ouvert jusqu’au 30 juin 2027'],
  ])('says voting is open until the last day, in %s', (locale, copy) => {
    renderDashboard(cycle(), locale);

    expect(screen.getByText(copy)).toBeInTheDocument();
  });

  it('says it in Arabic too', () => {
    renderDashboard(cycle(), 'ar');

    const date = new Intl.DateTimeFormat('ar', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
      timeZone: 'Africa/Tunis',
    }).format(new Date('2027-06-30T12:00:00.000Z'));
    expect(
      screen.getByText(ar.adminVoting.live.votingOpenUntil.replace('{date}', date)),
    ).toBeInTheDocument();
  });

  it('tells an active season that voting opens at the goal and runs to the season end', () => {
    renderDashboard(cycle({ status: CycleStatus.ACTIVE, ballotOpensAt: null }));

    expect(
      screen.getByText(en.adminVoting.live.votingOpensAtGoal.replace('{date}', 'June 30, 2027')),
    ).toBeInTheDocument();
    expect(screen.queryByText(/^Voting open until/)).not.toBeInTheDocument();
  });

  it('names the season by its first and last day in Tunis', () => {
    renderDashboard(cycle());

    expect(screen.getByText('Season: Jan 1 - Jun 30, 2027')).toBeInTheDocument();
  });
});

describe('VotingDashboard - one person, one vote', () => {
  it('ranks by votes, a tie going to the prize listed first, and counts votes', async () => {
    service.getCycleStats.mockResolvedValue(
      stats([result('p3', 'Hotel', 2), result('p2', 'Phone', 5), result('p1', 'Scooter', 2)]),
    );

    renderDashboard(cycle());

    const rows = await screen.findAllByText(/^\d+ votes?$/);
    expect(rows.map(row => row.textContent)).toEqual(['5 votes', '2 votes', '2 votes']);
    const names = rows.map(row => row.previousElementSibling?.textContent);
    expect(names).toEqual([`${en.adminVoting.live.leading}Phone`, 'Scooter', 'Hotel']);
    expect(screen.queryByText(/pts|weighted|points/i)).not.toBeInTheDocument();
  });

  it('leads with the first prize when nobody has voted for any', async () => {
    service.getCycleStats.mockResolvedValue(
      stats([result('p2', 'Phone', 0), result('p1', 'Scooter', 0)]),
    );

    renderDashboard(cycle());

    const leading = await screen.findByText(en.adminVoting.live.leading);
    expect(leading.parentElement).toHaveTextContent('Scooter');
  });

  it('says one vote in the singular', async () => {
    service.getCycleStats.mockResolvedValue(stats([result('p1', 'Scooter', 1)]));

    renderDashboard(cycle());

    expect(await screen.findByText('1 vote')).toBeInTheDocument();
  });

  it("states the winner's votes, not weighted points", () => {
    renderDashboard(
      cycle({
        status: CycleStatus.COMPLETED,
        winner: {
          prizeId: 'p2',
          name: 'Phone',
          totalWeightedVotes: 7,
          voterCount: 7,
          announcedAt: '2027-07-01T00:00:00.000Z',
        },
      }),
    );

    expect(screen.getByText('7 votes')).toBeInTheDocument();
    expect(screen.queryByText(/weighted/i)).not.toBeInTheDocument();
  });
});

describe('Auto mode switch', () => {
  const switchIn = () => screen.getByRole('switch', { name: en.adminVoting.autoMode.label });

  it('saves auto mode off for the season, answering at once', async () => {
    let finish!: () => void;
    service.updateCycle.mockReturnValue(
      new Promise(resolve => {
        finish = () => resolve({} as Awaited<ReturnType<typeof votingAdminService.updateCycle>>);
      }),
    );
    renderDashboard(cycle());
    const autoMode = switchIn();
    expect(autoMode).toHaveAttribute('aria-checked', 'true');

    fireEvent.click(autoMode);

    await waitFor(() => expect(autoMode).toHaveAttribute('aria-checked', 'false'));
    expect(autoMode).toBeDisabled();
    expect(service.updateCycle).toHaveBeenCalledTimes(1);
    expect(service.updateCycle).toHaveBeenCalledWith('c1', { autoNextSeason: false });
    await act(async () => finish());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it.each<Locale>(['en', 'fr', 'ar'])(
    'puts the switch back and says so in %s when the save fails',
    async locale => {
      service.updateCycle.mockRejectedValue(new Error('Network Error'));
      renderDashboard(cycle(), locale);
      const autoMode = screen.getByRole('switch', {
        name: MESSAGES[locale].adminVoting.autoMode.label,
      });

      fireEvent.click(autoMode);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(MESSAGES[locale].adminVoting.autoMode.saveError),
      );
      expect(autoMode).toHaveAttribute('aria-checked', 'true');
      expect(autoMode).toBeEnabled();
    },
  );

  it("shows the server's own message when it refused", async () => {
    const message = 'Ce cycle est introuvable.';
    service.updateCycle.mockRejectedValue({
      response: { status: 404, data: { code: 'VOTING_CYCLE_NOT_FOUND', message } },
    });
    renderDashboard(cycle({ autoNextSeason: false }));

    fireEvent.click(switchIn());

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(message));
    expect(service.updateCycle).toHaveBeenCalledWith('c1', { autoNextSeason: true });
    expect(switchIn()).toHaveAttribute('aria-checked', 'false');
  });

  it('turns auto mode back on for a closed season from the cycle table', async () => {
    service.updateCycle.mockResolvedValue(
      {} as Awaited<ReturnType<typeof votingAdminService.updateCycle>>,
    );
    const closed = cycle({ status: CycleStatus.COMPLETED, autoNextSeason: false });
    render(
      <QueryClientProvider client={newClient()}>
        <NextIntlClientProvider locale='en' messages={en}>
          <CycleTable
            cycles={[closed]}
            total={1}
            totalPages={1}
            page={1}
            isLoading={false}
            onPageChange={jest.fn()}
            onEdit={jest.fn()}
            onActivate={jest.fn()}
            onArchive={jest.fn()}
            onDelete={jest.fn()}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    const row = screen.getByText('Summer 2027').closest('tr') as HTMLElement;
    expect(within(row).getByText('Jan 1 - Jun 30, 2027')).toBeInTheDocument();
    const autoMode = within(row).getByRole('switch', {
      name: en.adminVoting.autoMode.labelFor.replace('{name}', 'Summer 2027'),
    });
    expect(autoMode).toHaveAttribute('aria-checked', 'false');

    fireEvent.click(autoMode);

    await waitFor(() =>
      expect(service.updateCycle).toHaveBeenCalledWith('c1', { autoNextSeason: true }),
    );
    expect(toast.error).not.toHaveBeenCalled();
  });
});
