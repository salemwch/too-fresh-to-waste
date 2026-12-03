import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider, type IntlError } from 'next-intl';
import { Toaster } from 'sonner';

import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import fr from '@/messages/fr.json';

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
const SHOP = {
  _id: 'shop-1',
  name: 'Boulangerie A',
  status: 'active',
  subscriptionStatus: 'trial',
};
const PAUSED = { ...SHOP, ordersPause: { at: '2026-12-03T10:15:00.000Z', by: 'user-1' } };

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
    ['', 'empty'],
    ['not a date', 'unparseable'],
    [undefined, 'missing'],
  ])('a pause whose time is %s (%s) reads without a time', async (at, _kind) => {
    mockDashboard.getMyEstablishment.mockResolvedValue(
      envelope([{ ...SHOP, ordersPause: { ...(at === undefined ? {} : { at }), by: 'user-1' } }]),
    );
    renderCard();
    expect(await screen.findByText(copy.pausedNoTime)).toBeInTheDocument();
    expect(screen.queryByText(/Paused since/)).toBeNull();
    expect(screen.getByRole('button', { name: copy.resume })).toBeEnabled();
  });

  describe('a shop the platform keeps from trading shows why, and no switch the server refuses', () => {
    const PAST = '2020-01-01T00:00:00.000Z';
    const FUTURE = '2099-01-01T00:00:00.000Z';
    it.each([
      ['awaiting approval', { status: 'pending' }, copy.blocked.pending],
      ['suspended', { status: 'suspended' }, copy.blocked.suspended],
      ['rejected', { status: 'rejected' }, copy.blocked.rejected],
      ['inactive', { status: 'inactive' }, copy.blocked.inactive],
      [
        'a suspended subscription',
        { subscriptionStatus: 'suspended' },
        copy.blocked.subscriptionEnded,
      ],
      ['a trial that ended', { trialEndsAt: PAST }, copy.blocked.subscriptionEnded],
      [
        'a paid period that ended',
        { subscriptionStatus: 'paid', subscriptionExpiresAt: PAST },
        copy.blocked.subscriptionEnded,
      ],
      [
        'a paid plan with no period end',
        { subscriptionStatus: 'paid' },
        copy.blocked.subscriptionEnded,
      ],
    ] as const)('%s', async (_name, over, words) => {
      for (const paused of [false, true]) {
        mockDashboard.getMyEstablishment.mockResolvedValue(
          envelope([{ ...(paused ? PAUSED : SHOP), ...over }]),
        );
        const { unmount } = renderCardWith();
        expect(await screen.findByText(words.label)).toBeInTheDocument();
        expect(screen.getByText(words.hint)).toBeInTheDocument();
        expect(screen.queryByText(copy.open)).toBeNull();
        // Resume is refused while the platform stops the shop; a pause would stop nothing.
        expect(screen.queryByRole('button')).toBeNull();
        unmount();
      }
    });

    it.each([
      ['a trial still running', { trialEndsAt: FUTURE }],
      ['a trial with no end date', {}],
      [
        'a paid period still running',
        { subscriptionStatus: 'paid', subscriptionExpiresAt: FUTURE },
      ],
    ] as const)('%s takes orders', async (_name, over) => {
      mockDashboard.getMyEstablishment.mockResolvedValue(envelope([{ ...SHOP, ...over }]));
      renderCard();
      expect(await screen.findByText(copy.open)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: copy.pause })).toBeEnabled();
    });
  });

  it('a publishing stop today says nothing new goes on sale, and the pause still works', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-03T10:00:00Z'), advanceTimers: true });
    try {
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([{ ...SHOP, publishingStop: { date: '2026-12-03' } }]),
      );
      renderCard();
      expect(await screen.findByText(copy.publishingStopped)).toBeInTheDocument();
      expect(screen.getByText(copy.open)).toBeInTheDocument();
      expect(screen.getByRole('button', { name: copy.pause })).toBeEnabled();
    } finally {
      jest.useRealTimers();
    }
  });

  it("yesterday's publishing stop has ended by itself", async () => {
    jest.useFakeTimers({ now: new Date('2026-12-03T10:00:00Z'), advanceTimers: true });
    try {
      mockDashboard.getMyEstablishment.mockResolvedValue(
        envelope([{ ...SHOP, publishingStop: { date: '2026-12-02' } }]),
      );
      renderCard();
      expect(await screen.findByText(copy.open)).toBeInTheDocument();
      expect(screen.queryByText(copy.publishingStopped)).toBeNull();
    } finally {
      jest.useRealTimers();
    }
  });

  it.each(['fr', 'ar'] as const)('a blocked shop reads in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([{ ...SHOP, status: 'pending' }]));
    renderCard(locale);
    const words = MESSAGES[locale].dashboard.shopStatus;
    expect(await screen.findByText(words.blocked.pending.label)).toBeInTheDocument();
    expect(screen.getByText(words.blocked.pending.hint)).toBeInTheDocument();
  });

  it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([PAUSED]));
    renderCard(locale);
    const words = MESSAGES[locale].dashboard.shopStatus;
    expect(await screen.findByRole('button', { name: words.resume })).toBeInTheDocument();
    expect(screen.getByText(words.paused)).toBeInTheDocument();
  });
});
