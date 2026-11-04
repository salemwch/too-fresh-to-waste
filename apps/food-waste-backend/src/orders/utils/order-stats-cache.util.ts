import type { CacheService } from '../../common/services/cache.service';

/**
 * Clears the cached order statistics of the people an order counts for, after
 * it moved: a merchant's dashboard and a customer's figures read
 * `orders:stats:<userId>:...` (`OrdersService.getOrderStats`).
 *
 * An id that could not be read is skipped: `orders:stats:` alone is the prefix
 * of everybody's figures.
 */
export async function invalidateOrderStatsCaches(
  cache: Pick<CacheService, 'delByPrefix'>,
  merchantId: string | undefined,
  customerId: string | undefined,
): Promise<void> {
  const purges: Array<Promise<number>> = [];
  for (const id of [merchantId, customerId]) {
    if (id) {
      purges.push(cache.delByPrefix(`orders:stats:${id}`));
    }
  }
  await Promise.all(purges);
}
