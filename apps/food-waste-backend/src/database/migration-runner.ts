import { hostname } from 'node:os';

import type { Connection, mongo } from 'mongoose';

import { planIndexes, type DeclaredIndex, type LiveIndex } from './index-plan';
import type { Migration } from './migrations/migration';
import type { ReleaseStep } from './release-steps/release-step';
import type { RegisteredModel } from './schema-registry';

export const MIGRATIONS_COLLECTION = 'schema_migrations';
export const LOCK_COLLECTION = 'schema_migrations_lock';
const LOCK_ID = 'release';
const DEFAULT_LOCK_TTL_MS = 30 * 60_000;

export interface RunOptions {
  connection: Connection;
  models: readonly Pick<RegisteredModel, 'collectionName' | 'schema'>[];
  migrations: readonly Migration[];
  /** Run on every release after the migrations, never recorded (release-steps/index.ts). */
  releaseSteps: readonly ReleaseStep[];
  /** Above this many documents, a missing index is blocked, not built. */
  maxDocsToBuild: number;
  allowLargeIndexBuilds: boolean;
  /** Report what would run; write nothing, take no lock. */
  dryRun: boolean;
  log: (message: string) => void;
  lockTtlMs?: number;
  lockWaitMs?: number;
  lockPollMs?: number;
}

export interface RunResult {
  ok: boolean;
  /** Applied in this run, or pending in a dry run. */
  migrations: string[];
  /** Release steps run (in a dry run, run read-only). */
  releaseSteps: string[];
  indexesCreated: string[];
  indexesBlocked: string[];
  indexesMismatched: string[];
  errors: string[];
}

interface LockDoc {
  _id: string;
  owner: string;
  lockedUntil: Date;
}

interface MigrationRecord {
  _id: string;
  description: string;
  appliedAt: Date;
  durationMs: number;
}

const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
};

/**
 * One instance at a time. The update matches only a free or expired lock; when
 * another instance holds it, the upsert collides on `_id` (E11000) and this
 * one waits. A crashed holder frees it when `lockedUntil` passes.
 */
async function acquireLock(db: mongo.Db, owner: string, options: RunOptions): Promise<boolean> {
  const locks = db.collection<LockDoc>(LOCK_COLLECTION);
  const deadline = Date.now() + (options.lockWaitMs ?? 10 * 60_000);
  for (;;) {
    const now = new Date();
    try {
      await locks.updateOne(
        { _id: LOCK_ID, lockedUntil: { $lt: now } },
        {
          $set: {
            owner,
            lockedUntil: new Date(now.getTime() + (options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS)),
          },
        },
        { upsert: true },
      );
      return true;
    } catch (err) {
      if ((err as { code?: unknown }).code !== 11000) {
        throw err;
      }
    }
    if (Date.now() >= deadline) {
      return false;
    }
    options.log('Another instance is migrating; waiting for it to finish.');
    await sleep(options.lockPollMs ?? 2_000);
  }
}

interface LockKeeper {
  stop(): void;
  /** The lock was found in another owner's hands (or gone) by a renewal. */
  readonly lost: boolean;
}

/**
 * Keeps the lock while the release runs: every third of its TTL, pushes
 * `lockedUntil` one TTL ahead, only while this owner still holds it. So a
 * release step that runs past one TTL (every deploy scans `users`) is not
 * joined by a second instance that takes the "expired" lock. A renewal that
 * fails on the network is retried at the next tick; one that finds another
 * owner marks the lock lost, and the release fails.
 */
function keepLock(db: mongo.Db, owner: string, ttlMs: number): LockKeeper {
  let lost = false;
  const timer = setInterval(
    () => {
      db.collection<LockDoc>(LOCK_COLLECTION)
        .updateOne({ _id: LOCK_ID, owner }, { $set: { lockedUntil: new Date(Date.now() + ttlMs) } })
        .then(
          result => {
            if (result.matchedCount === 0) {
              lost = true;
            }
          },
          () => undefined,
        );
    },
    Math.max(1, Math.floor(ttlMs / 3)),
  );
  timer.unref();
  return {
    stop: () => clearInterval(timer),
    get lost() {
      return lost;
    },
  };
}

async function releaseLock(db: mongo.Db, owner: string): Promise<void> {
  await db.collection<LockDoc>(LOCK_COLLECTION).deleteOne({ _id: LOCK_ID, owner });
}

export async function liveIndexes(db: mongo.Db, collection: string): Promise<LiveIndex[]> {
  try {
    const indexes = await db.collection(collection).indexes();
    return indexes as unknown as LiveIndex[];
  } catch (err) {
    // A collection nothing has written to yet has no indexes to compare.
    if ((err as { codeName?: unknown }).codeName === 'NamespaceNotFound') {
      return [];
    }
    throw err;
  }
}

