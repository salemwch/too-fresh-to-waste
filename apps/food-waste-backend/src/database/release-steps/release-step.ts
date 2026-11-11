import type { Connection, mongo } from 'mongoose';

interface ReleaseStepContext {
  /** The native database handle. */
  db: mongo.Db;
  connection: Connection;
  log: (message: string) => void;
  /** `db:migrate:status`: report what would change, write nothing. */
  dryRun: boolean;
}

/**
 * A step the release step runs on every deploy, after the data migrations and
 * under the same lock (database/migration-runner.ts). Unlike a `Migration` it
 * is never recorded: it converges the data towards a setting (it does nothing
 * when there is nothing left to do), so values the serving version wrote
 * since the last deploy are picked up by the next one.
 *
 * Rules: idempotent, batched, compare-and-set on what it read (the serving
 * version keeps writing), and a throw fails the deploy (the old version keeps
 * serving), so throw only for what must stop it.
 */
export interface ReleaseStep {
  /** kebab-case, unique. */
  name: string;
  description: string;
  run(context: ReleaseStepContext): Promise<void>;
}
