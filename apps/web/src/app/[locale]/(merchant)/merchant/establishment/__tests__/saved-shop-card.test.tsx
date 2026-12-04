import { QueryClient } from '@tanstack/react-query';
import { fireEvent, screen, waitFor } from '@testing-library/react';

import { ShopStatusCard } from '@/components/dashboard/merchant/daily-bags/shop-status-card';
import { dashboardKeys } from '@/hooks/use-merchant-dashboard';
import en from '@/messages/en.json';
import { establishmentService } from '@/services/establishment.service';
import { apiResponse } from '@/test-support/api-response';
import { renderEstablishmentPage } from '@/test-support/establishment-page';
import { OPEN_ORDERS_STATE, myEstablishment } from '@/test-support/my-establishment-fixtures';
import type { MyEstablishment } from '@/types/dashboard';

/**
 * A save or a photo upload on the shop page answers the whole shop as
 * `my-establishment` sends it (`MyEstablishmentDto`, `ordersState` included).
 * The page shows that answer, and writes it into the cache the dashboard's
 * shop card reads, so the card shows the saved shop instead of the one read
 * up to ten minutes before.
 */

jest.mock('@/services/establishment.service', () => ({
  establishmentService: {
    getMyEstablishment: jest.fn(),
    updateEstablishment: jest.fn(),
    uploadImages: jest.fn(),
  },
}));
jest.mock('@/services/availability.service', () => ({
  availabilityService: { pauseShop: jest.fn(), resumeShop: jest.fn() },
}));
jest.mock('@/services/dashboard.service', () => ({
  dashboardService: { getMyEstablishment: jest.fn() },
}));

const getMine = jest.mocked(establishmentService.getMyEstablishment);
const update = jest.mocked(establishmentService.updateEstablishment);
const upload = jest.mocked(establishmentService.uploadImages);
const page = en.dashboard.merchantEstablishment;
const card = en.dashboard.shopStatus;

const SHOP: MyEstablishment = myEstablishment({
  _id: '507f1f77bcf86cd799439011',
  name: 'Boulangerie du Lac',
  description: 'Pain et viennoiseries du jour.',
  phoneNumber: '+21620123456',
});
const OTHER: MyEstablishment = myEstablishment({ _id: '507f1f77bcf86cd799439022', name: 'Lac 2' });
const PAUSED = {
  ...OPEN_ORDERS_STATE,
  paused: true,
  pausedAt: null,
  canPause: false,
  canResume: true,
};

/** The page and the dashboard's shop card over one cache already holding the shop. */
function renderWithCard() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(dashboardKeys.myEstablishments(), [SHOP, OTHER]);
  client.setQueryData(dashboardKeys.myEstablishment(), SHOP);
  return renderEstablishmentPage({ client, beside: <ShopStatusCard /> });
}

// The header and the form each carry a Save button; both run the same save.
const clickSave = () => {
  const [save] = screen.getAllByRole('button', { name: page.saveChanges });
  if (!save) throw new Error('no Save button');
  fireEvent.click(save);
};

beforeEach(() => {
  jest.clearAllMocks();
  getMine.mockResolvedValue(apiResponse([SHOP, OTHER]));
});

describe('the shop card after a change on the shop page', () => {
  it('a save shows the saved shop on the page and on the card', async () => {
    const saved = { ...SHOP, name: 'Boulangerie du Lac Nord', ordersState: PAUSED };
    update.mockResolvedValue(apiResponse(saved));
    const { client } = renderWithCard();
    expect(screen.getByRole('heading', { name: SHOP.name, level: 2 })).toBeInTheDocument();
    await screen.findByDisplayValue(SHOP.name);

    fireEvent.change(screen.getByLabelText(page.name), { target: { value: saved.name } });
    clickSave();

    expect(await screen.findByRole('heading', { name: saved.name, level: 2 })).toBeInTheDocument();
    expect(screen.getByText(card.paused)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: card.resume })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: saved.name, level: 1 })).toBeInTheDocument();
    // The other shop is left as it was; the single-shop query holds the answer.
    expect(client.getQueryData(dashboardKeys.myEstablishments())).toEqual([saved, OTHER]);
    expect(client.getQueryData(dashboardKeys.myEstablishment())).toEqual(saved);
  });

  it('a photo upload shows the shop it answers on the card', async () => {
    const saved = { ...SHOP, images: ['https://abc.supabase.co/a.jpg'], ordersState: PAUSED };
    upload.mockResolvedValue(apiResponse(saved));
    const { container, client } = renderWithCard();
    await screen.findByDisplayValue(SHOP.name);

    const input = container.querySelector<HTMLInputElement>('input[type="file"][accept^="image/"]');
    if (!input) throw new Error('no photo input');
    const photo = new File(['x'], 'shop.png', { type: 'image/png' });
    fireEvent.change(input, { target: { files: [photo] } });

    await waitFor(() => expect(upload).toHaveBeenCalledWith(SHOP._id, [photo]));
    expect(await screen.findByText(card.paused)).toBeInTheDocument();
    expect(client.getQueryData(dashboardKeys.myEstablishments())).toEqual([saved, OTHER]);
  });

  it('a refused save leaves the card and the cache as they were', async () => {
    update.mockRejectedValue(new Error('offline'));
    const { client } = renderWithCard();
    await screen.findByDisplayValue(SHOP.name);

    fireEvent.change(screen.getByLabelText(page.name), { target: { value: 'Autre nom' } });
    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await screen.findByText(page.error);
    expect(screen.getByRole('heading', { name: SHOP.name, level: 2 })).toBeInTheDocument();
    expect(client.getQueryData(dashboardKeys.myEstablishments())).toEqual([SHOP, OTHER]);
  });

  it('with nothing cached yet, a save writes no shop list', async () => {
    update.mockResolvedValue(apiResponse({ ...SHOP, name: 'Nouveau' }));
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    renderEstablishmentPage({ client });
    await screen.findByDisplayValue(SHOP.name);

    clickSave();

    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    await screen.findByRole('heading', { name: 'Nouveau', level: 1 });
    expect(client.getQueryData(dashboardKeys.myEstablishments())).toBeUndefined();
    expect(client.getQueryData(dashboardKeys.myEstablishment())).toBeUndefined();
  });
});
