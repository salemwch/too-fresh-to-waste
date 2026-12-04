import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

import { MerchantOffersView } from '../offers-page';

import { myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MerchantOffer, UpdateOfferPayload } from '@/types/dashboard';

/**
 * A failed action on the merchant offers page says why. Each action (publish,
 * mark sold out, cancel, delete, edit, reactivate) used to fail silently: the
 * list stayed as it was and nothing on the page said the change was refused.
 *
 * The server's message arrives in the page's language (the API client sends
 * Accept-Language) and is shown as is; a failure with no message (no answer,
 * or a proxy's HTML page) shows the translated fallback, never the Axios text.
 * Driven through the real hooks and TanStack Query, with only the HTTP service
 * replaced, and the real toaster rendering what the merchant sees.
 */

jest.mock('@/services/dashboard.service', () => ({
  dashboardService: {
    getMerchantOffers: jest.fn(),
    getMyEstablishment: jest.fn(),
    updateOfferStatus: jest.fn(),
    deleteOffer: jest.fn(),
    reactivateOffer: jest.fn(),
    updateOffer: jest.fn(),
    getOfferShortcuts: jest.fn(),
  },
}));
// The hooks module reads the service when it loads, before this file's own
// constants exist, so the mock is built in the factory and fetched here.
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as {
    dashboardService: Record<
      | 'getMerchantOffers'
      | 'getMyEstablishment'
      | 'updateOfferStatus'
      | 'deleteOffer'
      | 'reactivateOffer'
      | 'updateOffer'
      | 'getOfferShortcuts',
      jest.Mock
    >;
  }
).dashboardService;

// Not under test, and each pulls in its own services.
jest.mock('../one-off-offer-panel', () => ({ OneOffOfferPanel: () => null }));
// Under test in daily-bags/__tests__/bag-listings-section.test.tsx.
jest.mock('../daily-bags/bag-listings-section', () => ({ BagListingsSection: () => null }));
jest.mock('@/components/dashboard/organization/location-switcher', () => ({
  LocationSwitcher: () => null,
}));
jest.mock('@/components/dashboard/merchant/edit-offer-modal', () => ({
  EditOfferModal: ({ onConfirm }: { onConfirm: (payload: UpdateOfferPayload) => void }) => (
    <button type='button' onClick={() => onConfirm({ title: 'Panier corrige' })}>
      save edit
    </button>
  ),
}));
// The card's menus and confirmations are its own; the page wires its actions.
jest.mock('../offer-card', () => ({
  OfferCard: (props: Record<string, () => void>) => (
    <div>
      {['onPublish', 'onMarkSoldOut', 'onCancelOffer', 'onDelete', 'onReactivate', 'onEdit'].map(
        action => (
          <button key={action} type='button' onClick={props[action]}>
            card {action}
          </button>
        ),
      )}
    </div>
  ),
}));

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;

const OFFER: MerchantOffer = {
  id: 'offer-1',
  title: 'Panier du jour',
  type: 'surprise_bag',
  pricing: { originalPrice: 20, discountedPrice: 8 } as MerchantOffer['pricing'],
  totalQuantity: 5,
  availableQuantity: 5,
  availableFrom: '2026-10-25T08:00:00.000Z',
  availableUntil: '2026-10-25T12:00:00.000Z',
  status: 'expired',
  isFeatured: false,
  establishment: { name: 'Boulangerie A' },
  ctaState: 'available',
};

/** What a refused request looks like to the page: an Axios error carrying the API's body. */
const refusedWith = (message: string) => ({
  isAxiosError: true,
  message: 'Request failed with status code 400',
  response: { status: 400, data: { status: 400, code: 'OFFER_HAS_RESERVATIONS', message } },
});
const NO_ANSWER = { isAxiosError: true, message: 'Network Error' };
const PROXY_PAGE = {
  isAxiosError: true,
  message: 'Request failed with status code 502',
  response: { status: 502, data: '<html><body>Bad gateway</body></html>' },
};

type Action = 'publish' | 'soldOut' | 'cancel' | 'delete' | 'edit' | 'reactivate';

