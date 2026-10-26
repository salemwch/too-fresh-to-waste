import { CycleStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';
import type { ReactNode } from 'react';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import VotingWinnersPage from '../winners/page';

import type { PrizeClaimRow, VotingCycleRow } from '@/types/voting';

/**
 * The claim drawer of the admin winners page shows a discount claim's percent
 * (RG-3). Each claim keeps the percent of the season it was claimed in
 * (`discountPercent` on the claim, not on any season); a claim stored before
 * the field existed was a 10% one; a grand-prize claim has no percent to show.
 * Only the HTTP client is mocked: the claims go through the real service.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn(), patch: jest.fn() },
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const mockGet = apiClient.get as jest.MockedFunction<typeof apiClient.get>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

/** The season now running: its percent is not the one an older claim was made at. */
const RUNNING: VotingCycleRow = {
  _id: 'c2',
  name: 'Winter 2027',
  status: CycleStatus.ACTIVE,
  cycleNumber: 5,
  cycleStartDate: '2027-02-01T00:00:00.000Z',
  cycleEndDate: '2027-04-30T00:00:00.000Z',
  discountPercent: 25,
  prizes: [],
  winner: null,
  ballotOpensAt: null,
  ballotClosesAt: null,
  snapshotReady: false,
  createdAt: '2027-01-15T00:00:00.000Z',
};

const claim = (
  _id: string,
  firstName: string,
  overrides: Partial<PrizeClaimRow>,
): PrizeClaimRow => ({
  _id,
  userId: { _id: `u-${_id}`, firstName, lastName: 'Ben Ali', email: `${_id}@example.com` },
  prizeType: 'discount',
  status: 'pending',
  rank: 7,
  totalPoints: 420,
  cycleNumber: 4,
  source: 'voting',
  createdAt: '2026-11-02T00:00:00.000Z',
  ...overrides,
});

const AT_15 = claim('k1', 'Amira', { discountPercent: 15 });
const LEGACY = claim('k2', 'Sami', {});
const GRAND_PRIZE = claim('k3', 'Yasmine', {
  prizeType: 'smartphone',
  rank: 1,
  discountPercent: 15,
});

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  jest.clearAllMocks();
  const envelope = <T,>(data: T) => ({
    data: {
      status: 200,
      message: 'OK',
      data,
      meta: { page: 1, limit: 20, total: 3, totalPages: 1, hasNext: false, hasPrev: false },
    },
  });
  mockGet.mockImplementation(((url: string) =>
    Promise.resolve(
      url.endsWith('/prize-claims')
        ? envelope([AT_15, LEGACY, GRAND_PRIZE])
        : url.endsWith('/cycles')
          ? envelope([RUNNING])
          : Promise.reject(new Error(`unexpected GET ${url}`)),
    )) as unknown as typeof apiClient.get);
});

afterEach(() => {
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/** Opens the claims tab in `locale` and the drawer of the claim whose holder is `firstName`. */
async function openClaim(locale: Locale, firstName: string): Promise<HTMLElement> {
  const messages = MESSAGES[locale];
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NextIntlClientProvider
        locale={locale}
        messages={messages}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <VotingWinnersPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: messages.adminVotingWinners.tabs.claims }));
  const row = (await screen.findByText(`${firstName} Ben Ali`)).closest('[role="button"]');
  if (!(row instanceof HTMLElement)) throw new Error(`no claim row for ${firstName}`);
  fireEvent.click(row);
  return screen.findByRole('dialog');
}

describe.each(['en', 'fr', 'ar'] as const)('admin winners claim drawer (%s)', locale => {
  const t = createTranslator({
    locale,
    messages: MESSAGES[locale],
    namespace: 'adminVotingWinners',
  });
  const label = MESSAGES[locale].adminVotingWinners.discountPercent;

  /** The value printed under the drawer's discount label, or null when there is no such field. */
  const shownPercent = (drawer: HTMLElement): string | null => {
    const field = within(drawer).queryByText(label)?.parentElement;
    return field ? (field.querySelector('p')?.textContent ?? '') : null;
  };

  it("a discount claim shows its own season's percent, not the running season's", async () => {
    const drawer = await openClaim(locale, 'Amira');

    expect(shownPercent(drawer)).toBe(t('discountValue', { percent: 15 }));
  });

  it('a discount claim stored before the field existed shows 10', async () => {
    const drawer = await openClaim(locale, 'Sami');

    expect(shownPercent(drawer)).toBe(t('discountValue', { percent: 10 }));
  });

  it('a grand-prize claim shows no percent', async () => {
    const drawer = await openClaim(locale, 'Yasmine');

    expect(shownPercent(drawer)).toBeNull();
  });
});
