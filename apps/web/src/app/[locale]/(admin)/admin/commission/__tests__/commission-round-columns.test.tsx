import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import en from '@/messages/en.json';
import { formatMoney } from '@/lib/format';

import AdminCommissionPage from '../page';

import type { CommissionMerchantRow } from '@/types/admin';

/**
 * The admin commission list shows, per store, the two halves of what it owes
 * while a collection round runs: "being collected now" and "added since".
 * Same words as the store's own settlement card.
 */

let rows: CommissionMerchantRow[] = [];

jest.mock('@/hooks/use-commission', () => ({
  useCommissionMerchants: () => ({
    data: { rows, total: rows.length, totalPages: 1 },
    isLoading: false,
    isError: false,
    refetch: jest.fn(),
  }),
  useCommissionSummary: () => ({ data: undefined, isRefetchError: false }),
  useCommissionCities: () => ({ data: [] }),
  useCommissionLedger: () => ({ data: undefined, isLoading: false }),
}));

const round = en.dashboard.payments.settlement;

const ROW: CommissionMerchantRow = {
  id: 'e1',
  establishmentId: 'e1',
  establishmentName: 'Boulangerie Lac',
  merchantName: 'Amine',
  city: 'Tunis',
  commissionDue: 4.08,
  commissionCollecting: 3.7,
  commissionWaiting: 0.38,
  gmv: 120,
  accrued: 22.8,
  collected: 18.72,
  effectiveRate: 0.156,
  accrualCount: 6,
  lastSettlementAt: null,
};

function cellUnder(header: string, rowText: string) {
  const table = screen.getByRole('table');
  const headers = within(table).getAllByRole('columnheader');
  const index = headers.findIndex(h => h.textContent === header);
  expect(index).toBeGreaterThan(-1);
  const row = within(table).getByText(rowText).closest('tr') as HTMLElement;
  return within(row).getAllByRole('cell')[index]!.textContent;
}

const renderPage = () =>
  render(
    <NextIntlClientProvider locale='en' messages={en}>
      <AdminCommissionPage />
    </NextIntlClientProvider>,
  );

describe('admin commission: the round columns', () => {
  it('shows what the open round collects now and what was added since', () => {
    rows = [ROW];
    renderPage();

    expect(cellUnder(round.collectingNow, 'Boulangerie Lac')).toBe(formatMoney('en', 3.7));
    expect(cellUnder(round.addedSince, 'Boulangerie Lac')).toBe(formatMoney('en', 0.38));
  });

  it('with no round open, collecting is zero and the whole balance waits', () => {
    rows = [{ ...ROW, commissionDue: 2.28, commissionCollecting: 0, commissionWaiting: 2.28 }];
    renderPage();

    expect(cellUnder(round.collectingNow, 'Boulangerie Lac')).toBe(formatMoney('en', 0));
    expect(cellUnder(round.addedSince, 'Boulangerie Lac')).toBe(formatMoney('en', 2.28));
  });
});
