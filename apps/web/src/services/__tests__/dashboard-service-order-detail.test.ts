/**
 * What `GET /orders/:id` puts on the wire. Only an ObjectId is ever sent: the
 * service refuses anything else before a request, so no caller can send `.`,
 * `..` or a path into another route (`encodeURIComponent` does not encode
 * dots). The order page checks the id too, before it asks at all.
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

it('asks for an ObjectId as it is', async () => {
  await dashboardService.getOrderById('665f1c2e9b3e4a0012345678');

  expect(get).toHaveBeenCalledWith('/orders/665f1c2e9b3e4a0012345678');
});

it.each([
  ['a dot segment', '.'],
  ['a parent segment', '..'],
  ['a path to another route', 'x/../../auth/me'],
  ['a query', '665f1c2e9b3e4a0012345678?status=all'],
  ['a word', 'order-1'],
  ['nothing', ''],
])('refuses %s before any request', async (_label, id) => {
  await expect(dashboardService.getOrderById(id)).rejects.toThrow('not an order id');

  expect(get).not.toHaveBeenCalled();
});
