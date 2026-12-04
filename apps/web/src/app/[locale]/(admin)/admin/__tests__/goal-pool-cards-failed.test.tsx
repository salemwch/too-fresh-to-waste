import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactElement } from 'react';

import { apiClient } from '@/lib/api-client';
import { MISSING_VALUE } from '@/lib/format';
import en from '@/messages/en.json';

import AdminMonthlyBagGoalPage from '../community-goal/page';
import AdminDonationPoolPage from '../donations/page';

/**
 * With their request failed, the community goal and donation pool cards show
 * `MISSING_VALUE`: they used to show 0 bags, 0 TND and, for the goal, "Target
 * reached", none of it true.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockGet.mockRejectedValue(new Error('503'));
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(page: ReactElement) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        {page}
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** A pool as `GET /admin/donations/pool` answers it, in `status`. */
function poolIn(status: 'active' | 'season_complete') {
  return {
    totalDonations: 480,
    targetAmount: 480,
    progressPercentage: 100,
    mealCount: 120,
    contributorCount: 9,
    status,
    season: 2,
    cause: 'Meals',
    targetDate: null,
    activeGoalCategory: 'MEDICINE',
    categoryProgress: [],
  };
}

/** The card a label heads, by the label's `span`. */
async function card(label: string): Promise<HTMLElement> {
  const span = await screen.findByText(label, { selector: 'span' });
  return span.parentElement?.parentElement as HTMLElement;
}

describe('stat cards when the request failed', () => {
  it('community goal: a missing figure, and no "Target reached"', async () => {
    const t = en.dashboard.adminCommunityGoal;
    renderPage(<AdminMonthlyBagGoalPage />);

    for (const label of [t.currentBags, t.targetBags, t.cycle, t.participants]) {
      expect(within(await card(label)).getByText(MISSING_VALUE)).toBeInTheDocument();
    }
    expect(screen.queryByText('Target reached')).toBeNull();
  });

  it('donation pool: a missing figure, not 0 TND', async () => {
    const t = en.dashboard.adminDonationPool;
    renderPage(<AdminDonationPoolPage />);

    for (const label of [t.raised, t.target, t.meals, t.contributors]) {
      expect(within(await card(label)).getByText(MISSING_VALUE)).toBeInTheDocument();
    }
  });
});

/**
 * The page's buttons, by name. Nothing starts a pool any more: the pool never
 * ends, the next donation opens the next one (owner, 2026-11-18), and
 * `POST /admin/donations/pool/start-season` is gone. Only the reset (the
 * admin's restart at the first goal) and, for the active pool, its save remain.
 */
function buttonNames(): string[] {
  return screen
    .getAllByRole('button')
    .map(button => button.textContent?.trim() ?? '')
    .sort();
}

const poolCopy = en.dashboard.adminDonationPool;
/** Every state's buttons: the history link, the refresh, the reset. */
const ALWAYS = [poolCopy.viewHistory, 'Refresh', poolCopy.reset.button].sort();

/**
 * `GET /admin/donations/pool` answers `data: null` only before the first
 * donation ever: it never creates one on a read (owner, 2026-11-14). The page
 * then says the next completed order opens the fund, instead of figures for a
 * pool that is not there, and offers nothing to start.
 */
