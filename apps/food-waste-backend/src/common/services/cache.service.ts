import { Injectable, Logger } from '@nestjs/common';

import { RedisService } from '../../redis/redis.service';
import { deleteByPattern } from '../utils/redis-scan.util';

/**
 * Where a namespace's generation is kept (`getOrSetInNamespace`): outside the
 * namespace, so purging the namespace's pages by prefix never resets it.
 */
export function cacheGenerationKey(namespace: string): string {
  return `cache-generation:${namespace}`;
}

/**
 * Generic Redis caching service.
 *
 * Design:
 * - Fail-silent: any Redis error falls through to the factory (never crashes the request)
 * - SCAN-based prefix deletion: non-blocking, safe in production
 * - getOrSet: standard cache-aside pattern
 * - getOrSetInNamespace / invalidateNamespace: cache-aside whose invalidation
 *   also retires a value a slow read stores after it (a generation per namespace)
 */
@Injectable()
export class CacheService {
  private readonly logger = new Logger(CacheService.name);

  constructor(private readonly redisService: RedisService) {}

  async get<T>(key: string): Promise<T | null> {
    try {
      const client = await this.redisService.getClient();
      const raw = await client.get(key);
      if (raw === null) {
        return null;
      }
      return JSON.parse(raw) as T;
    } catch (err) {
      this.logger.warn(`Cache GET failed for "${key}": ${(err as Error).message}`);
      return null;
    }
  }

  async set(key: string, value: unknown, ttlSeconds: number): Promise<void> {
    try {
      const client = await this.redisService.getClient();
      await client.setEx(key, ttlSeconds, JSON.stringify(value));
    } catch (err) {
      this.logger.warn(`Cache SET failed for "${key}": ${(err as Error).message}`);
    }
  }

  async del(key: string): Promise<void> {
    try {
      const client = await this.redisService.getClient();
      await client.del(key);
    } catch (err) {
      this.logger.warn(`Cache DEL failed for "${key}": ${(err as Error).message}`);
    }
  }

  /**
   * Atomic "has this already happened in this window" check, for dedupe
   * across PM2 workers (one process per core - a non-atomic get-then-set lets
   * two workers both see "not yet" and both act). Returns `true` only for the
   * caller that actually set the key (the one allowed to proceed), `false`
   * for every other caller within `ttlSeconds`.
   *
   * Fails open (`true`) when Redis is unreachable: this guards reporting a
   * real data-integrity failure, and a Redis outage must never silently
   * suppress that report.
   */
  async acquireOnce(key: string, ttlSeconds: number): Promise<boolean> {
    try {
      const client = await this.redisService.getClient();
      const reply = await client.set(key, '1', { NX: true, EX: ttlSeconds });
      return reply !== null;
    } catch (err) {
      this.logger.warn(`Cache ACQUIRE_ONCE failed for "${key}": ${(err as Error).message}`);
      return true;
    }
  }

  /**
   * Delete all keys matching a prefix using SCAN (non-blocking, cursor-based).
   * Never use KEYS in production — it blocks the Redis event loop.
   *
   * @returns the number of keys removed (0 when Redis is unreachable)
   */
  async delByPrefix(prefix: string): Promise<number> {
    try {
      const client = await this.redisService.getClient();
      return await deleteByPattern(client, `${prefix}*`);
    } catch (err) {
      this.logger.warn(`Cache DEL_BY_PREFIX failed for "${prefix}": ${(err as Error).message}`);
      return 0;
    }
  }

  /**
   * Cache-aside: return cached value when found, otherwise call factory,
   * store the result, and return it. Always returns a value even when Redis is down.
   */
  async getOrSet<T>(key: string, factory: () => Promise<T>, ttlSeconds: number): Promise<T> {
    const cached = await this.get<T>(key);
    if (cached !== null) {
      this.logger.debug(`HIT  ${key}`);
      return cached;
    }
    this.logger.debug(`MISS ${key}`);
    const value = await factory();
    await this.set(key, value, ttlSeconds);
    return value;
  }

  /**
   * Cache-aside in a namespace that `invalidateNamespace` invalidates as a
   * whole, race-free. The value is stored under
   * `<namespace><generation>:<key>`, the generation being the namespace's as
   * read BEFORE the factory runs.
   *
   * Why not `getOrSet` plus `delByPrefix`: a read that misses, builds its value
   * from the database before a write commits, and stores it after the write's
   * purge (which found nothing to delete) served the old value until the TTL.
   * Here the write moves the namespace to a new generation, so that late value
   * lands under a generation no read uses any more and expires with its TTL.
   *
   * When the generation cannot be read (Redis unreachable), the factory's value
   * is returned uncached: without the generation there is no key a later
   * invalidation would retire.
   */
  async getOrSetInNamespace<T>(
    namespace: string,
    key: string,
    factory: () => Promise<T>,
    ttlSeconds: number,
  ): Promise<T> {
    const generation = await this.readGeneration(namespace);
    if (generation === null) {
      const uncached = await factory();
      return uncached;
    }
    const value = await this.getOrSet(`${namespace}${generation}:${key}`, factory, ttlSeconds);
    return value;
  }

  /**
   * Invalidates every value `getOrSetInNamespace` stored in `namespace`,
   * including one a read still building will store after this returns: the
   * namespace moves to a new generation (atomic INCR). The pages already
   * stored are purged too, to free their memory now rather than at their TTL;
   * correctness does not depend on the purge. So the two run together: a read
   * finds its page through the generation alone, and once the INCR landed no
   * read uses the old one, whether the purge ran before or after it.
   *
   * Never rejects for a Redis failure: each step logs its own and the stale
   * values then live until their TTL. Rejects for an empty namespace, whose
   * purge would delete every key in Redis.
   */
  async invalidateNamespace(namespace: string): Promise<void> {
    if (namespace === '') {
      throw new Error('A cache namespace cannot be empty: its purge would delete every key');
    }
    await Promise.all([this.bumpGeneration(namespace), this.delByPrefix(namespace)]);
  }

  /**
   * The namespace's current generation, or null when Redis cannot be read.
   *
   * A namespace with no generation yet (first use, or a Redis that restarted
   * empty) is seeded with the current time in milliseconds, so a new
   * generation starts above every value the counter held before and a value
   * stored under an old generation can never be read again. Of concurrent
   * seeds the first wins (`NX`), and each reader uses the stored one.
   */
  private async readGeneration(namespace: string): Promise<string | null> {
    const key = cacheGenerationKey(namespace);
    try {
      const client = await this.redisService.getClient();
      const current = await client.get(key);
      if (current !== null) {
        return current;
      }
      await client.set(key, String(Date.now()), { NX: true });
      const seeded = await client.get(key);
      return seeded;
    } catch (err) {
      this.logger.warn(`Cache GENERATION read failed for "${key}": ${(err as Error).message}`);
      return null;
    }
  }

  /** Moves the namespace to a new generation, seeding it first as a read would. */
  private async bumpGeneration(namespace: string): Promise<void> {
    const key = cacheGenerationKey(namespace);
    try {
      const client = await this.redisService.getClient();
      await client.multi().set(key, String(Date.now()), { NX: true }).incr(key).exec();
    } catch (err) {
      this.logger.warn(`Cache GENERATION bump failed for "${key}": ${(err as Error).message}`);
    }
  }
}
