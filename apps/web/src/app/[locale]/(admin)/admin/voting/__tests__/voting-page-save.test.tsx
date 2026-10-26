import { CycleStatus } from '@foodwaste/shared';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { toast } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import { votingAdminService } from '@/services/voting.service';

import VotingAdminPage from '../page';

import type { VotingCycleRow } from '@/types/voting';

/**
 * Saving an edit of a season on the admin voting page.
 *
 * The page used to answer every refused save with one generic toast, so an
 * admin told "Something went wrong" had no way to learn that the server had
 * refused a locked field or a claimed discount. The API writes that reason in
 * the page's language (the client sends Accept-Language): the page shows it,
 * and the generic line only when no answer came back.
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
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const service = votingAdminService as jest.Mocked<typeof votingAdminService>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const activeSeason: VotingCycleRow = {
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
    { _id: 'p2', name: 'Phone', description: 'B', category: 'PHONE', value: '2' },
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
      status: 200,
      message: 'OK',
      data: [activeSeason],
      meta: { page: 1, limit: 10, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      timestamp: '2026-10-25T00:00:00.000Z',
    },
  } as unknown as Awaited<ReturnType<typeof votingAdminService.listCycles>>);
});

/** Opens the active season, sets its discount to 15 and saves. */
async function saveDiscount(locale: Locale = 'en') {
  const messages = MESSAGES[locale];
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <NextIntlClientProvider locale={locale} messages={messages}>
        <VotingAdminPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: messages.adminVoting.table.edit }));
  const discount = screen.getByLabelText(
    new RegExp(messages.adminVoting.form.discountPercent.replace(/[()]/g, '\\$&')),
  );
  fireEvent.change(discount, { target: { value: '15' } });
  fireEvent.click(screen.getByRole('button', { name: messages.adminVoting.form.update }));
}

describe('VotingAdminPage - saving an edited season', () => {
  it('sends only the changed discount for an active season', async () => {
    service.updateCycle.mockResolvedValue(
      {} as Awaited<ReturnType<typeof votingAdminService.updateCycle>>,
    );

    await saveDiscount();

    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.adminVoting.toast.updated));
    expect(service.updateCycle).toHaveBeenCalledWith('c1', { discountPercent: 15 });
    expect(service.createCycle).not.toHaveBeenCalled();
  });

  it("shows the server's message when the save is refused", async () => {
    const message = 'La remise de cette saison ne peut plus changer : elle a déjà été réclamée.';
    service.updateCycle.mockRejectedValue({
      response: { status: 400, data: { code: 'VOTING_DISCOUNT_LOCKED_AFTER_CLAIM', message } },
    });

    await saveDiscount('fr');

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(message, {
        id: 'admin-voting-cycle-save-error',
        duration: Infinity,
        onDismiss: expect.any(Function),
      }),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each<Locale>(['en', 'fr', 'ar'])(
    'falls back to the translated line when no answer came back (%s)',
    async locale => {
      service.updateCycle.mockRejectedValue(new Error('Network Error'));

      await saveDiscount(locale);

      await waitFor(() =>
        expect(toast.error).toHaveBeenCalledWith(
          MESSAGES[locale].adminVoting.toast.error,
          expect.objectContaining({ id: 'admin-voting-cycle-save-error' }),
        ),
      );
    },
  );
});
