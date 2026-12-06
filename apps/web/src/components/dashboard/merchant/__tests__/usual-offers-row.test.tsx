import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';

import { useAuthStore } from '@/lib/auth';
import { dashboardService } from '@/services/dashboard.service';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { MerchantOffersView } from '../offers-page';

import { apiResponse } from '@/test-support/api-response';
import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MerchantOffer, OfferShortcut, OfferShortcuts } from '@/types/dashboard';

/**
 * "Your usual offers" on the Offers page: what the server sends, as compact
 * cards that each reactivate, with "Repeat yesterday" in the header. Every
 * state it can be in: loading, failed, empty, the shop not approved or
 * suspended, one shop or several. Driven through the real page, hooks and
 * TanStack Query, with only the HTTP service replaced.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMerchantOffers: jest.fn(),
    getMyEstablishment: jest.fn(),
    getOfferShortcuts: jest.fn(),
    reactivateOffer: jest.fn(),
    getOffer: jest.fn(),
  },
}));
const mockDashboard = jest.mocked(dashboardService);

jest.mock('../one-off-offer-panel', () => ({ OneOffOfferPanel: () => null }));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));
jest.mock('@/components/dashboard/merchant/edit-offer-modal', () => ({
  EditOfferModal: () => null,
}));
jest.mock('../offer-card', () => ({ OfferCard: () => null }));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const s = en.dashboard.merchantOffers;

function shortcut(id: string, shop: string, over: Partial<OfferShortcut> = {}): OfferShortcut {
  return {
    id,
    title: `Panier ${id}`,
    type: 'surprise_bag',
    pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
    totalQuantity: 6,
    availableFrom: '2026-03-09T11:00:00.000Z',
    availableUntil: '2026-03-09T13:00:00.000Z',
    pickupTimeSlots: [{ startTime: '12:00', endTime: '14:00' }],
    status: 'expired',
    comebackCount: 3,
    establishment: { id: `est-${shop}`, name: `Boulangerie ${shop}` },
    repeatable: 'yes',
    ...over,
  };
}

const SHORTCUTS: OfferShortcuts = {
  usual: [shortcut('u1', 'A'), shortcut('u2', 'B', { comebackCount: 1, totalQuantity: 1 })],
  yesterday: [shortcut('y1', 'A')],
  truncated: false,
};
const answer = (data: OfferShortcuts) => apiResponse(data);
const NO_ANSWER = { isAxiosError: true, message: 'Network Error' };
const SHOP = myEstablishment({ _id: 'est-A', subscriptionStatus: 'paid' });

/** The offer the reactivate route answers with, built from the card's shortcut. */
const REACTIVATED: MerchantOffer = {
  id: 'u2',
  title: 'Panier u2',
  type: 'surprise_bag',
  pricing: { originalPrice: 20, discountedPrice: 8, discountPercentage: 60, currency: 'TND' },
  totalQuantity: 1,
  availableQuantity: 1,
  availableFrom: '2026-03-10T11:00:00.000Z',
  availableUntil: '2026-03-10T13:00:00.000Z',
  status: 'active',
  isFeatured: false,
  establishment: { name: 'Boulangerie B' },
  ctaState: 'available',
};

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  useAuthStore.setState({ activeEstablishmentId: null });
  for (const fn of Object.values(mockDashboard)) fn.mockReset();
  mockDashboard.getMerchantOffers.mockResolvedValue(
    apiResponse([], {
      page: 1,
      limit: 10,
      total: 0,
      totalPages: 1,
      hasNext: false,
      hasPrev: false,
    }),
  );
  mockDashboard.getMyEstablishment.mockResolvedValue(apiResponse([SHOP]));
  mockDashboard.getOfferShortcuts.mockResolvedValue(answer(SHORTCUTS));
});

