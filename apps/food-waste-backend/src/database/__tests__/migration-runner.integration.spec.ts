/**
 * The release step against a real MongoDB replica set: what stands between a
 * code change and the production database.
 *
 * Each case is a promise the deploy relies on: migrations run once, in order,
 * and are recorded; a failure stops everything after it and leaves it to run
 * again; two instances starting together migrate once; missing indexes are
 * built, except on collections too large to build during a deploy; a unique
 * index over duplicates fails the release instead of half-applying it; a dry
 * run writes nothing.
 */
import mongoose, { Connection, Schema } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  LOCK_COLLECTION,
  MIGRATIONS_COLLECTION,
  runMigrations,
  type RunOptions,
} from '../migration-runner';
import type { Migration } from '../migrations/migration';
import { RELEASE_STEPS } from '../release-steps';
import { mfaSecretsAtRest } from '../release-steps/mfa-secrets-at-rest';
import type { ReleaseStep } from '../release-steps/release-step';

const MONGO_URI = requireMongoTestUri();
const silent = () => undefined;

describe('Release step (runMigrations) - against a real MongoDB replica set', () => {
  let connection: Connection;
  let dbName: string;

  beforeEach(async () => {
    dbName = `tftw_release_${process.pid}_${Date.now()}`;
    connection = mongoose.createConnection(MONGO_URI, { dbName, autoIndex: false });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const widgetSchema = () => {
    const schema = new Schema({ code: String, owner: String });
    schema.index({ code: 1 }, { unique: true, name: 'uniq_code' });
    schema.index({ owner: 1 });
    return schema;
  };

  const run = async (over: Partial<RunOptions> = {}) => {
    const result = await runMigrations({
      connection,
      models: [{ collectionName: 'widgets', schema: widgetSchema() }],
      migrations: [],
      releaseSteps: [],
      maxDocsToBuild: 100_000,
      allowLargeIndexBuilds: false,
      dryRun: false,
      log: silent,
      lockPollMs: 20,
      ...over,
    });
    return result;
  };

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };

  const indexNames = async (): Promise<string[]> => {
    const indexes = await db().collection('widgets').indexes();
    return indexes.map(i => String(i.name)).sort();
  };

  const recorded = async (): Promise<string[]> => {
    const docs = await db().collection(MIGRATIONS_COLLECTION).find().sort({ _id: 1 }).toArray();
    return docs.map(d => String(d._id));
  };

  /** A migration that appends its id to `calls` and writes a marker document. */
  const step = (id: string, calls: string[], fail = false): Migration => ({
    id,
    description: `step ${id}`,
    up: async ({ db: database }) => {
      calls.push(id);
      if (fail) {
        throw new Error(`${id} broke`);
      }
      await database.collection('markers').insertOne({ id });
    },
  });

  it('runs pending migrations in registry order and records each one', async () => {
    const calls: string[] = [];
    const migrations = [step('20261015-01-a', calls), step('20261015-02-b', calls)];

    const result = await run({ migrations });

    expect(result.ok).toBe(true);
    expect(calls).toEqual(['20261015-01-a', '20261015-02-b']);
    expect(await recorded()).toEqual(['20261015-01-a', '20261015-02-b']);
  });

  it('runs nothing the second time: every step and index is already there', async () => {
    const calls: string[] = [];
    const migrations = [step('20261015-01-a', calls)];
    await run({ migrations });

    const second = await run({ migrations });

    expect(second.ok).toBe(true);
    expect(calls).toEqual(['20261015-01-a']);
    expect(second.migrations).toEqual([]);
    expect(second.indexesCreated).toEqual([]);
  });

  it('runs only the new migration when a release adds one', async () => {
    const calls: string[] = [];
    await run({ migrations: [step('20261015-01-a', calls)] });

    await run({ migrations: [step('20261015-01-a', calls), step('20261016-01-c', calls)] });

    expect(calls).toEqual(['20261015-01-a', '20261016-01-c']);
  });

  it('stops at a failed migration: not recorded, nothing after it, no indexes, release fails', async () => {
    const calls: string[] = [];
    const migrations = [
      step('20261015-01-a', calls),
      step('20261015-02-broken', calls, true),
      step('20261015-03-c', calls),
    ];

    const result = await run({ migrations });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('20261015-02-broken failed: 20261015-02-broken broke');
    expect(calls).toEqual(['20261015-01-a', '20261015-02-broken']);
    expect(await recorded()).toEqual(['20261015-01-a']);
    expect(result.indexesCreated).toEqual([]);
    // The lock is released, so the next release can retry.
    expect(await db().collection(LOCK_COLLECTION).countDocuments()).toBe(0);
  });

  it('retries a failed migration on the next release once it is fixed', async () => {
    const calls: string[] = [];
    await run({ migrations: [step('20261015-01-flaky', calls, true)] });

    const retry = await run({ migrations: [step('20261015-01-flaky', calls)] });

    expect(retry.ok).toBe(true);
    expect(await recorded()).toEqual(['20261015-01-flaky']);
  });

  it('migrates once when two instances start together', async () => {
    const calls: string[] = [];
    const slow: Migration = {
      id: '20261015-01-slow',
      description: 'slow',
      up: async () => {
        calls.push('slow');
        await new Promise(resolve => setTimeout(resolve, 200));
      },
    };

    const [a, b] = await Promise.all([run({ migrations: [slow] }), run({ migrations: [slow] })]);

    expect(a.ok && b.ok).toBe(true);
    expect(calls).toEqual(['slow']);
    expect(await recorded()).toEqual(['20261015-01-slow']);
  });

  it('fails the release when it cannot get the lock in time, and touches nothing', async () => {
    await db()
      .collection<{ _id: string; owner: string; lockedUntil: Date }>(LOCK_COLLECTION)
      .insertOne({ _id: 'release', owner: 'other', lockedUntil: new Date(Date.now() + 60_000) });
    const calls: string[] = [];

    const result = await run({ migrations: [step('20261015-01-a', calls)], lockWaitMs: 100 });

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('Timed out waiting');
    expect(calls).toEqual([]);
  });

  const pause = async (ms: number): Promise<void> => {
    await new Promise(resolve => setTimeout(resolve, ms));
  };

  it('renews the lock while a long release step runs, so another instance waits instead of running beside it', async () => {
    const calls: string[] = [];
    const long: ReleaseStep = {
      name: 'long',
      description: 'runs past the lock TTL',
      run: async () => {
        calls.push('long');
        await pause(700);
        calls.push('long done');
      },
    };
    const other: ReleaseStep = {
      name: 'other',
      description: 'the second instance',
      run: async () => {
        calls.push('other');
        await Promise.resolve();
      },
    };

    const first = run({ releaseSteps: [long], lockTtlMs: 200 });
    // Past the first TTL: without renewal the lock has expired by now.
    await pause(400);
    const second = await run({ releaseSteps: [other], lockTtlMs: 200, lockWaitMs: 100 });

    expect(second.ok).toBe(false);
    expect(second.errors[0]).toContain('Timed out waiting');
    expect((await first).ok).toBe(true);
    expect(calls).toEqual(['long', 'long done']);
    expect(await db().collection(LOCK_COLLECTION).countDocuments()).toBe(0);
  });

  it('fails the release when another instance took the lock while it ran', async () => {
    const stolen: ReleaseStep = {
      name: 'stolen',
      description: 'its lock is taken over',
      run: async ({ db: database }) => {
        await database
          .collection<{ _id: string; owner: string }>(LOCK_COLLECTION)
          .updateOne({ _id: 'release' }, { $set: { owner: 'another instance' } });
        await pause(300);
      },
    };

    const result = await run({ releaseSteps: [stolen], lockTtlMs: 150 });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual([
      'Lost the release lock while running (another instance took it): run the release again.',
    ]);
  });

  it('takes over a lock whose holder died (lockedUntil passed)', async () => {
    await db()
      .collection<{ _id: string; owner: string; lockedUntil: Date }>(LOCK_COLLECTION)
      .insertOne({ _id: 'release', owner: 'crashed', lockedUntil: new Date(Date.now() - 1_000) });

    expect((await run()).ok).toBe(true);
  });

  it('creates the missing schema indexes', async () => {
    const result = await run();

    expect(result.ok).toBe(true);
    expect(await indexNames()).toEqual(['_id_', 'owner_1', 'uniq_code']);
  });

  it('does not build an index on a collection over the limit, and fails the release saying how', async () => {
    await db()
      .collection('widgets')
      .insertMany([{ code: 'a' }, { code: 'b' }, { code: 'c' }]);

    const result = await run({ maxDocsToBuild: 2 });

    expect(result.ok).toBe(false);
    expect(result.indexesBlocked).toHaveLength(2);
    expect(result.errors.join(' ')).toContain('--allow-large-index-builds');
    expect(await indexNames()).toEqual(['_id_']);
  });

  it('builds it when large builds are allowed (the quiet-hour run)', async () => {
    await db()
      .collection('widgets')
      .insertMany([{ code: 'a' }, { code: 'b' }, { code: 'c' }]);

    const result = await run({ maxDocsToBuild: 2, allowLargeIndexBuilds: true });

    expect(result.ok).toBe(true);
    expect(await indexNames()).toEqual(['_id_', 'owner_1', 'uniq_code']);
  });

  it('fails the release when a unique index meets duplicates, and still builds the rest', async () => {
    await db()
      .collection('widgets')
      .insertMany([{ code: 'same' }, { code: 'same' }]);

    const result = await run();

    expect(result.ok).toBe(false);
    expect(result.errors[0]).toContain('uniq_code');
    expect(await indexNames()).toEqual(['_id_', 'owner_1']);
  });

  it('a data migration that removes the duplicates first lets the unique index build', async () => {
    await db()
      .collection('widgets')
      .insertMany([{ code: 'same' }, { code: 'same' }]);
    const dedupe: Migration = {
      id: '20261015-01-dedupe-widget-codes',
      description: 'keep one widget per code',
      up: async ({ db: database }) => {
        const extra = await database.collection('widgets').find({ code: 'same' }).skip(1).toArray();
        await database.collection('widgets').deleteMany({ _id: { $in: extra.map(d => d._id) } });
      },
    };

    const result = await run({ migrations: [dedupe] });

    expect(result.ok).toBe(true);
    expect(await indexNames()).toContain('uniq_code');
  });

  it('reports an index whose options differ from the schema, without touching it', async () => {
    await db().collection('widgets').createIndex({ code: 1 }, { name: 'code_1' });

    const result = await run();

    expect(result.ok).toBe(true);
    expect(result.indexesMismatched).toHaveLength(1);
    expect(await indexNames()).toEqual(['_id_', 'code_1', 'owner_1']);
  });

  it('a dry run reports what would happen and writes nothing', async () => {
    const calls: string[] = [];

    const result = await run({ migrations: [step('20261015-01-a', calls)], dryRun: true });

    expect(result.migrations).toEqual(['20261015-01-a']);
    expect(result.indexesCreated).toHaveLength(2);
    expect(calls).toEqual([]);
    expect(await recorded()).toEqual([]);
    const collections = (await db().listCollections().toArray()).map(c => c.name);
    expect(collections).not.toContain('widgets');
    expect(collections).not.toContain(LOCK_COLLECTION);
  });

  /** A release step that records each run and whether it was told to write nothing. */
  const releaseStep = (name: string, runs: boolean[], fail = false): ReleaseStep => ({
    name,
    description: `release step ${name}`,
    run: async ({ dryRun }) => {
      runs.push(dryRun);
      if (fail) {
        throw new Error(`${name} refused`);
      }
      await Promise.resolve();
    },
  });

  it('registers the two-step conversion as a release step, so every deploy runs it', () => {
    expect(RELEASE_STEPS).toContain(mfaSecretsAtRest);
  });

  it('runs every release step on every release, after the migrations, and never records it', async () => {
    const calls: string[] = [];
    const runs: boolean[] = [];
    const options = {
      migrations: [step('20261015-01-a', calls)],
      releaseSteps: [releaseStep('converge', runs)],
    };

    const first = await run(options);
    const second = await run(options);

    expect([first.ok, second.ok]).toEqual([true, true]);
    expect(runs).toEqual([false, false]);
    expect(first.releaseSteps).toEqual(['converge']);
    expect(second.releaseSteps).toEqual(['converge']);
    expect(await recorded()).toEqual(['20261015-01-a']);
  });

  it('a release step that throws fails the release, before the indexes, and frees the lock', async () => {
    const runs: boolean[] = [];

    const result = await run({
      releaseSteps: [releaseStep('guard', runs, true), releaseStep('next', runs)],
    });

    expect(result.ok).toBe(false);
    expect(result.errors).toEqual(['Release step guard failed: guard refused']);
    expect(runs).toEqual([false]);
    expect(result.indexesCreated).toEqual([]);
    expect(await db().collection(LOCK_COLLECTION).countDocuments()).toBe(0);
  });

  it('a release step does not run after a failed migration', async () => {
    const runs: boolean[] = [];

    const result = await run({
      migrations: [step('20261015-01-broken', [], true)],
      releaseSteps: [releaseStep('converge', runs)],
    });

    expect(result.ok).toBe(false);
    expect(runs).toEqual([]);
  });

  it('a dry run runs the release steps read-only', async () => {
    const runs: boolean[] = [];

    const result = await run({ releaseSteps: [releaseStep('converge', runs)], dryRun: true });

    expect(runs).toEqual([true]);
    expect(result.releaseSteps).toEqual(['converge']);
  });
});
