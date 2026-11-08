/**
 * What the merchant Offers page puts on the wire for `GET /offers/my-offers`.
 * The route validates its query strictly, so a parameter sent under the wrong
 * name is a 400 and one dropped is a filter silently gone; the page tests
 * replace this service, so this is where the names are held.
 */
import { apiClient } from '@/lib/api-client';

import { dashboardService } from '../dashboard.service';

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn() },
}));

const get = apiClient.get as jest.Mock;

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ data: { data: [] } });
});

const sentParams = (): Record<string, unknown> =>
  (get.mock.calls.at(-1)?.[1] as { params: Record<string, unknown> }).params;

it('sends the search, type and sort under the names the route takes', async () => {
  await dashboardService.getMerchantOffers(2, 10, 'expired', 'est-1', {
    search: 'croissant',
    type: 'meal_deal',
    sortBy: 'pricing.discountedPrice',
    sortOrder: 'asc',
  });

  expect(get).toHaveBeenCalledWith('/offers/my-offers', expect.anything());
  expect(sentParams()).toEqual({
    page: 2,
    limit: 10,
    status: 'expired',
    establishmentId: 'est-1',
    search: 'croissant',
    type: 'meal_deal',
    sortBy: 'pricing.discountedPrice',
    sortOrder: 'asc',
  });
});

it('sends nothing for a filter that is not set, so the default list is unchanged', async () => {
  await dashboardService.getMerchantOffers(1, 10);
  expect(sentParams()).toEqual({ page: 1, limit: 10 });
});

it('an empty search is not sent (the route would search for nothing)', async () => {
  await dashboardService.getMerchantOffers(1, 10, undefined, 'all', { search: '' });
  expect(sentParams()).toEqual({ page: 1, limit: 10 });
});

describe('GET /offers/my-offers/shortcuts', () => {
  it('names the shop the merchant picked', async () => {
    await dashboardService.getOfferShortcuts('est-1');
    expect(get).toHaveBeenCalledWith('/offers/my-offers/shortcuts', expect.anything());
    expect(sentParams()).toEqual({ establishmentId: 'est-1' });
  });

  it.each([undefined, 'all'])(
    'names no shop for %p (every shop the merchant manages)',
    async id => {
      await dashboardService.getOfferShortcuts(id);
      expect(sentParams()).toEqual({});
    },
  );
});

it('reads one offer back from GET /offers/:id', async () => {
  await dashboardService.getOffer('offer-9');
  expect(get).toHaveBeenCalledWith('/offers/offer-9');
});
