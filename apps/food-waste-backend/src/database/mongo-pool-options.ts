import type { ConfigService } from '@nestjs/config';

/**
 * Connection pool settings for the app's MongoDB connection.
 *
 * `minPoolSize` and `maxIdleTimeMS` work against each other when traffic is
 * quiet: the driver closes every connection idle longer than `maxIdleTimeMS`,
 * then reopens up to `minPoolSize` (`ConnectionPool.ensureMinPoolSize`, every
 * 100 ms). At 10 and 60 s that was about ten new TLS + auth connections a
 * minute, all day, on an API that serves a request or two a minute. Measured on
 * a real replica set in `mongo-pool-churn.integration.spec.ts`.
 *
 * Defaults: two warm connections (the pool still grows to `maxPoolSize` on
 * demand) kept for five minutes idle, below the ~350 s idle cut-off common to
 * cloud NAT gateways; the driver's TCP keep-alive covers the rest. Every value
 * can still be set through the environment.
 *
 * `maxPoolSize` is per process and per server: see ecosystem.config.js for
 * the total against the cluster's connection limit.
 */
export const MONGO_POOL_DEFAULTS = {
  maxPoolSize: 100,
  minPoolSize: 2,
  maxIdleTimeMS: 300_000,
  waitQueueTimeoutMS: 10_000,
} as const;

export interface MongoPoolOptions {
  maxPoolSize: number;
  minPoolSize: number;
  maxIdleTimeMS: number;
  waitQueueTimeoutMS: number;
}

/** A non-negative integer from the environment, or the default. */
const readCount = (config: ConfigService, key: string, fallback: number): number => {
  const raw = config.get<string | number | undefined>(key);
  const parsed = typeof raw === 'number' ? raw : Number.parseInt(raw ?? '', 10);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : fallback;
};

export function mongoPoolOptions(config: ConfigService): MongoPoolOptions {
  // 0 would mean "unlimited" to the driver; treat it as unset, as before.
  const maxPoolSize =
    readCount(config, 'MONGO_MAX_POOL_SIZE', MONGO_POOL_DEFAULTS.maxPoolSize) ||
    MONGO_POOL_DEFAULTS.maxPoolSize;
  return {
    maxPoolSize,
    // The driver refuses minPoolSize above maxPoolSize, so cap it rather than
    // fail the boot on a mistyped variable.
    minPoolSize: Math.min(
      maxPoolSize,
      readCount(config, 'MONGO_MIN_POOL_SIZE', MONGO_POOL_DEFAULTS.minPoolSize),
    ),
    maxIdleTimeMS: readCount(config, 'MONGO_MAX_IDLE_TIME_MS', MONGO_POOL_DEFAULTS.maxIdleTimeMS),
    waitQueueTimeoutMS: readCount(
      config,
      'MONGO_WAIT_QUEUE_TIMEOUT_MS',
      MONGO_POOL_DEFAULTS.waitQueueTimeoutMS,
    ),
  };
}
