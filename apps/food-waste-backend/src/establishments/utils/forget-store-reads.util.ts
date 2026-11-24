import type { Logger } from '@nestjs/common';

import type { CacheService } from '../../common/services/cache.service';
import type { StorePageRevalidationService } from '../../common/services/store-page-revalidation.service';
import { storeCacheKeysOf } from './establishment-cache-key.util';

/** What a store's cached reads are found by. */
export interface StoreReadKeys {
  id: string;
  googlePlaceId?: string | null | undefined;
  publicSlug?: string | null | undefined;
}

export interface StoreReadsDeps {
  cacheService: Pick<CacheService, 'del'>;
  storePages: Pick<StorePageRevalidationService, 'pageChanged'>;
  logger: Pick<Logger, 'warn'>;
}

/**
 * After a committed write that changes what a store shows (status,
 * subscription, trading stop, name, pictures...): drops every cached read of
 * it (`storeCacheKeysOf`: its detail, its Google place claim, its public page
 * and the address list), then tells the website to drop its public page
 * (`pageChanged`, fire-and-forget, never rejects).
 *
 * Best-effort: a cache delete that fails is logged and neither fails the
 * caller nor skips the others or the website call. `previous` names what the
 * store was found by before the write (a place id or address it just
 * changed), whose reads are dropped and page redrawn too.
 */
export async function forgetStoreReads(
  deps: StoreReadsDeps,
  store: StoreReadKeys,
  { tellWebsite = true, previous }: { tellWebsite?: boolean; previous?: StoreReadKeys } = {},
): Promise<void> {
  const keys = [
    ...new Set([...storeCacheKeysOf(store), ...(previous ? storeCacheKeysOf(previous) : [])]),
  ];
  const results = await Promise.allSettled(
    keys.map(async key => {
      await deps.cacheService.del(key);
    }),
  );
  results.forEach((result, index) => {
    if (result.status === 'rejected') {
      deps.logger.warn(
        `Could not drop the cached read ${keys[index]} of store ${store.id}: ${String(result.reason)}`,
      );
    }
  });
  if (!tellWebsite) {
    return;
  }
  const slugs = new Set([store.publicSlug, previous?.publicSlug]);
  for (const slug of slugs) {
    if (slug) {
      void deps.storePages.pageChanged(slug);
    }
  }
}
