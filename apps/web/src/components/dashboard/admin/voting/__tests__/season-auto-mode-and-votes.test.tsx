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

/*
 * The dashboard reads the clock (an open ballot past its close shows as being
 * counted), so the clock is pinned inside the fixture season. Only `Date` is
 * faked: timers run, so waitFor and the query client behave as usual.
 */
const NOW = new Date('2027-03-15T10:00:00.000Z');
/** The modern fake timers' list of APIs left real. */
type DoNotFake = NonNullable<
  Extract<Parameters<typeof jest.useFakeTimers>[0], { doNotFake?: unknown }>
>['doNotFake'];
const ONLY_DATE: DoNotFake = [
  'hrtime',
  'nextTick',
  'performance',
  'queueMicrotask',
  'requestAnimationFrame',
  'cancelAnimationFrame',
  'requestIdleCallback',
  'cancelIdleCallback',
  'setImmediate',
  'clearImmediate',
  'setInterval',
  'clearInterval',
  'setTimeout',
  'clearTimeout',
];

beforeEach(() => {
  jest.useFakeTimers({ now: NOW, doNotFake: ONLY_DATE });
  jest.clearAllMocks();
  service.getCycleStats.mockResolvedValue(stats([]));
});

afterEach(() => {
  jest.useRealTimers();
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

  /*
   * The day is read in Tunis, not in UTC: an end half an hour past a Tunis
   * midnight has its last instant at 23:29:59 UTC on 30 June, which is already
   * 00:29:59 on 1 July in Tunis.
   */
  it('names the closing day on the Tunis calendar, not the UTC one', () => {
    const end = '2027-06-30T23:30:00.000Z';
    renderDashboard(cycle({ cycleEndDate: end, ballotClosesAt: end }));

    expect(screen.getByText('Voting open until July 1, 2027')).toBeInTheDocument();
    expect(screen.queryByText('Voting open until June 30, 2027')).not.toBeInTheDocument();
  });

  // An older season can close before its end: the day votes stop is named.
  it('names the day from ballotClosesAt, not from the season end', () => {
    renderDashboard(cycle({ ballotClosesAt: '2027-06-20T23:00:00.000Z' }));

    expect(screen.getByText('Voting open until June 20, 2027')).toBeInTheDocument();
    expect(screen.queryByText('Voting open until June 30, 2027')).not.toBeInTheDocument();
  });

  /*
   * The close job runs on a schedule: for a while the season still reads
   * BALLOT_OPEN while the server refuses every vote. The dashboard shows it as
   * being tallied, and keeps the manual tally (refused by the server until the
   * status moves) off the page.
   */
  it.each([
    ['at its close instant', NOW.toISOString(), H1_2027.end],
    ['past its close', '2027-03-14T10:00:00.000Z', H1_2027.end],
    ['past the season end, with no ballotClosesAt', null, '2027-03-14T23:00:00.000Z'],
  ])('shows an open ballot %s as being tallied', (_when, ballotClosesAt, cycleEndDate) => {
    renderDashboard(cycle({ ballotClosesAt, cycleEndDate }));

    expect(screen.getByText(en.adminVoting.status.tallying)).toBeInTheDocument();
    expect(screen.queryByText(en.adminVoting.status.ballot_open)).not.toBeInTheDocument();
    expect(screen.queryByText(/^Voting open until/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: en.adminVoting.live.runManualTally }),
    ).not.toBeInTheDocument();
  });

  it('counts down to the close of voting, not to the season end', () => {
    const close = new Date(NOW.getTime() + (2 * 24 + 3) * 3_600_000).toISOString();
    renderDashboard(cycle({ ballotClosesAt: close }));

    expect(screen.getByText('2d 3h remaining')).toBeInTheDocument();
  });

  it('warns of an eligible count not ready only while voting is open', () => {
    const { unmount } = renderDashboard(cycle({ snapshotReady: false }));
    expect(screen.getByText(en.adminVoting.live.snapshotNotReady)).toBeInTheDocument();
    unmount();

    renderDashboard(cycle({ snapshotReady: false, ballotClosesAt: '2027-03-14T10:00:00.000Z' }));
    expect(screen.queryByText(en.adminVoting.live.snapshotNotReady)).not.toBeInTheDocument();
  });

  it('still reads open one millisecond before the close', () => {
    renderDashboard(cycle({ ballotClosesAt: new Date(NOW.getTime() + 1).toISOString() }));

    expect(screen.getByText(en.adminVoting.status.ballot_open)).toBeInTheDocument();
    expect(screen.getByText(/^Voting open until/)).toBeInTheDocument();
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

  it('breaks a tie by the season prize order, whatever order the results come in', async () => {
    service.getCycleStats.mockResolvedValue(
      stats([result('p2', 'Phone', 0), result('p1', 'Scooter', 0)]),
    );

    renderDashboard(cycle());

    const leading = await screen.findByText(en.adminVoting.live.leading);
    expect(leading.parentElement).toHaveTextContent('Scooter');
  });

  // The stats route leaves out prizes nobody voted for: no leader is named.
  it('says nobody has voted yet when the results are empty', async () => {
    service.getCycleStats.mockResolvedValue(stats([]));

    renderDashboard(cycle());

    expect(await screen.findByText(en.adminVoting.live.noVotes)).toBeInTheDocument();
    expect(screen.queryByText(en.adminVoting.live.leading)).not.toBeInTheDocument();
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

  // The server starts a season only from the latest one that is not a draft,
  // and only while none is live: the hint must not promise more.
  it.each<[Locale, RegExp]>([
    ['en', /Only the most recent season that is not a draft decides/],
    ['fr', /Seule la saison la plus récente qui n’est pas un brouillon décide/],
    ['ar', /أحدث موسم ليس مسودة/],
  ])('says in %s which season decides, in the switch description', (locale, rule) => {
    renderDashboard(cycle(), locale);

    const label = MESSAGES[locale].adminVoting.autoMode.label;
    expect(screen.getByRole('switch', { name: label })).toHaveAccessibleDescription(rule);
  });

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
        expect(toast.error).toHaveBeenCalledWith(
          MESSAGES[locale].adminVoting.autoMode.saveError,
          undefined,
        ),
      );
      expect(autoMode).toHaveAttribute('aria-checked', 'true');
      expect(autoMode).toBeEnabled();
    },
  );

  it("shows the server's own message and its reference when it refused", async () => {
    const message = 'Ce cycle est introuvable.';
    service.updateCycle.mockRejectedValue({
      response: {
        status: 404,
        data: { code: 'VOTING_CYCLE_NOT_FOUND', message, errorId: 'ERR-9' },
      },
    });
    renderDashboard(cycle({ autoNextSeason: false }));

    fireEvent.click(switchIn());

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(message, {
        description: MESSAGES.en.common.errorReference.replace('{id}', 'ERR-9'),
      }),
    );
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
