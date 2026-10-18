import { Injectable } from '@nestjs/common';
import { Interval } from '@nestjs/schedule';

import { PrometheusMetricsService } from '../common/services/prometheus-metrics.service';
import { MongoPoolStats } from '../database/mongo-pool-stats';

/**
 * Publishes our MongoDB pool to Prometheus every 30 seconds.
 *
 * Reads the in-memory count kept from the driver's pool events, so it sends
 * nothing to the database. It used to look for `topology.s.pool`, which
 * driver 6 does not have, and so ran `serverStatus()` on every tick and
 * published the server's connection count instead of ours.
 */
@Injectable()
export class DatabaseMetricsScheduler {
  constructor(
    private readonly poolStats: MongoPoolStats,
    private readonly metricsService: PrometheusMetricsService,
  ) {}

  @Interval(30_000)
  collectPoolMetrics(): void {
    const snapshot = this.poolStats.snapshot();
    if (!snapshot) {
      return;
    }
    this.metricsService.updateDatabaseConnectionPool(
      snapshot.inUse,
      snapshot.available,
      snapshot.total,
    );
  }
}
