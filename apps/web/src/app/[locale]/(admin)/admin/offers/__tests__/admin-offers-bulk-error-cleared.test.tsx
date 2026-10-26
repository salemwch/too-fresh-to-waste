import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider } from 'next-intl';
import { Toaster } from 'sonner';

import { apiClient } from '@/lib/api-client';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import AdminOffersPage from '../page';

import type { ApiSchemas } from '@foodwaste/shared';
import type { AdminOfferItem } from '@/types/admin';

/**
 * A bulk request that failed changed nothing, so its toast stays until
 * dismissed. Nothing took it down when the admin's next try went through, so
 * the old failure stayed on screen beside the result (L1-24). Driven through
 * the real service and hook, with only the HTTP client mocked, and the real
 * toaster rendering what the admin sees.
 */

jest.mock('@/lib/api-client', () => ({
  apiClient: { post: jest.fn(), get: jest.fn() },
}));

let rows: AdminOfferItem[] = [];

jest.mock('@/hooks/use-admin', () => ({
  useBulkOfferAction:
    jest.requireActual<typeof import('@/hooks/use-admin')>('@/hooks/use-admin').useBulkOfferAction,
  useOfferStats: () => ({ data: undefined, isLoading: false }),
  useAdminOffers: () => ({
    data: { data: rows, meta: { total: rows.length } },
    isLoading: false,
  }),
  useLowPickupOffers: () => ({ data: undefined, isLoading: false }),
  usePriceViolations: () => ({ data: undefined, isLoading: false }),
  useDeletedOffers: () => ({ data: undefined, isLoading: false }),
  useRestoreOffer: () => ({ mutate: jest.fn(), isPending: false }),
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

const offer = (id: string, title: string): AdminOfferItem =>
  ({
    _id: id,
    title,
    status: 'active',
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60 },
    totalQuantity: 5,
    soldQuantity: 0,
    reservedQuantity: 0,
    availableQuantity: 5,
    pickupRate: 0,
    categories: [],
    isActive: true,
    isFeaturedManual: false,
    isFeaturedAuto: false,
    isFeatured: false,
    createdAt: '2026-10-25T08:00:00.000Z',
    establishment: { name: 'Boulangerie Lac' },
  }) as unknown as AdminOfferItem;

/** `data` of the API's answer when every offer was changed. */
const ALL_DONE: ApiSchemas['BulkOfferActionResultDto'] = {
  processed: 2,
  failed: [],
  failedCount: 0,
  failedReasons: {},
};

beforeEach(() => {
  jest.clearAllMocks();
  rows = [
    offer('66a1b2c3d4e5f6789012ab01', 'Panier un'),
    offer('66a1b2c3d4e5f6789012ab02', 'Panier deux'),
  ];
});

function renderPage(locale: Locale): void {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale={locale} messages={MESSAGES[locale]} timeZone='Africa/Tunis'>
        <AdminOffersPage />
        <Toaster />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  for (const { title } of rows) {
    const row = screen.getByText(title).closest('tr');
    if (!row) throw new Error(`no row for ${title}`);
    fireEvent.click(
      within(row).getByRole('checkbox', { name: MESSAGES[locale].common.table.selectRow }),
    );
  }
}

describe.each(['en', 'fr', 'ar'] as const)('AdminOffersPage bulk error (%s)', locale => {
  const bulk = MESSAGES[locale].dashboard.adminOffers.bulk;
  const refusal = `${locale}: the service is down`;

  beforeEach(() => {
    mockPost
      .mockRejectedValueOnce({
        response: { status: 503, data: { code: 'SERVICE_UNAVAILABLE', message: refusal } },
      })
      .mockResolvedValueOnce({ data: { status: 200, message: 'OK', data: ALL_DONE } } as never);
  });

  it('hiding: goes once the next try goes through', async () => {
    renderPage(locale);

    fireEvent.click(screen.getByRole('button', { name: bulk.disable }));
    await screen.findByText(refusal);
    fireEvent.click(screen.getByRole('button', { name: bulk.disable }));

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(refusal)).not.toBeInTheDocument());
  });

  it('deleting: goes once the next try goes through', async () => {
    const t = createTranslator({
      locale,
      messages: MESSAGES[locale],
      namespace: 'dashboard.adminOffers.bulk',
    });
    renderPage(locale);
    fireEvent.click(screen.getByRole('button', { name: bulk.delete }));
    fireEvent.change(screen.getByLabelText(`${bulk.deleteReason} *`), {
      target: { value: 'Doublon' },
    });
    const confirm = within(screen.getByRole('dialog')).getByRole('button', {
      name: t('deleteDialog.confirm', { count: 2 }),
    });

    fireEvent.click(confirm);
    await screen.findByText(refusal);
    fireEvent.click(confirm);

    await waitFor(() => expect(mockPost).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.queryByText(refusal)).not.toBeInTheDocument());
  });
});
