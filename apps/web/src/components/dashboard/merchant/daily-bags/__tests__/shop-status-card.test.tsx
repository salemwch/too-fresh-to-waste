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
const SHOP = { _id: 'shop-1', name: 'Boulangerie A', status: 'active' };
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
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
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
    // The time it was paused, in the reader's clock (UTC under Jest), not left blank.
    expect(screen.getByText(/^Paused since .*10:15.*\. No new orders/)).toBeInTheDocument();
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

  it.each(['fr', 'ar'] as const)('reads in %s', async locale => {
    mockDashboard.getMyEstablishment.mockResolvedValue(envelope([PAUSED]));
    renderCard(locale);
    const words = MESSAGES[locale].dashboard.shopStatus;
    expect(await screen.findByRole('button', { name: words.resume })).toBeInTheDocument();
    expect(screen.getByText(words.paused)).toBeInTheDocument();
  });
});