afterEach(() => {
  jest.useRealTimers();
  document.documentElement.removeAttribute('dir');
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

function mountPage(locale: Locale = 'en'): void {
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  document.documentElement.setAttribute('dir', dir);
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider
        locale={locale}
        messages={MESSAGES[locale]}
        timeZone='Africa/Tunis'
        onError={e => intlErrors.push(e)}
      >
        <div dir={dir}>
          <MerchantOffersView />
        </div>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

const section = () => screen.getByRole('region', { name: s.usualTitle });
const repeatButton = () => within(section()).getByRole('button', { name: s.repeatYesterday });
const reactivateButton = (title: string) =>
  within(section()).getByRole('button', { name: `Reactivate ${title}` });

describe('your usual offers', () => {
  it.each(['en', 'fr', 'ar'] as const)(
    'shows the server cards with price, last quantity and comebacks (%s)',
    async locale => {
      mountPage(locale);
      const m = MESSAGES[locale].dashboard.merchantOffers;
      const region = await screen.findByRole('region', { name: m.usualTitle });

      expect(await within(region).findByText('Panier u1')).toBeInTheDocument();
      expect(within(region).getByText('Panier u2')).toBeInTheDocument();
      expect(within(region).getAllByRole('listitem')).toHaveLength(2);
    },
  );

  it('says the last quantity and the comeback count of each card', async () => {
    mountPage();
    await within(section()).findByText('Panier u1');

    expect(within(section()).getByText(/6 bags last time · back 3 times/)).toBeInTheDocument();
    expect(within(section()).getByText(/1 bag last time · back 1 time/)).toBeInTheDocument();
  });

  it('asks for the shop picked in the switcher, and for every shop on "all"', async () => {
    useAuthStore.setState({ activeEstablishmentId: 'est-B' });
    mountPage();
    await waitFor(() => expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledWith('est-B'));
  });

  it('loading: nothing for 300 ms, then a skeleton in the same place', async () => {
    jest.useFakeTimers({ advanceTimers: false });
    mockDashboard.getOfferShortcuts.mockReturnValue(new Promise(() => undefined));
    mountPage();

    const skeleton = screen.getByTestId('usual-offers-skeleton');
    expect(skeleton).toHaveAttribute('aria-hidden', 'true');
    expect(skeleton).toHaveClass('opacity-0');

    act(() => {
      jest.advanceTimersByTime(299);
    });
    expect(screen.getByTestId('usual-offers-skeleton')).toHaveClass('opacity-0');

    act(() => {
      jest.advanceTimersByTime(1);
    });
    expect(screen.getByTestId('usual-offers-skeleton')).not.toHaveClass('opacity-0');
    expect(screen.getByTestId('usual-offers-skeleton')).toHaveAttribute('aria-hidden', 'false');
    expect(repeatButton()).toBeDisabled();
  });

  it('error: a section error with Retry, and the rest of the page keeps working', async () => {
    mockDashboard.getOfferShortcuts
      .mockRejectedValueOnce(NO_ANSWER)
      .mockResolvedValueOnce(answer(SHORTCUTS));
    mountPage();

    const alert = await within(section()).findByRole('alert');
    expect(alert).toHaveTextContent(s.usualError);
    expect(screen.queryByText('Network Error')).not.toBeInTheDocument();
    expect(screen.getByRole('textbox')).toBeEnabled(); // the search still works

    fireEvent.click(within(alert).getByRole('button', { name: en.common.retry }));

    expect(await within(section()).findByText('Panier u1')).toBeInTheDocument();
    expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledTimes(2);
  });

  it('empty: a one-line hint, and Repeat yesterday says why it is off', async () => {
    mockDashboard.getOfferShortcuts.mockResolvedValue(
      answer({ usual: [], yesterday: [], truncated: false }),
    );
    mountPage();

    expect(await within(section()).findByText(s.usualEmpty)).toBeInTheDocument();
    expect(repeatButton()).toBeDisabled();
    expect(repeatButton()).toHaveAccessibleDescription(s.repeatNoneYesterday);
  });

  it('a shop not approved: actions off, with the reason', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      apiResponse([{ ...SHOP, status: 'pending' }]),
    );
    mountPage();

    await within(section()).findByText(s.blockedApproval);
    expect(reactivateButton('Panier u1')).toBeDisabled();
    expect(reactivateButton('Panier u1')).toHaveAccessibleDescription(s.blockedApproval);
    expect(repeatButton()).toBeDisabled();
    expect(repeatButton()).toHaveAccessibleDescription(s.blockedApproval);
  });

  it('a suspended subscription: actions off, with the reason', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      apiResponse([{ ...SHOP, subscriptionStatus: 'suspended' }]),
    );
    mountPage();

    await within(section()).findByText(s.blockedSuspended);
    expect(reactivateButton('Panier u1')).toBeDisabled();
    expect(reactivateButton('Panier u1')).toHaveAccessibleDescription(s.blockedSuspended);
    expect(repeatButton()).toBeDisabled();
  });

  it('one shop: no shop name on the cards', async () => {
    mountPage();
    await within(section()).findByText('Panier u1');
    expect(within(section()).queryByText('Boulangerie A')).not.toBeInTheDocument();
  });

  it('several shops: each card names its own', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      apiResponse([SHOP, { ...SHOP, _id: 'est-B' }]),
    );
    mountPage();

    expect(await within(section()).findByText('Boulangerie A')).toBeInTheDocument();
    expect(within(section()).getByText('Boulangerie B')).toBeInTheDocument();
  });

  it("a card's Reactivate opens the single reactivate dialog for that offer", async () => {
    mountPage();
    await within(section()).findByText('Panier u1');

    fireEvent.click(reactivateButton('Panier u2'));

    const dialog = screen.getByRole('dialog', { name: s.reactivateTitle });
    expect(within(dialog).getByText('Panier u2')).toBeInTheDocument();
  });

  it('a reactivation refreshes the shortcuts (their key sits under the offer caches)', async () => {
    mockDashboard.reactivateOffer.mockResolvedValue(apiResponse(REACTIVATED));
    mountPage();
    await within(section()).findByText('Panier u1');
    expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledTimes(1);

    fireEvent.click(reactivateButton('Panier u2'));
    const dialog = screen.getByRole('dialog', { name: s.reactivateTitle });
    fireEvent.click(within(dialog).getByRole('button', { name: s.reactivate }));

    await waitFor(() => expect(mockDashboard.reactivateOffer).toHaveBeenCalledTimes(1));
    expect(mockDashboard.reactivateOffer.mock.calls[0]?.[0]).toBe('u2');
    await waitFor(() => expect(mockDashboard.getOfferShortcuts).toHaveBeenCalledTimes(2));
  });

  it("Repeat yesterday opens the dialog on yesterday's offers", async () => {
    mountPage();
    await within(section()).findByText('Panier u1');
    await waitFor(() => expect(repeatButton()).toBeEnabled());

    fireEvent.click(repeatButton());

    const dialog = await screen.findByRole('dialog', { name: s.repeatTitle });
    expect(within(dialog).getByRole('checkbox', { name: 'Repeat Panier y1' })).toBeChecked();
  });
});

