import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';
import { SHOP_TRADING_BLOCK_CODES, type ApiSchemas } from '@foodwaste/shared';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';
import type { MyEstablishment } from '@/types/dashboard';

import { ShopStatusCard } from '../shop-status-card';

/**
 * The shop's own pause on the dashboard: whether it takes orders, Pause and
 * Resume through `PATCH /establishments/:id/orders/pause|resume`, the shop
 * read again after either, and a refusal in the server's words with its
 * reference.
 */

jest.mock('@/services/availability.service', () => ({
  availabilityService: { pauseShop: jest.fn(), resumeShop: jest.fn() },
}));
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMyEstablishment: jest.fn() },
}));

type Mocks = Record<string, jest.Mock>;
const mockShop = (
  jest.requireMock('@/services/availability.service') as { availabilityService: Mocks }
).availabilityService;
const mockDashboard = (
  jest.requireMock('@/services/dashboard.service') as { dashboardService: Mocks }
).dashboardService;

const MESSAGES = { en, fr, ar } as const;
type Locale = keyof typeof MESSAGES;
const copy = en.dashboard.shopStatus;

const envelope = <T,>(data: T) => ({ data: { status: 200, data, timestamp: '' } });
type OrdersState = ApiSchemas['ShopOrdersStateDto'];

/** What the server says of a shop taking orders (`ordersState`). */
const OPEN: OrdersState = {
  block: null,
  paused: false,
  pausedAt: null,
  publishingStopped: false,
  canPause: true,
  canResume: false,
};
const PAUSED_STATE: OrdersState = {
  ...OPEN,
  paused: true,
  pausedAt: '2026-12-03T10:15:00.000Z',
  canPause: false,
  canResume: true,
};
const shopWith = (ordersState: OrdersState): MyEstablishment => ({
  _id: 'shop-1',
  name: 'Boulangerie A',
  status: 'active',
  ordersState,
});
const SHOP = shopWith(OPEN);
const PAUSED = shopWith(PAUSED_STATE);

let intlErrors: IntlError[] = [];

beforeEach(() => {
  intlErrors = [];
  for (const fn of [...Object.values(mockShop), ...Object.values(mockDashboard)]) fn.mockReset();
});

afterEach(() => {
  expect(intlErrors).toEqual([]);
});

function renderCard(locale: Locale = 'en') {
  renderCardWith(locale);
}

function renderCardWith(locale: Locale = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <NextIntlClientProvider
      locale={locale}
      messages={MESSAGES[locale]}
      timeZone='Africa/Tunis'
      onError={error => intlErrors.push(error)}
    >
      <QueryClientProvider client={client}>
        <ShopStatusCard />
        <Toaster />
      </QueryClientProvider>
    </NextIntlClientProvider>,
  );
}