describe('no donation pool yet', () => {
  it('missing figures, a line saying the next order opens the fund, and nothing to start', async () => {
    mockGet.mockResolvedValue({ data: { status: 200, message: 'ok', data: null } } as never);
    renderPage(<AdminDonationPoolPage />);

    expect(await screen.findByText(poolCopy.noPoolDescription)).toBeInTheDocument();
    for (const label of [poolCopy.raised, poolCopy.target, poolCopy.meals, poolCopy.contributors]) {
      expect(within(await card(label)).getByText(MISSING_VALUE)).toBeInTheDocument();
    }
    expect(buttonNames()).toEqual(ALWAYS);
  });

  /*
   * A round the old season stop left complete (only pools stored before the
   * endless rounds can be `season_complete`). It is not shown as running: the
   * badge says the round is complete, the page says the next order continues
   * it, and its settings are not offered (a save edits the active pool, which
   * is not the one on screen).
   */
  it('a completed round: not running, the next order continues it, nothing to start or save', async () => {
    mockGet.mockResolvedValue({
      data: { status: 200, message: 'ok', data: poolIn('season_complete') },
    } as never);
    renderPage(<AdminDonationPoolPage />);

    expect(await screen.findByText(poolCopy.roundCompleteDescription)).toBeInTheDocument();
    expect(screen.getByText(poolCopy.status.season_complete)).toBeInTheDocument();
    expect(screen.queryByText(poolCopy.status.active)).toBeNull();
    expect(screen.queryByText(poolCopy.settings.title)).toBeNull();
    expect(buttonNames()).toEqual(ALWAYS);
  });

  it('an active pool: its settings are offered, and nothing to start', async () => {
    mockGet.mockResolvedValue({
      data: { status: 200, message: 'ok', data: poolIn('active') },
    } as never);
    renderPage(<AdminDonationPoolPage />);

    expect(await screen.findByRole('button', { name: poolCopy.settings.save })).toBeInTheDocument();
    expect(buttonNames()).toEqual([...ALWAYS, poolCopy.settings.save].sort());
    expect(screen.queryByText(poolCopy.roundCompleteDescription)).toBeNull();
    expect(screen.queryByText(poolCopy.noPoolDescription)).toBeNull();
  });

  it('a request that failed is not "no pool": no line about the next order', async () => {
    renderPage(<AdminDonationPoolPage />);

    await card(poolCopy.raised);
    expect(screen.queryByText(poolCopy.noPoolDescription)).toBeNull();
    expect(screen.queryByText(poolCopy.roundCompleteDescription)).toBeNull();
    expect(buttonNames()).toEqual(ALWAYS);
  });
});

/**
 * A refresh that fails keeps the last figures (TanStack Query keeps `data`),
 * so each card says they are not up to date rather than passing them as current.
 */
describe('stat cards when a refresh failed', () => {
  const stale = en.adminDashboard.stale;

  /** `body` for the first request, a failure for every one after it. */
  function answerOnceThenFail(body: unknown) {
    mockGet.mockResolvedValueOnce({ data: { status: 200, message: 'ok', data: body } } as never);
  }

  it('community goal: the last figures stay, each marked not up to date', async () => {
    const t = en.dashboard.adminCommunityGoal;
    answerOnceThenFail({
      currentCount: 41,
      targetCount: 100,
      remaining: 59,
      progressPercentage: 41,
      cycleNumber: 3,
      seasonName: 'Autumn',
      participantCount: 17,
      endDate: null,
      status: 'active',
    });
    renderPage(<AdminMonthlyBagGoalPage />);

    const current = await card(t.currentBags);
    await within(current).findByText('41');
    expect(screen.queryByText(stale)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(screen.getAllByText(stale)).toHaveLength(4));
    expect(within(current).getByText('41')).toBeInTheDocument();
    expect(within(current).getByText(stale)).toBeInTheDocument();
  });

  it('donation pool: the last figures stay, each marked not up to date', async () => {
    const t = en.dashboard.adminDonationPool;
    answerOnceThenFail({
      totalDonations: 120,
      targetAmount: 500,
      progressPercentage: 24,
      mealCount: 33,
      contributorCount: 9,
      status: 'active',
      season: 1,
      cause: 'Meals',
      targetDate: null,
      activeGoalCategory: 'TSHIRTS',
      categoryProgress: [],
    });
    renderPage(<AdminDonationPoolPage />);

    const meals = await card(t.meals);
    await within(meals).findByText('33');
    expect(screen.queryByText(stale)).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(screen.getAllByText(stale)).toHaveLength(4));
    expect(within(meals).getByText('33')).toBeInTheDocument();
  });
});