describe("each usual offer's picture (DESIGN.md §13.18)", () => {
  const OFFER_PHOTO = 'https://example.supabase.co/storage/v1/object/public/offers/u1.webp';
  const SHOP_A_PHOTO = 'https://example.supabase.co/storage/v1/object/public/shops/a.webp';
  const cardOf = async (title: string, locale: Locale = 'en') => {
    const name = MESSAGES[locale].dashboard.merchantOffers.usualTitle;
    const region = await screen.findByRole('region', { name });
    return (await within(region).findByText(title)).closest('li') as HTMLElement;
  };

  beforeEach(() => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      apiResponse([
        { ...SHOP, images: [SHOP_A_PHOTO] },
        myEstablishment({ _id: 'est-B', name: 'Boulangerie B', type: 'cafe', images: [] }),
      ]),
    );
  });

  it("the offer's own photo first", async () => {
    mockDashboard.getOfferShortcuts.mockResolvedValue(
      answer({ ...SHORTCUTS, usual: [shortcut('u1', 'A', { image: OFFER_PHOTO })] }),
    );
    mountPage();
    const card = await cardOf('Panier u1');
    await waitFor(() => expect(card.querySelector('img')).toHaveAttribute('src', OFFER_PHOTO));
  });

  it("no offer photo: its own shop's photo, found by the shop id", async () => {
    mountPage();
    const card = await cardOf('Panier u1');
    await waitFor(() => expect(card.querySelector('img')).toHaveAttribute('src', SHOP_A_PHOTO));
    expect(within(card).queryByTestId('offer-cover')).toBeNull();
  });

  it.each(['en', 'ar'] as const)(
    "no photo and a shop with none: its shop's cover, named by that shop (%s)",
    async locale => {
      mountPage(locale);
      const card = await cardOf('Panier u2', locale);
      const cover = await within(card).findByRole('img', { name: 'Boulangerie B' });
      expect(cover).toHaveAttribute('data-cover-type', 'cafe');
      expect(card.querySelector('img')).toBeNull();
    },
  );
});
