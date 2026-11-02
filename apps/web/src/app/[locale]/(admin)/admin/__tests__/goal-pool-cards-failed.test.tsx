import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactElement } from 'react';

import { apiClient } from '@/lib/api-client';
import { MISSING_COUNT } from '@/lib/format';
import en from '@/messages/en.json';

import AdminMonthlyBagGoalPage from '../community-goal/page';
import AdminDonationPoolPage from '../donations/page';

/**
 * With their request failed, the community goal and donation pool cards show
 * `MISSING_COUNT`: they used to show 0 bags, 0 TND and, for the goal, "Target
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
      expect(within(await card(label)).getByText(MISSING_COUNT)).toBeInTheDocument();
    }
    expect(screen.queryByText('Target reached')).toBeNull();
  });

  it('donation pool: a missing figure, not 0 TND', async () => {
    const t = en.dashboard.adminDonationPool;
    renderPage(<AdminDonationPoolPage />);

    for (const label of [t.raised, t.target, t.meals, t.contributors]) {
      expect(within(await card(label)).getByText(MISSING_COUNT)).toBeInTheDocument();
    }
  });
});
