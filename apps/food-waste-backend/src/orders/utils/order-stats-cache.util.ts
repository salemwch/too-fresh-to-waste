import type { CacheService } from '../../common/services/cache.service';

/**
 * Clears the cached order statistics of everyone an order counts for, after
 * it moved (`OrdersService.getOrderStats`): its merchant's dashboard and its
 * customer's figures read `orders:stats:<userId>:...`; the location managers
 * of its establishment read `orders:stats:<establishmentId>:...`, so the
 * establishment id clears every manager of that point at once.
 *
 * An id that could not be read is skipped: `orders:stats:` alone is the prefix
 * of everybody's figures.
 */
export async function invalidateOrderStatsCaches(
  cache: Pick<CacheService, 'delByPrefix'>,
  ...ids: Array<string | undefined>
): Promise<void> {
  const purges: Array<Promise<number>> = [];
  for (const id of ids) {
    if (id) {
      purges.push(cache.delByPrefix(`orders:stats:${id}`));
    }
  }
  await Promise.all(purges);
}
