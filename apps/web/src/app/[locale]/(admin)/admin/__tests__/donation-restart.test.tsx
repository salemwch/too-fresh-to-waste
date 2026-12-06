import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api-client';
import en from '@/messages/en.json';

import AdminDonationPoolPage from '../donations/page';

/**
 * The restart names the round the admin saw (`POST /admin/donations/pool/reset`
 * with `{ season }`). When the round moved on meanwhile (another admin
 * restarted, or a donation finished the round) the API answers 409 CONFLICT:
 * the page says so and shows the round there is now. Real page, hook and
 * service; only the HTTP client and the toast are stand-ins.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
const t = en.dashboard.adminDonationPool;

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale='en'
        messages={en}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDonationPoolPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** A pool as the API answers it, in round `season`. */
function poolIn(season: number) {
  return {
    totalDonations: 120,
    targetAmount: 480,
    progressPercentage: 25,
    mealCount: 30,
    contributorCount: 4,
    status: 'active',
    season,
    cause: 'Meals',
    activeGoalCategory: 'PANTS',
    currency: 'TND',
    categoryProgress: [],
    goalIndex: 1,
    completedGoals: ['TSHIRTS'],
  };
}

const answer = (data: unknown) => ({ data: { status: 200, message: 'ok', data } }) as never;

/** `GET /admin/donations/pool` answering round `season`, or no pool. */
function poolAnswers(season: number | null) {
  mockGet.mockResolvedValue(answer(season === null ? null : poolIn(season)));
}

/** A refused request as axios rejects it, with the API's error body. */
const refused = (status: number, code: string) =>
  Object.assign(new Error('Request failed'), {
    response: { status, data: { status, code, message: 'Refused' } },
  });

async function confirmRestart(): Promise<void> {
  const restart = await screen.findByRole('button', { name: t.reset.button });
  await waitFor(() => expect(restart).toBeEnabled());
  fireEvent.click(restart);
  fireEvent.click(await screen.findByRole('button', { name: t.reset.confirm }));
}

describe('the admin restart', () => {
  it('sends the round on screen', async () => {
    poolAnswers(3);
    mockPost.mockResolvedValue(answer(poolIn(4)));
    renderPage();

    await confirmRestart();

    await waitFor(() =>
      expect(mockPost).toHaveBeenCalledWith('/admin/donations/pool/reset', { season: 3 }),
    );
    await waitFor(() => expect(screen.queryByText(t.reset.confirmTitle)).toBeNull());
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('no pool yet: names no round', async () => {
    poolAnswers(null);
    mockPost.mockResolvedValue(answer(poolIn(1)));
    renderPage();

    await confirmRestart();

    await waitFor(() => expect(mockPost).toHaveBeenCalledWith('/admin/donations/pool/reset', {}));
  });

  it('409 CONFLICT: says the fund changed, closes the dialog and reloads the round', async () => {
    poolAnswers(3);
    mockPost.mockRejectedValue(refused(409, 'CONFLICT'));
    renderPage();
    await screen.findByRole('button', { name: t.reset.button });
    const loads = mockGet.mock.calls.length;

    await confirmRestart();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(t.reset.conflict, expect.anything()),
    );
    await waitFor(() => expect(screen.queryByText(t.reset.confirmTitle)).toBeNull());
    await waitFor(() => expect(mockGet.mock.calls.length).toBeGreaterThan(loads));
  });

  it("another failure: the server's reason, and the dialog kept for a retry", async () => {
    poolAnswers(3);
    mockPost.mockRejectedValue(refused(500, 'INTERNAL_ERROR'));
    renderPage();

    await confirmRestart();

    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('Refused', expect.anything()));
    expect(screen.getByText(t.reset.confirmTitle)).toBeInTheDocument();
  });

  it('no answer at all: says the restart failed, with no reference', async () => {
    poolAnswers(3);
    mockPost.mockRejectedValue(new Error('Network Error'));
    renderPage();

    await confirmRestart();

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        t.reset.failed,
        expect.objectContaining({ description: undefined }),
      ),
    );
    expect(screen.getByText(t.reset.confirmTitle)).toBeInTheDocument();
  });

  it('the pool failed to load: the restart is not offered, it would not know the round', async () => {
    mockGet.mockRejectedValue(new Error('503'));
    renderPage();

    const restart = await screen.findByRole('button', { name: t.reset.button });

    expect(restart).toBeDisabled();
  });
});