/** Each action: the service call it makes, and how the merchant triggers it. */
const ACTIONS: Record<Action, { call: keyof typeof mockDashboard; trigger: (l: Locale) => void }> =
  {
    publish: { call: 'updateOfferStatus', trigger: () => click('card onPublish') },
    soldOut: { call: 'updateOfferStatus', trigger: () => click('card onMarkSoldOut') },
    cancel: { call: 'updateOfferStatus', trigger: () => click('card onCancelOffer') },
    delete: { call: 'deleteOffer', trigger: () => click('card onDelete') },
    edit: {
      call: 'updateOffer',
      trigger: () => {
        click('card onEdit');
        click('save edit');
      },
    },
    reactivate: {
      call: 'reactivateOffer',
      trigger: locale => {
        click('card onReactivate');
        const dialog = screen.getByRole('dialog');
        const s = MESSAGES[locale].dashboard.merchantOffers;
        // Tomorrow, so the window is never "already over" whatever the clock says.
        fireEvent.click(within(dialog).getByRole('button', { name: s.tomorrow }));
        fireEvent.click(within(dialog).getByRole('button', { name: s.reactivate }));
      },
    },
  };

function click(name: string): void {
  fireEvent.click(screen.getByRole('button', { name }));
}

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of Object.values(mockDashboard)) {
    fn.mockReset();
  }
  mockDashboard.getMerchantOffers.mockResolvedValue({
    data: {
      data: [OFFER],
      meta: { page: 1, limit: 10, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
    },
  });
  mockDashboard.getMyEstablishment.mockResolvedValue({
    data: { data: [myEstablishment({ _id: 'est-1', subscriptionStatus: 'paid' })] },
  });
  mockDashboard.getOfferShortcuts.mockResolvedValue({
    data: { data: { usual: [], yesterday: [], truncated: false } },
  });
});

afterEach(() => {
  document.documentElement.removeAttribute('dir');
  // A missing message renders a key path and reports here; none may.
  expect(intlErrors.map(e => e.message)).toEqual([]);
});

/** The page in `locale`, in that locale's direction, with its list loaded. */
async function renderPage(locale: Locale): Promise<void> {
  mountPage(locale);
  await screen.findByRole('button', { name: 'card onPublish' });
}