async function runPendingMigrations(
  db: mongo.Db,
  options: RunOptions,
  result: RunResult,
): Promise<boolean> {
  const records = db.collection<MigrationRecord>(MIGRATIONS_COLLECTION);
  const applied = new Set(
    (await records.find({}, { projection: { _id: 1 } }).toArray()).map(r => r._id),
  );
  const pending = options.migrations.filter(m => !applied.has(m.id));

  for (const migration of pending) {
    if (options.dryRun) {
      result.migrations.push(migration.id);
      continue;
    }
    options.log(`Migration ${migration.id}: ${migration.description}`);
    const started = Date.now();
    try {
      await migration.up({
        db,
        connection: options.connection,
        log: line => options.log(`  ${migration.id}: ${line}`),
      });
    } catch (err) {
      // Not recorded, and nothing after it runs: the next release retries it.
      result.errors.push(`Migration ${migration.id} failed: ${message(err)}`);
      return false;
    }
    const durationMs = Date.now() - started;
    await records.insertOne({
      _id: migration.id,
      description: migration.description,
      appliedAt: new Date(),
      durationMs,
    });
    result.migrations.push(migration.id);
    options.log(`Migration ${migration.id} done in ${durationMs} ms`);
  }
  return true;
}

/**
 * Every release step, in order, on every release (a dry run passes `dryRun`
 * and the step writes nothing). A step that throws fails the release and
 * stops the steps and indexes after it.
 */
async function runReleaseSteps(
  db: mongo.Db,
  options: RunOptions,
  result: RunResult,
): Promise<boolean> {
  for (const step of options.releaseSteps) {
    options.log(`Release step ${step.name}: ${step.description}`);
    try {
      await step.run({
        db,
        connection: options.connection,
        dryRun: options.dryRun,
        log: line => options.log(`  ${step.name}: ${line}`),
      });
    } catch (err) {
      result.errors.push(`Release step ${step.name} failed: ${message(err)}`);
      return false;
    }
    result.releaseSteps.push(step.name);
  }
  return true;
}

async function syncIndexes(db: mongo.Db, options: RunOptions, result: RunResult): Promise<void> {
  const limit = options.allowLargeIndexBuilds ? Number.POSITIVE_INFINITY : options.maxDocsToBuild;

  for (const { collectionName, schema } of options.models) {
    const declared = schema.indexes() as unknown as DeclaredIndex[];
    if (declared.length === 0) {
      continue;
    }
    const documents = await db.collection(collectionName).estimatedDocumentCount();
    const plan = planIndexes(declared, await liveIndexes(db, collectionName), documents, limit);

    for (const mismatch of plan.mismatched) {
      result.indexesMismatched.push(`${collectionName} ${mismatch}`);
    }
    for (const blocked of plan.blocked) {
      result.indexesBlocked.push(
        `${collectionName} ${blocked.description} (${documents} documents)`,
      );
    }
    for (const index of plan.create) {
      const label = `${collectionName} ${index.description}`;
      if (options.dryRun) {
        result.indexesCreated.push(label);
        continue;
      }
      try {
        // The key comes from a Mongoose schema declaration, which Mongoose has
        // already validated as an index specification.
        await db
          .collection(collectionName)
          .createIndex(index.key as mongo.IndexSpecification, index.options);
        result.indexesCreated.push(label);
        options.log(`Index created: ${label}`);
      } catch (err) {
        // Typically a unique index over existing duplicates: a data migration
        // has to clean them up first.
        result.errors.push(`Index ${label} could not be created: ${message(err)}`);
      }
    }
  }
}

/**
 * The release step: pending data migrations in order, then every release
 * step (each release, never recorded), then every missing
 * schema index that is safe to build now. `ok` is false when anything failed
 * or an index was too large to build automatically; the caller must then not
 * start the new version.
 */
export async function runMigrations(options: RunOptions): Promise<RunResult> {
  const result: RunResult = {
    ok: false,
    migrations: [],
    releaseSteps: [],
    indexesCreated: [],
    indexesBlocked: [],
    indexesMismatched: [],
    errors: [],
  };
  const { db } = options.connection;
  if (db === undefined) {
    result.errors.push('No database handle: check the database name in DATABASE_URL.');
    return result;
  }

  const owner = `${hostname()}:${process.pid}:${Date.now()}`;
  if (!options.dryRun && !(await acquireLock(db, owner, options))) {
    result.errors.push('Timed out waiting for another instance to finish migrating.');
    return result;
  }

  const keeper = options.dryRun
    ? null
    : keepLock(db, owner, options.lockTtlMs ?? DEFAULT_LOCK_TTL_MS);
  try {
    // Data first: a unique index can only be built once its duplicates are gone.
    if (
      (await runPendingMigrations(db, options, result)) &&
      (await runReleaseSteps(db, options, result))
    ) {
      await syncIndexes(db, options, result);
    }
  } finally {
    keeper?.stop();
    if (!options.dryRun) {
      await releaseLock(db, owner);
    }
  }
  if (keeper?.lost === true) {
    result.errors.push(
      'Lost the release lock while running (another instance took it): run the release again.',
    );
  }

  if (result.indexesBlocked.length > 0) {
    result.errors.push(
      `${result.indexesBlocked.length} missing index(es) on large collections were not built ` +
        'automatically. Build them at a quiet hour: ' +
        'DATABASE_URL=... pnpm --filter @foodwaste/backend db:migrate --allow-large-index-builds',
    );
  }
  result.ok = result.errors.length === 0;
  return result;
}
