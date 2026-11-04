/**
 * An in-memory stand-in for CacheService with the real semantics the order
 * statistics rely on: get-or-set, and delete by key prefix. Specs read the
 * store itself to prove that an order's move cleared the figures of everyone
 * it counts for (`invalidateOrderStatsCaches`), instead of asserting a call.
 *
 * Used by the order, payment and driver specs that move an order's status.
 */
import type { Types } from 'mongoose';

type Id = Types.ObjectId | string;

export interface MemoryStatsCache {
  readonly store: Map<string, unknown>;
  getOrSet: <T>(key: string, factory: () => Promise<T>) => Promise<T>;
  get: (key: string) => Promise<unknown>;
  set: (key: string, value: unknown) => Promise<void>;
  del: (key: string) => Promise<void>;
  delByPrefix: (prefix: string) => Promise<number>;
  /** Caches a figure for each id, as `getOrderStats` would (`orders:stats:<id>:...`). */
  seedStats: (...ids: Id[]) => void;
  /** Whether any figure of this id is still cached. */
  hasStats: (id: Id) => boolean;
  /**
   * Resolves once no figure of these ids is cached, or after `timeoutMs`
   * (several invalidations are fired without being awaited); the caller then
   * asserts `hasStats`.
   */
  settled: (ids: Id[], timeoutMs?: number) => Promise<void>;
}

export function createMemoryStatsCache(): MemoryStatsCache {
  const store = new Map<string, unknown>();
  const keyOf = (id: Id): string => `orders:stats:${id.toString()}`;
  const hasStats = (id: Id): boolean =>
    [...store.keys()].some(key => key.startsWith(keyOf(id)));
  return {
    store,
    getOrSet: async <T>(key: string, factory: () => Promise<T>): Promise<T> => {
      if (store.has(key)) {
        return store.get(key) as T;
      }
      const value = await factory();
      store.set(key, value);
      return value;
    },
    get: async (key: string) => {
      const value = await Promise.resolve(store.get(key) ?? null);
      return value;
    },
    set: async (key: string, value: unknown) => {
      store.set(key, value);
      await Promise.resolve();
    },
    del: async (key: string) => {
      store.delete(key);
      await Promise.resolve();
    },
    delByPrefix: async (prefix: string) => {
      const stale = [...store.keys()].filter(key => key.startsWith(prefix));
      stale.forEach(key => store.delete(key));
      const removed = await Promise.resolve(stale.length);
      return removed;
    },
    seedStats: (...ids: Id[]) => {
      for (const id of ids) {
        store.set(`${keyOf(id)}:month`, { totalOrders: 99 });
      }
    },
    hasStats,
    settled: async (ids: Id[], timeoutMs = 1000) => {
      const until = Date.now() + timeoutMs;
      while (ids.some(hasStats) && Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 10));
      }
    },
  };
}
