import { invalidateOrderStatsCaches } from '../order-stats-cache.util';

describe('invalidateOrderStatsCaches', () => {
  const cache = () => ({ delByPrefix: jest.fn().mockResolvedValue(0) });

  it("clears the merchant's and the customer's figures", async () => {
    const c = cache();

    await invalidateOrderStatsCaches(c, 'm1', 'c1');

    expect(c.delByPrefix.mock.calls).toEqual([['orders:stats:m1'], ['orders:stats:c1']]);
  });

  it("clears its establishment's figures, which its location managers read", async () => {
    const c = cache();

    await invalidateOrderStatsCaches(c, 'm1', 'c1', 'e1');

    expect(c.delByPrefix.mock.calls).toEqual([
      ['orders:stats:m1'],
      ['orders:stats:c1'],
      ['orders:stats:e1'],
    ]);
  });

  it.each([
    ['no customer id', 'm1', undefined, [['orders:stats:m1']]],
    ['no merchant id', undefined, 'c1', [['orders:stats:c1']]],
    ['an empty id', '', 'c1', [['orders:stats:c1']]],
    ['neither', undefined, undefined, []],
  ])("%s never clears everybody's figures", async (_label, merchantId, customerId, expected) => {
    const c = cache();

    await invalidateOrderStatsCaches(c, merchantId, customerId);

    expect(c.delByPrefix.mock.calls).toEqual(expected);
  });

  it('lets a cache failure reach the caller', async () => {
    const c = cache();
    c.delByPrefix.mockRejectedValue(new Error('redis down'));

    await expect(invalidateOrderStatsCaches(c, 'm1', 'c1')).rejects.toThrow('redis down');
  });
});
