import type { Connection, mongo } from 'mongoose';

interface MigrationContext {
  /** The native database handle: migrations work on collections, not models. */
  db: mongo.Db;
  connection: Connection;
  log: (message: string) => void;
}

/**
 * One step between a code change and the production database. Runs once per
 * database, in registry order, in the release step before the new version
 * starts (database/migrate.ts), and is recorded in `schema_migrations` only
 * when it succeeds.
 *
 * Rules (CLAUDE.md "Migrations"):
 * - Idempotent: a failure part way means it runs again from the start.
 * - Expand/contract: the version still serving traffic during the deploy must
 *   keep working against the migrated database. Remove or rename in a later
 *   release, once no running code reads the old shape.
 * - Forward-only: undo with a new migration, never by editing an applied one.
 * - Batched: large collections in batches, never one unbounded update.
 */
export interface Migration {
  /** `YYYYMMDD-NN-kebab-name`, unique; the registry is ordered by it. */
  id: string;
  description: string;
  up(context: MigrationContext): Promise<void>;
}
