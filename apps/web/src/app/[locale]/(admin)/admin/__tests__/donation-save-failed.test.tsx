import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { toast } from 'sonner';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminDonationPoolPage from '../donations/page';

/**
 * Saving the pool settings (`PATCH /admin/donations/pool`) when the API
 * refuses: the page says so (the server's reason and reference, or its own
 * line when no answer came) instead of leaving the admin guessing. And the
 * page's own words (Refresh, the raised / goal line) read in its language.
 * Real page, hook and service; only the HTTP client and the toast are
 * stand-ins.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), post: jest.fn(), patch: jest.fn(), put: jest.fn() },
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const mockPatch = apiClient.patch as jest.MockedFunction<typeof apiClient.patch>;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  mockGet.mockResolvedValue({
    data: {
      status: 200,
      message: 'ok',
      data: {
        totalDonations: 120,
        targetAmount: 480,
        progressPercentage: 25,
        mealCount: 30,
        contributorCount: 4,
        status: 'active',
        season: 3,
        cause: 'Meals',
        activeGoalCategory: 'PANTS',
        currency: 'TND',
        categoryProgress: [],
        goalIndex: 1,
        completedGoals: ['TSHIRTS'],
      },
    },
  } as never);
});
afterEach(() => {
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminDonationPoolPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

async function changeTargetAndSave(locale: Locale) {
  const t = MESSAGES[locale].dashboard.adminDonationPool;
  const target = await screen.findByDisplayValue('480');
  fireEvent.change(target, { target: { value: '600' } });
  const save = screen.getByRole('button', { name: t.settings.save });
  await waitFor(() => expect(save).toBeEnabled());
  fireEvent.click(save);
}

describe('saving the pool settings', () => {
  it("a refusal shows the server's reason and its reference", async () => {
    mockPatch.mockRejectedValue(
      Object.assign(new Error('Request failed'), {
        response: {
          status: 400,
          data: {
            code: 'VALIDATION',
            message: 'The target is below the raised amount.',
            errorId: 'ERR-5',
          },
        },
      }),
    );
    renderPage('en');

    await changeTargetAndSave('en');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        'The target is below the raised amount.',
        expect.objectContaining({ description: 'Reference: ERR-5' }),
      ),
    );
    expect(screen.queryByText(en.dashboard.adminDonationPool.settings.saveSuccess)).toBeNull();
  });

  it.each(['en', 'fr', 'ar'] as const)(
    'no answer: says the settings were not saved (%s)',
    async locale => {
      mockPatch.mockRejectedValue(new Error('Network Error'));
      renderPage(locale);

      await changeTargetAndSave(locale);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          MESSAGES[locale].dashboard.adminDonationPool.settings.saveFailed,
          expect.objectContaining({ description: undefined }),
        ),
      );
    },
  );
});

describe("the page's own words", () => {
  it.each(['fr', 'ar'] as const)('read in the page language (%s)', async locale => {
    renderPage(locale);
    const t = MESSAGES[locale].dashboard.adminDonationPool;

    expect(await screen.findByRole('button', { name: t.refresh })).toBeInTheDocument();
    expect(screen.queryByText('Refresh')).toBeNull();
    expect(screen.queryByText(/TND (raised|goal)/u)).toBeNull();
  });
});
