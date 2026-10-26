import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';

import { apiClient } from '@/lib/api-client';
import en from '@/messages/en.json';

import AdminOffersPage from '../page';

import type { ApiSchemas } from '@foodwaste/shared';
import type { AdminOfferItem } from '@/types/admin';

/**
 * The backend-to-page seam of the admin bulk action. `admin-offers-bulk.test.tsx`
 * mocks `useBulkOfferAction` and hands the page a result it built itself, so
 * nothing there would notice the page reading a field the API does not send.
 * Here only the HTTP client is mocked: the request goes through the real
 * service and hook, and the API's answer is typed as the generated
 * `BulkOfferActionResultDto`, so a renamed field fails type-check here, and
 * a page reading the wrong field shows no reason, which fails the run.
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

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), dismiss: jest.fn() },
}));

const mockPost = apiClient.post as jest.MockedFunction<typeof apiClient.post>;
const t = en.dashboard.adminOffers.bulk;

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

const RESERVED = offer('66a1b2c3d4e5f6789012ab01', 'Panier reserve');
const STOPPED = offer('66a1b2c3d4e5f6789012ab02', 'Panier interrompu');
const DONE = offer('66a1b2c3d4e5f6789012ab03', 'Panier masque');

/** `data` of the API's answer, as the backend declares it. */
const ANSWER: ApiSchemas['BulkOfferActionResultDto'] = {
  processed: 1,
  failed: [RESERVED._id, STOPPED._id],
  failedCount: 2,
  failedReasons: {
    [RESERVED._id]: 'OFFER_HAS_RESERVATIONS',
    [STOPPED._id]: 'BULK_ACTION_INTERRUPTED',
  },
};

beforeEach(() => {
  jest.clearAllMocks();
  rows = [RESERVED, STOPPED, DONE];
  // The axios response: the backend envelope in `data`, the payload in its `data`.
  mockPost.mockResolvedValue({
    data: { status: 200, message: 'Bulk action "disable" completed', data: ANSWER },
  } as never);
});

const rowOf = (title: string): HTMLElement => {
  const row = screen.getByText(title).closest('tr');
  if (!row) {
    throw new Error(`no row for ${title}`);
  }
  return row;
};

it('reads each refusal reason from the answer the API sends, through the real hook', async () => {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider locale='en' messages={en} timeZone='Africa/Tunis'>
        <AdminOffersPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
  for (const { title } of rows) {
    fireEvent.click(
      within(rowOf(title)).getByRole('checkbox', { name: en.common.table.selectRow }),
    );
  }

  fireEvent.click(screen.getByRole('button', { name: t.disable }));

  const notice = await screen.findByRole('alert');
  expect(mockPost).toHaveBeenCalledWith('/admin/offers/bulk-action', {
    action: 'disable',
    offerIds: [RESERVED._id, STOPPED._id, DONE._id],
  });
  expect(
    within(notice)
      .getAllByRole('listitem')
      .map(li => li.textContent),
  ).toEqual([
    '1 was not done: the action stopped on an unexpected error. Check it and try again.',
    "1 is held by a customer's reservation: try again once that order is picked up or ends.",
  ]);
  expect(within(rowOf(RESERVED.title)).getByText(t.refused.badges.reserved)).toBeInTheDocument();
  expect(within(rowOf(STOPPED.title)).getByText(t.refused.badges.interrupted)).toBeInTheDocument();
  expect(within(rowOf(DONE.title)).getByRole('checkbox')).not.toBeChecked();
});
