import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator, NextIntlClientProvider, type IntlError } from 'next-intl';
import { OfferStatus } from '@foodwaste/shared';

import {
  ADMIN_OFFER_STATUS,
  ADMIN_OFFER_STATUS_FILTER,
  adminOfferStatusView,
} from '@/components/dashboard/admin/admin-offer-status';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { AdminOfferItem } from '@/types/admin';

import AdminOffersPage from '../page';

/**
 * Every offer status reads as a word on the admin offers page. A paused or a
 * suspended offer had no `dashboard.adminOffers.status` entry, so its badge
 * showed a raw key, and the status filter could not pick either of them.
 */

jest.mock('@/lib/api-client', () => ({ apiClient: { post: jest.fn(), get: jest.fn() } }));

let rows: AdminOfferItem[] = [];
const idle = { mutate: jest.fn(), isPending: false };
jest.mock('@/hooks/use-admin', () => ({
  useBulkOfferAction: () => idle,
  useOfferStats: () => ({ data: undefined, isLoading: false }),
  useAdminOffers: () => ({ data: { data: rows, meta: { total: rows.length } }, isLoading: false }),
  useLowPickupOffers: () => ({ data: undefined, isLoading: false }),
  usePriceViolations: () => ({ data: undefined, isLoading: false }),
  useDeletedOffers: () => ({
    data: {
      data: [{ _id: 'gone-1', title: 'Panier parti', deletedAt: '2026-10-26T08:00:00.000Z' }],
    },
    isLoading: false,
  }),
  useRestoreOffer: () => idle,
  useOfferDetail: (id: string | null) => ({
    data: id ? rows.find(row => row._id === id) : undefined,
    isLoading: false,
  }),
  useExpiringOffers: () => ({ data: undefined, isLoading: false }),
  useTriggerAutoFeaturing: () => idle,
  useUpdateExpiredOffers: () => idle,
  useReserveOfferQuantity: () => idle,
  useCancelOfferReservation: () => idle,
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const STATUSES = Object.values(OfferStatus);

const offerIn = (status: string, index: number): AdminOfferItem =>
  ({
    _id: `66a1b2c3d4e5f6789012ab0${index}`,
    title: `Panier ${status}`,
    status,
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
    availableFrom: '2026-10-25T08:00:00.000Z',
    availableUntil: '2026-10-25T12:00:00.000Z',
    viewCount: 12,
    favoriteCount: 3,
    establishment: { name: 'Boulangerie Lac' },
    merchant: { email: 'shop@example.com' },
  }) as unknown as AdminOfferItem;

let intlErrors: IntlError[] = [];
beforeEach(() => {
  intlErrors = [];
  rows = STATUSES.map(offerIn);
});
afterEach(() => {
  // A missing label renders its key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function renderPage(locale: Locale) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={error => intlErrors.push(error)}
      >
        <AdminOffersPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** What the offer's sheet said in English whatever the language. */
const FORMER_ENGLISH = [
  'Featured',
  'Original',
  'Discounted',
  'Pickup Rate',
  'Favorites',
  'Establishment',
  'Merchant',
  'Available',
  'Created',
  'Categories',
  'surprise bag',
];

describe.each(['en', 'fr', 'ar'] as const)('in %s', (locale: Locale) => {
  const labels = MESSAGES[locale].dashboard.adminOffers.status as Record<string, string>;

  it.each(STATUSES)('a %s offer shows its status as a word', status => {
    renderPage(locale);

    const row = screen.getByText(`Panier ${status}`).closest('tr');
    if (!row) throw new Error(`no row for ${status}`);
    expect(labels[status]).toEqual(expect.any(String));
    expect(within(row).getByText(labels[status]!)).toBeInTheDocument();
    expect(within(row).queryByText(`status.${status}`)).toBeNull();
  });

  it.each(STATUSES)("a %s offer's sheet names its status", status => {
    renderPage(locale);
    fireEvent.click(screen.getByText(`Panier ${status}`));

    const sheet = within(screen.getByRole('dialog'));
    expect(sheet.getByText(labels[status]!)).toBeInTheDocument();
    expect(sheet.queryByText(status)).toBeNull();
  });

  it("the offer's sheet speaks the page language", () => {
    rows = [{ ...offerIn(OfferStatus.ACTIVE, 1), isFeaturedManual: true }];
    renderPage(locale);
    fireEvent.click(screen.getByText(`Panier ${OfferStatus.ACTIVE}`));

    const sheet = within(screen.getByRole('dialog'));
    const detail = MESSAGES[locale].dashboard.adminOffers.detail;
    for (const label of [detail.featured, detail.pickupRate, detail.establishment, detail.type]) {
      expect(sheet.getByText(label)).toBeInTheDocument();
    }
    expect(sheet.getByText(MESSAGES[locale].dashboard.offerTypes.surprise_bag)).toBeInTheDocument();
    if (locale !== 'en') {
      const text = screen.getByRole('dialog').textContent ?? '';
      for (const english of FORMER_ENGLISH) expect(text).not.toContain(english);
    }
  });

  it('a deleted offer with no reason says so in the page language', () => {
    renderPage(locale);
    const tabs = MESSAGES[locale].dashboard.adminOffers;
    fireEvent.mouseDown(screen.getByRole('tab', { name: tabs.tabs.deleted }));

    const row = screen.getByText('Panier parti').parentElement!;
    expect(row).toHaveTextContent(tabs.deletedNoReason);
    if (locale !== 'en') expect(row).not.toHaveTextContent('No reason');
  });

  it('names every status the filter offers', () => {
    const t = createTranslator({
      locale,
      messages: MESSAGES[locale],
      namespace: 'dashboard.adminOffers',
      onError: error => intlErrors.push(error),
    });
    for (const status of ADMIN_OFFER_STATUS_FILTER) {
      expect(t(ADMIN_OFFER_STATUS[status].labelKey)).toBe(labels[status]);
    }
  });
});

it('the filter offers every status once, a paused and a suspended offer among them', () => {
  expect([...ADMIN_OFFER_STATUS_FILTER].sort()).toEqual([...STATUSES].sort());
});

it('each status names its own label, not a neighbour’s', () => {
  for (const status of STATUSES) {
    expect(adminOfferStatusView(status)?.labelKey).toBe(`status.${status}`);
  }
});

it('a value that is no offer status has no view, rather than a raw key', () => {
  expect(adminOfferStatusView('archived')).toBeNull();
});
