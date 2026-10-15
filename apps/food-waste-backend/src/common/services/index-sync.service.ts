import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection } from 'mongoose';

import { CronLockName, CronLockTtl } from '../constants/cron-lock.constant';

import { CronLockService } from './cron-lock.service';

export interface IndexSyncResult {
  models: number;
  failed: string[];
}

/**
 * Creates every declared index that is missing, once per production boot.
 *
 * Production runs with `autoIndex: false` (app.module.ts): Mongoose building
 * indexes from every PM2 worker at every start, silently, is what that avoids.
 * But it left a manual step, `pnpm db:create-indexes` after any deploy that
 * adds an index, and a forgotten run means a unique guarantee or a TTL policy
 * that exists in code and not in the database. This is that step, automatic,
 * with the same safeguards the manual one had:
 *
 * - One process per deploy: the Redis lock (CronLockService, scheduler roles
 *   only), so PM2 workers and replicas do not race.
 * - Additive only: `Model.createIndexes()` creates what is missing and leaves
 *   every existing index alone. It never drops one.
 * - Not on the boot path: it starts after the app is up, and a failure is
 *   logged per model, never thrown, so it can neither delay nor stop a deploy.
 *
 * `pnpm db:create-indexes` still exists for running it by hand, and
 * `verify:indexes:strict` stays the check that schemas and database agree.
 */
@Injectable()
export class IndexSyncService implements OnApplicationBootstrap {
  private readonly logger = new Logger(IndexSyncService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    private readonly cronLock: CronLockService,
  ) {}

  onApplicationBootstrap(): void {
    // Development and tests run autoIndex, which already builds every index.
    if (process.env['NODE_ENV'] !== 'production') {
      return;
    }
    this.sync().catch((err: unknown) => {
      this.logger.error(`Index sync failed: ${err instanceof Error ? err.message : String(err)}`);
    });
  }

  /** Creates missing indexes for every registered model, under the lock. */
  async sync(): Promise<IndexSyncResult | undefined> {
    const result = await this.cronLock.runExclusive(
      CronLockName.INDEX_SYNC,
      CronLockTtl.HEAVY,
      async () => {
        const summary = await this.createMissingIndexes();
        return summary;
      },
    );
    return result;
  }

  private async createMissingIndexes(): Promise<IndexSyncResult> {
    const models = Object.values(this.connection.models);
    const failed: string[] = [];

    for (const model of models) {
      try {
        await model.createIndexes();
      } catch (err) {
        // Usually an index that exists under another name with the same keys
        // (IndexOptionsConflict). Logged for verify:indexes to explain; the
        // other models still get theirs.
        failed.push(model.modelName);
        this.logger.error(
          `Indexes for ${model.modelName} not created: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    this.logger.log(
      `Index sync: ${models.length - failed.length}/${models.length} models in step with their schemas`,
    );
    return { models: models.length, failed };
  }
}
