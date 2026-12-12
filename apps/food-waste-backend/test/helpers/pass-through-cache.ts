/**
 * A CacheService that caches nothing: every read runs its factory, every
 * invalidation does nothing. For specs that build DonationsService by hand
 * and read the fund right after writing it straight to the database: a real
 * cache would answer from before the write. The cache itself is proved on a
 * real Redis in `donations/__tests__/donation-stats-cache.integration.spec.ts`.
 */
import type { CacheService } from '../../src/common/services/cache.service';

export function passThroughCache(): CacheService {
  const cache = {
    getOrSet: async <T>(_key: string, factory: () => Promise<T>): Promise<T> => {
      const value = await factory();
      return value;
    },
    getOrSetInNamespace: async <T>(
      _namespace: string,
      _key: string,
      factory: () => Promise<T>,
    ): Promise<T> => {
      const value = await factory();
      return value;
    },
    invalidateNamespace: async (): Promise<void> => {
      await Promise.resolve();
    },
  };
  return cache as unknown as CacheService;
}
