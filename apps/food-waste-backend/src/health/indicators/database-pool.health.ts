import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HealthIndicator, HealthIndicatorResult, HealthCheckError } from '@nestjs/terminus';

import { MongoPoolStats } from '../../database/mongo-pool-stats';

const UNREADY_THRESHOLD = 0.9;
const RECOVERY_THRESHOLD = 0.75;

@Injectable()
export class DatabasePoolHealthIndicator extends HealthIndicator {
  private wasUnhealthy = false;

  constructor(
    private readonly poolStats: MongoPoolStats,
    private readonly configService: ConfigService,
  ) {
    super();
  }

  async isHealthy(key: string): Promise<HealthIndicatorResult> {
    try {
      await Promise.resolve();
      const maxPoolSize = Number.parseInt(this.configService.get('MONGO_MAX_POOL_SIZE', '100'), 10);

      // Counted from the driver's pool events (MongoPoolStats). This read
      // `topology.s.pool`, which driver 6 does not have, so it always skipped.
      const pool = this.poolStats.snapshot();

      if (!pool) {
        return this.getStatus(key, true, { message: 'Pool stats unavailable — skipped' });
      }

      // maxPoolSize is per server, so the busiest pool is what saturates.
      const inUse = pool.maxInUsePerServer;
      const saturation = maxPoolSize > 0 ? inUse / maxPoolSize : 0;

      const threshold = this.wasUnhealthy ? RECOVERY_THRESHOLD : UNREADY_THRESHOLD;
      const isUnhealthy = saturation >= threshold;
      this.wasUnhealthy = isUnhealthy;

      const detail = {
        inUse,
        available: pool.available,
        maxPoolSize,
        saturation: `${(saturation * 100).toFixed(1)}%`,
      };

      if (isUnhealthy) {
        throw new HealthCheckError(
          `Connection pool saturation at ${(saturation * 100).toFixed(0)}%`,
          this.getStatus(key, false, detail),
        );
      }

      return this.getStatus(key, true, detail);
    } catch (error) {
      if (error instanceof HealthCheckError) {
        throw error;
      }
      throw new HealthCheckError(
        'Database pool health check failed',
        this.getStatus(key, false, {
          message: error instanceof Error ? error.message : 'Unknown error',
        }),
      );
    }
  }
}
