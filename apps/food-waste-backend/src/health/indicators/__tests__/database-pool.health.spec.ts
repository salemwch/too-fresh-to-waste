/**
 * DatabasePoolHealthIndicator reads MongoPoolStats.
 *
 * It used to read `topology.s.pool`, which driver 6 does not have, so it
 * returned "skipped" on every call and the saturation check never ran.
 */

import { ConfigService } from '@nestjs/config';
import { HealthCheckError } from '@nestjs/terminus';

import type { MongoPoolSnapshot, MongoPoolStats } from '../../../database/mongo-pool-stats';
import { DatabasePoolHealthIndicator } from '../database-pool.health';

const MAX_POOL_SIZE = 10;

const indicatorWith = (snapshot: () => MongoPoolSnapshot | null) =>
  new DatabasePoolHealthIndicator(
    { snapshot } as unknown as MongoPoolStats,
    new ConfigService({ MONGO_MAX_POOL_SIZE: String(MAX_POOL_SIZE) }),
  );

const busy = (inUse: number): MongoPoolSnapshot => ({
  total: 12,
  inUse,
  available: 12 - inUse,
  maxInUsePerServer: inUse,
});

describe('DatabasePoolHealthIndicator', () => {
  it('skips (healthy) when the pool count is not attached', async () => {
    const result = await indicatorWith(() => null).isHealthy('pool');

    expect(result['pool']).toEqual({
      status: 'up',
      message: 'Pool stats unavailable — skipped',
    });
  });

  it('is healthy below 90% of maxPoolSize and reports the real figures', async () => {
    const result = await indicatorWith(() => busy(8)).isHealthy('pool');

    expect(result['pool']).toMatchObject({
      status: 'up',
      inUse: 8,
      available: 4,
      maxPoolSize: MAX_POOL_SIZE,
      saturation: '80.0%',
    });
  });

  it('is unhealthy at 90% of maxPoolSize', async () => {
    await expect(indicatorWith(() => busy(9)).isHealthy('pool')).rejects.toBeInstanceOf(
      HealthCheckError,
    );
  });

  it('measures the busiest server, since maxPoolSize applies per server', async () => {
    // 9 in use across two servers, but no single pool is past 5.
    const spread: MongoPoolSnapshot = { total: 12, inUse: 9, available: 3, maxInUsePerServer: 5 };

    const result = await indicatorWith(() => spread).isHealthy('pool');

    expect(result['pool']).toMatchObject({ status: 'up', inUse: 5, saturation: '50.0%' });
  });

  it('stays unhealthy until it drops below 75% (hysteresis)', async () => {
    let current = busy(9);
    const indicator = indicatorWith(() => current);
    await expect(indicator.isHealthy('pool')).rejects.toBeInstanceOf(HealthCheckError);

    current = busy(8);
    await expect(indicator.isHealthy('pool')).rejects.toBeInstanceOf(HealthCheckError);

    current = busy(7);
    await expect(indicator.isHealthy('pool')).resolves.toBeDefined();
  });
});
