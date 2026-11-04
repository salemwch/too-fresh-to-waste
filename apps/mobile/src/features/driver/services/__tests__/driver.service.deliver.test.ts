/**
 * `POST /drivers/orders/:id/deliver` carries the customer's code and nothing
 * else: the right code marks the order delivered and records the full amount
 * as collected, so no cash figure is ever sent (owner rule 2026-11-04).
 */

const mockPost = jest.fn();
jest.mock('@/services/apiClient', () => ({
  apiClient: { post: (...args: unknown[]) => mockPost(...args) },
  unwrapBackendResponse: (response: { data: { data: unknown } }) => response.data.data,
}));

import { driverService } from '../driver.service';

describe('driverService.markDelivered', () => {
  beforeEach(() => mockPost.mockReset());

  it.each(['0427', '123456'])('sends only the code %p', async code => {
    const delivered = { _id: 'o-1', status: 'delivered' };
    mockPost.mockResolvedValue({ data: { success: true, data: delivered } });

    await expect(driverService.markDelivered('o-1', code)).resolves.toEqual(delivered);

    expect(mockPost).toHaveBeenCalledTimes(1);
    expect(mockPost).toHaveBeenCalledWith('/drivers/orders/o-1/deliver', { deliveryCode: code });
  });

  // The screen reads the refusal's code (wrong / locked), so it must arrive as
  // the API sent it, not wrapped or swallowed.
  it('passes a refusal through untouched', async () => {
    const refusal = { response: { status: 400, data: { code: 'DELIVERY_CODE_INVALID' } } };
    mockPost.mockRejectedValue(refusal);

    await expect(driverService.markDelivered('o-1', '0000')).rejects.toBe(refusal);
  });
});