/** The page in `locale`, in that locale's direction, without waiting for anything. */
function mountPage(locale: Locale): void {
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
        onError={error => intlErrors.push(error)}
      >
        <div dir={dir}>
          <MerchantOffersView />
          <Toaster closeButton />
        </div>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

/** The toast list sonner renders, which takes the document's direction. */
const toastList = (): HTMLElement => {
  const list = document.querySelector<HTMLElement>('[data-sonner-toaster]');
  if (!list) throw new Error('no toaster');
  return list;
};

describe.each(['en', 'fr', 'ar'] as const)('failed offer actions (%s)', locale => {
  const fallback = MESSAGES[locale].dashboard.merchantOffers.actionFailed;

  it.each(Object.keys(ACTIONS) as Action[])(
    '%s: shows the server message, in the page direction',
    async action => {
      const message = `${locale}: refused by the server (${action})`;
      mockDashboard[ACTIONS[action].call].mockRejectedValue(refusedWith(message));
      await renderPage(locale);

      ACTIONS[action].trigger(locale);

      expect(await screen.findByText(message)).toBeInTheDocument();
      expect(toastList()).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      expect(screen.queryByText(/Request failed/)).not.toBeInTheDocument();
      expect(mockDashboard[ACTIONS[action].call]).toHaveBeenCalledTimes(1);
    },
  );

  it.each(Object.keys(ACTIONS) as Action[])(
    '%s: no answer at all shows the translated fallback, not the network error',
    async action => {
      mockDashboard[ACTIONS[action].call].mockRejectedValue(NO_ANSWER);
      await renderPage(locale);

      ACTIONS[action].trigger(locale);

      expect(await screen.findByText(fallback)).toBeInTheDocument();
      expect(screen.queryByText('Network Error')).not.toBeInTheDocument();
    },
  );

  it('a proxy error page is not shown: the translated fallback is', async () => {
    mockDashboard.updateOfferStatus.mockRejectedValue(PROXY_PAGE);
    await renderPage(locale);

    ACTIONS.publish.trigger(locale);

    expect(await screen.findByText(fallback)).toBeInTheDocument();
    expect(screen.queryByText(/Bad gateway|status code/)).not.toBeInTheDocument();
  });

  it('a failed reactivation keeps the dialog open, so the merchant can change and retry', async () => {
    mockDashboard.reactivateOffer.mockRejectedValue(refusedWith('still reserved'));
    await renderPage(locale);

    ACTIONS.reactivate.trigger(locale);

    expect(await screen.findByText('still reserved')).toBeInTheDocument();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('a second failure replaces the first toast instead of stacking', async () => {
    mockDashboard.updateOfferStatus
      .mockRejectedValueOnce(refusedWith('first refusal'))
      .mockRejectedValueOnce(refusedWith('second refusal'));
    await renderPage(locale);

    ACTIONS.publish.trigger(locale);
    await screen.findByText('first refusal');
    ACTIONS.cancel.trigger(locale);

    expect(await screen.findByText('second refusal')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByText('first refusal')).not.toBeInTheDocument());
  });

  // L1-24: the error toast stays until dismissed, so nothing took it down
  // when the merchant's next try went through; it sat beside the result.
  it.each(Object.keys(ACTIONS) as Action[])(
    '%s: the error goes once the next try goes through',
    async action => {
      const { call } = ACTIONS[action];
      mockDashboard[call]
        .mockRejectedValueOnce(refusedWith(`${locale}: refused (${action})`))
        .mockResolvedValueOnce({ data: { data: {} } });
      await renderPage(locale);

      ACTIONS[action].trigger(locale);
      await screen.findByText(`${locale}: refused (${action})`);
      ACTIONS[action].trigger(locale);

      await waitFor(() => expect(mockDashboard[call]).toHaveBeenCalledTimes(2));
      await waitFor(() =>
        expect(screen.queryByText(`${locale}: refused (${action})`)).not.toBeInTheDocument(),
      );
    },
  );

  it('a successful action shows no error', async () => {
    mockDashboard.updateOfferStatus.mockResolvedValue({ data: { data: {} } });
    await renderPage(locale);

    ACTIONS.publish.trigger(locale);

    await waitFor(() => expect(mockDashboard.updateOfferStatus).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(fallback)).not.toBeInTheDocument();
  });

  it('the list failing to load shows no technical text', async () => {
    mockDashboard.getMerchantOffers.mockRejectedValue({
      isAxiosError: true,
      message: 'Request failed with status code 500',
      response: { status: 500, data: '<html>oops</html>' },
    });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider
          locale={locale}
          messages={MESSAGES[locale]}
          timeZone='Africa/Tunis'
          onError={error => intlErrors.push(error)}
        >
          <MerchantOffersView />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );

    expect(
      await screen.findByText(MESSAGES[locale].dashboard.merchantOffers.errorLoading),
    ).toBeInTheDocument();
    expect(screen.queryByText(/status code|oops/)).not.toBeInTheDocument();
  });

  describe('the list failing to load can be asked for again (DESIGN.md §15.4)', () => {
    const { errorLoading } = MESSAGES[locale].dashboard.merchantOffers;
    const retry = MESSAGES[locale].common.retry;
    const loaded = {
      data: {
        data: [OFFER],
        meta: { page: 1, limit: 10, total: 1, totalPages: 1, hasNext: false, hasPrev: false },
      },
    };

    /**
     * The list request (not the per-status counts, which ask for one row)
     * fails `failures` times, then answers.
     */
    function listFails(failures: number): void {
      let left = failures;
      mockDashboard.getMerchantOffers.mockImplementation((_page: number, limit: number) => {
        if (limit > 1 && left > 0) {
          left -= 1;
          return Promise.reject(NO_ANSWER);
        }
        return Promise.resolve(loaded);
      });
    }

    const listRequests = (): number =>
      mockDashboard.getMerchantOffers.mock.calls.filter(([, limit]) => Number(limit) > 1).length;

    it('retry loads it, in the page direction', async () => {
      listFails(1);
      mountPage(locale);

      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent(errorLoading);
      expect(alert.closest('[dir]')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr');
      fireEvent.click(within(alert).getByRole('button', { name: retry }));

      expect(await screen.findByRole('button', { name: 'card onPublish' })).toBeInTheDocument();
      expect(screen.queryByText(errorLoading)).not.toBeInTheDocument();
      expect(listRequests()).toBe(2);
    });

    it('a retry that fails again keeps the error and the retry, never a blank list', async () => {
      listFails(2);
      mountPage(locale);

      const alert = await screen.findByRole('alert');
      fireEvent.click(within(alert).getByRole('button', { name: retry }));

      await waitFor(() => expect(listRequests()).toBe(2));
      const again = await screen.findByRole('alert');
      expect(again).toHaveTextContent(errorLoading);
      await waitFor(() => expect(within(again).getByRole('button', { name: retry })).toBeEnabled());
      expect(screen.queryByText('Network Error')).not.toBeInTheDocument();
    });
  });
});
