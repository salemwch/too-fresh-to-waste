/**
 * What the My wins page puts on the wire for `GET /merchant-wins`. The route
 * validates its query strictly (`MerchantSalesQueryDto`), so a parameter under
 * the wrong name is a 400; the hook and page tests replace this service, so
 * this is where the names are held.
 */
import { apiClient } from '@/lib/api-client';

import { dashboardService } from '../dashboard.service';

jest.mock('@/lib/api-client', () => ({
  apiClient: { get: jest.fn() },
}));

const get = apiClient.get as jest.Mock;

beforeEach(() => {
  get.mockReset();
  get.mockResolvedValue({ data: { data: {} } });
});

const sentParams = (): Record<string, unknown> =>
  (get.mock.calls.at(-1)?.[1] as { params: Record<string, unknown> }).params;

it('sends the period and the shop under the names the route takes', async () => {
  await dashboardService.getMerchantWins('all', 'est-1');

  expect(get).toHaveBeenCalledWith('/merchant-wins', expect.anything());
  expect(sentParams()).toEqual({ period: 'all', establishmentId: 'est-1' });
});

it('sends no shop when none is picked, so the owner sees every shop', async () => {
  await dashboardService.getMerchantWins('month');

  expect(sentParams()).toEqual({ period: 'month' });
});
