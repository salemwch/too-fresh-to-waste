import { CycleStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { votingAdminService } from '@/services/voting.service';

import VotingAdminPage from '../page';

import type { VotingCycleRow } from '@/types/voting';

/**
 * A refused save of a season says why in a toast that stays until dismissed
 * (`voting-page-save.test.tsx`). Nothing took it down when the admin fixed the
 * form and the next save went through, so the refusal stayed on screen beside
 * "Season updated" (L1-24). Here the real toaster renders what the admin sees.
 */

jest.mock('@/services/voting.service', () => ({
  votingAdminService: {
    listCycles: jest.fn(),
    updateCycle: jest.fn(),
    createCycle: jest.fn(),
  },
}));
jest.mock('@/i18n/routing', () => ({
  Link: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const service = votingAdminService as jest.Mocked<typeof votingAdminService>;
const MESSAGES = { en, fr, ar } as const;

const season: VotingCycleRow = {
  _id: 'c1',
  name: 'Summer 2026',
  status: CycleStatus.ACTIVE,
  cycleNumber: 4,
  cycleStartDate: '2026-11-01T00:00:00.000Z',
  cycleEndDate: '2027-01-31T00:00:00.000Z',
  seasonBagTarget: 30000,
  seasonBagProgress: 120,
  minimumBags: 25,
  recipientCount: 3,
  discountPercent: 10,
  prizes: [
    { _id: 'p1', name: 'Scooter', description: 'A', category: 'ELECTRIC_SCOOTER', value: '1' },
  ],
  winner: null,
  ballotOpensAt: null,
  ballotClosesAt: null,
  snapshotReady: false,
  createdAt: '2026-10-01T00:00:00.000Z',
};

beforeEach(() => {
  jest.clearAllMocks();
  service.listCycles.mockResolvedValue({
    data: {
      data: [season],
      meta: { page: 1, limit: 10, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    },
  } as unknown as Awaited<ReturnType<typeof votingAdminService.listCycles>>);
});

describe.each(['en', 'fr', 'ar'] as const)('VotingAdminPage save error (%s)', locale => {
  const messages = MESSAGES[locale];
  const refusal = `${locale}: the discount is locked`;

  it('goes once the next save goes through', async () => {
    service.updateCycle
      .mockRejectedValueOnce({
        response: {
          status: 400,
          data: { code: 'VOTING_DISCOUNT_LOCKED_AFTER_CLAIM', message: refusal },
        },
      })
      .mockResolvedValueOnce({} as Awaited<ReturnType<typeof votingAdminService.updateCycle>>);
    render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <NextIntlClientProvider locale={locale} messages={messages} timeZone='Africa/Tunis'>
          <VotingAdminPage />
          <Toaster />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await screen.findByRole('button', { name: messages.adminVoting.table.edit }));
    fireEvent.change(
      screen.getByLabelText(
        new RegExp(messages.adminVoting.form.discountPercent.replace(/[()]/g, '\\$&')),
      ),
      { target: { value: '15' } },
    );
    const save = screen.getByRole('button', { name: messages.adminVoting.form.update });

    fireEvent.click(save);
    await screen.findByText(refusal);
    // The form is still open with the admin's change: the same save, again.
    fireEvent.click(save);

    expect(await screen.findByText(messages.adminVoting.toast.updated)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText(refusal)).not.toBeInTheDocument());
    expect(service.updateCycle).toHaveBeenCalledTimes(2);
  });
});