describe('the shop status card', () => {
  it('a shop taking orders can be paused, and then reads as paused', async () => {
    mockDashboard.getMyEstablishment
      .mockResolvedValueOnce(envelope([SHOP]))
      .mockResolvedValue(envelope([PAUSED]));
    mockShop.pauseShop.mockResolvedValue(
      envelope({ _id: 'shop-1', paused: true, offersChanged: 2 }),
    );
    renderCard();

    expect(await screen.findByText(copy.open)).toBeInTheDocument();
    // Named, so a merchant with several shops knows which one this switch stops.
    expect(screen.getByRole('heading', { name: 'Boulangerie A' })).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: copy.pause }));

    expect(await screen.findByRole('button', { name: copy.resume })).toBeInTheDocument();
    expect(mockShop.pauseShop).toHaveBeenCalledWith('shop-1');
    // The time it was paused on the shop's clock: 10:15 UTC is 11:15 in Tunis.
    expect(screen.getByText(/^Paused since .*11:15.*\. No new orders/)).toBeInTheDocument();
  });

  it('a paused shop resumes', async () => {
    mockDashboard.getMyEstablishment
      .mockResolvedValueOnce(envelope([PAUSED]))
      .mockResolvedValue(envelope([SHOP]));
    mockShop.resumeShop.mockResolvedValue(
      envelope({ _id: 'shop-1', paused: false, offersChanged: 1 }),
    );
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.resume }));

    expect(await screen.findByRole('button', { name: copy.pause })).toBeInTheDocument();
    expect(mockShop.resumeShop).toHaveBeenCalledWith('shop-1');
    expect(mockShop.pauseShop).not.toHaveBeenCalled();
  });

  it('a refused resume says why and its reference, and the shop stays paused', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([PAUSED]));
    mockShop.resumeShop.mockRejectedValue({
      isAxiosError: true,
      message: 'Request failed with status code 403',
      response: {
        status: 403,
        data: {
          status: 403,
          code: 'TRIAL_EXPIRED',
          message: 'Your subscription has expired. Renew it to continue.',
          errorId: 'ERR-SHOP-4',
        },
      },
    });
    renderCard();

    fireEvent.click(await screen.findByRole('button', { name: copy.resume }));

    expect(
      await screen.findByText('Your subscription has expired. Renew it to continue.'),
    ).toBeInTheDocument();
    expect(screen.getByText(/ERR-SHOP-4/)).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: copy.resume })).toBeEnabled());
  });

  it('a shop that did not load says so, and Retry reads it again', async () => {
    mockDashboard.getMyEstablishment
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockResolvedValue(envelope([SHOP]));
    renderCard();

    expect(await screen.findByText(copy.loadFailed)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText(copy.open)).toBeInTheDocument();
  });

  it('a merchant with no shop yet sees no card', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([]));
    renderCard();
    await waitFor(() => expect(mockDashboard.getMyEstablishment).toHaveBeenCalled());
    await waitFor(() => expect(screen.queryByRole('heading')).toBeNull());
    expect(screen.queryByRole('button')).toBeNull();
  });

  it.each([
    [null, 'missing'],
    ['', 'empty'],
    ['not a date', 'unparseable'],
  ])('a pause whose time is %s (%s) reads without a time', async (pausedAt, _kind) => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      envelope([shopWith({ ...PAUSED_STATE, pausedAt })]),
    );
    renderCard();
    expect(await screen.findByText(copy.pausedNoTime)).toBeInTheDocument();
    expect(screen.queryByText(/Paused since/)).toBeNull();
    expect(screen.getByRole('button', { name: copy.resume })).toBeEnabled();
  });

  describe('a shop the platform keeps from trading says why, and offers what the server accepts', () => {
    it.each(SHOP_TRADING_BLOCK_CODES)('%s', async block => {
      const words = copy.blocked[block];
      // The server accepts a pause on a blocked shop, and refuses its resume.
      for (const state of [
        { ...OPEN, block, canPause: true },
        { ...PAUSED_STATE, block, canResume: false },
      ]) {
        mockDashboard.getMyEstablishment.mockResolvedValue(envelope([shopWith(state)]));
        const { unmount } = renderCardWith();
        expect(await screen.findByText(words.label)).toBeInTheDocument();
        expect(screen.getByText(words.hint)).toBeInTheDocument();
        expect(screen.queryByText(copy.open)).toBeNull();
        expect(screen.queryByRole('button', { name: copy.resume })).toBeNull();
        if (state.canPause) {
          expect(screen.getByRole('button', { name: copy.pause })).toBeEnabled();
        } else {
          expect(screen.queryByRole('button', { name: copy.pause })).toBeNull();
        }
        unmount();
      }
    });
  });

  it('a shop the server lets neither pause nor resume shows no switch', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      envelope([shopWith({ ...OPEN, canPause: false })]),
    );
    renderCard();
    expect(await screen.findByText(copy.open)).toBeInTheDocument();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a shop read without its orders state (an older API) shows its name and no switch', async () => {
    const { ordersState: _dropped, ...older } = SHOP;
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([older]));
    renderCard();
    expect(await screen.findByRole('heading', { name: 'Boulangerie A' })).toBeInTheDocument();
    expect(screen.queryByText(copy.open)).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('a publishing stop today says nothing new goes on sale, and the pause still works', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      envelope([shopWith({ ...OPEN, publishingStopped: true })]),
    );
    renderCard();
    expect(await screen.findByText(copy.publishingStopped)).toBeInTheDocument();
    expect(screen.getByText(copy.open)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: copy.pause })).toBeEnabled();
  });

  it('no publishing stop, no line about it', async () => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([SHOP]));
    renderCard();
    expect(await screen.findByText(copy.open)).toBeInTheDocument();
    expect(screen.queryByText(copy.publishingStopped)).toBeNull();
  });

  it.each(['fr', 'ar'] as const)('a blocked shop reads in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      envelope([shopWith({ ...OPEN, block: 'TRIAL_EXPIRED' })]),
    );
    renderCard(locale);
    const words = MESSAGES[locale].dashboard.shopStatus.blocked.TRIAL_EXPIRED;
    expect(await screen.findByText(words.label)).toBeInTheDocument();
    expect(screen.getByText(words.hint)).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([PAUSED]));
    renderCard(locale);
    const words = MESSAGES[locale].dashboard.shopStatus;
    expect(await screen.findByRole('button', { name: words.resume })).toBeInTheDocument();
    expect(screen.getByText(words.paused)).toBeInTheDocument();
  });
});
