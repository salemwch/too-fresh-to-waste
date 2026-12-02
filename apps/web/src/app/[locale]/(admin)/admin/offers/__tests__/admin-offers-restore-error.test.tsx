import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { Toaster } from 'sonner';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminOffersPage from '../page';

import type { AdminDeletedOfferItem } from '@/types/admin';

/**
 * A refused restore used to show nothing: the button came back and the offer
 * stayed in the list with no word why. A Surprise Bag offer is never restored
 * (OFFER_RESTORE_DAILY_BAG), and the API says so in the admin's language, so
 * the page shows that reason until the next restore goes through. Driven
 * through the real service and hook, with only the HTTP client mocked, and the
 * real toaster rendering what the admin sees.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { post: jest.fn(), get: jest.fn() },
}));

const deleted: AdminDeletedOfferItem[] = [
  {
    _id: '66a1b2c3d4e5f6789012ab01',
    title: 'Panier du soir',
    status: 'active',
    pricing: { discountedPrice: 8, discountPercentage: 60 },
    totalQuantity: 5,
    soldQuantity: 0,
    deletedAt: '2026-12-02T15:00:00.000Z',
    deletedBy: '66a1b2c3d4e5f6789012cd01',
    createdAt: '2026-12-02T08:00:00.000Z',
  },
];

jest.mock('@/hooks/use-admin', () => ({
  useRestoreOffer:
    jest.requireActual<typeof import('@/hooks/use-admin')>('@/hooks/use-admin').useRestoreOffer,
  useBulkOfferAction: () => ({ mutate: jest.fn(), isPending: false }),
  useOfferStats: () => ({ data: undefined, isLoading: false }),
  useAdminOffers: () => ({ data: { data: [], meta: { total: 0 } }, isLoading: false }),
  useLowPickupOffers: () => ({ data: undefined, isLoading: false }),
  usePriceViolations: () => ({ data: undefined, isLoading: false }),
  useDeletedOffers: () => ({ data: { data: deleted, total: deleted.length }, isLoading: false }),
  useOfferDetail: () => ({ data: undefined, isLoading: false }),
  useExpiringOffers: () => ({ data: undefined, isLoading: false }),
  useTriggerAutoFeaturing: () => ({ mutate: jest.fn(), isPending: false }),
  useUpdateExpiredOffers: () => ({ mutate: jest.fn(), isPending: false }),
  useReserveOfferQuantity: () => ({ mutate: jest.fn(), isPending: false }),
  useCancelOfferReservation: () => ({ mutate: jest.fn(), isPending: false }),
}));

const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

beforeEach(() => {
  jest.clearAllMocks();
});

function openDeletedTab(locale: Locale) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <AdminOffersPage />
        <Toaster />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  const t = MESSAGES[locale].dashboard.adminOffers;
  fireEvent.mouseDown(screen.getByRole('tab', { name: t.tabs.deleted }), { button: 0 });
  const row = screen.getByText('Panier du soir').parentElement?.parentElement;
  if (!row) throw new Error('no row for the deleted offer');
  return within(row).getByRole('button', { name: t.actions.restore });
}

describe.each(['en', 'fr', 'ar'] as const)('in %s', locale => {
  const t = MESSAGES[locale].dashboard.adminOffers;

  it('a refused restore shows the API’s reason, gone once a restore goes through', async () => {
    const reason = `${locale}: offers from a Surprise Bag schedule can’t be restored`;
    mockPost
      .mockRejectedValueOnce({
        response: { status: 400, data: { code: 'OFFER_RESTORE_DAILY_BAG', message: reason } },
      })
      .mockResolvedValueOnce({ data: { status: 200, message: 'OK', data: deleted[0] } } as never);
    const restore = openDeletedTab(locale);

    fireEvent.click(restore);
    expect(await screen.findByText(reason)).toBeInTheDocument();
    expect(mockPost).toHaveBeenCalledWith(`/admin/offers/${deleted[0]!._id}/restore`);

    fireEvent.click(restore);
    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(reason)).not.toBeInTheDocument());
  });

  it('a restore with no answer shows the translated fallback', async () => {
    mockPost.mockRejectedValueOnce(new Error('Network Error'));
    const restore = openDeletedTab(locale);

    fireEvent.click(restore);

    expect(await screen.findByText(t.actions.restoreFailed)).toBeInTheDocument();
  });
});
