import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { apiClient } from '@/lib/api-client';
import en from '@/messages/en.json';

import AdminDonationHistoryPage from '../page';

/**
 * A round's summary counts the goals that raised their target. A reset
 * archives the goal it stopped part-way (`archived`, short of its target), so
 * the status alone counted that goal as funded.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/** A goal of round 1 as `GET /admin/donations/history` answers it. */
function goal(_id: string, status: string, currentAmount: number, targetAmount: number) {
  return {
    _id,
    activeGoalCategory: 'TSHIRTS',
    targetAmount,
    currentAmount,
    status,
    cause: 'Clothes',
    startDate: '2026-11-01T00:00:00.000Z',
    archivedAt: '2026-11-10T00:00:00.000Z',
    contributorCount: 1,
    mealCount: 0,
    goalIndex: 0,
    completedGoals: [],
  };
}

function renderWithRound(pools: ReturnType<typeof goal>[]) {
  mockGet.mockResolvedValue({ data: { status: 200, data: [{ season: 1, pools }] } } as never);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDonationHistoryPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe('donation history: goals funded in a round', () => {
  it('counts a goal that raised its target, not one a reset archived short of it', async () => {
    renderWithRound([goal('a', 'funded', 500, 500), goal('b', 'archived', 120, 500)]);

    expect(await screen.findByText(/^1\/2 goals funded/)).toBeInTheDocument();
  });

  it('counts an archived goal that had raised its target', async () => {
    renderWithRound([goal('a', 'archived', 500, 500), goal('b', 'active', 40, 500)]);

    expect(await screen.findByText(/^1\/2 goals funded/)).toBeInTheDocument();
  });

  it('counts no goal for a target of zero', async () => {
    renderWithRound([goal('a', 'archived', 0, 0)]);

    expect(await screen.findByText(/^0\/1 goals funded/)).toBeInTheDocument();
  });
});
