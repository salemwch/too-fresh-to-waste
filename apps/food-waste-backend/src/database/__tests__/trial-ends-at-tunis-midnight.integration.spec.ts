/**
 * Migration 20261121-01: running trials end at the next Tunis midnight, on a
 * real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/trial-ends-at
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { trialEndsAtTunisMidnight } from '../migrations/20261121-01-trial-ends-at-tunis-midnight';

describe('Migration 20261121-01 trial ends at Tunis midnight (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_trial_midnight_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const establishments = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('establishments');
  };
  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await trialEndsAtTunisMidnight.up({ db: connection.db, connection, log: m => logs.push(m) });
  };
  const store = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await establishments().insertOne({ _id, name: 'Shop', ...fields });
    return _id;
  };
  const endOf = async (id: Types.ObjectId) => {
    const doc = await establishments().findOne({ _id: id });
    return (doc?.['trialEndsAt'] as Date | undefined)?.toISOString();
  };

  it('is registered after the migrations before it, so the release step runs it', () => {
    expect(MIGRATIONS.at(-2)).toBe(trialEndsAtTunisMidnight);
  });

  it('moves a running trial end up to the next Tunis midnight, never earlier', async () => {
    const afternoon = await store({
      subscriptionStatus: 'trial',
      trialEndsAt: new Date('2026-11-30T14:37:00+01:00'),
    });
    // 23:30 UTC is already the next day in Tunis.
    const lateUtc = await store({
      subscriptionStatus: 'trial',
      trialEndsAt: new Date('2026-11-30T23:30:00Z'),
    });

    await run();

    expect(await endOf(afternoon)).toBe(new Date('2026-12-01T00:00:00+01:00').toISOString());
    expect(await endOf(lateUtc)).toBe(new Date('2026-12-02T00:00:00+01:00').toISOString());
    expect(logs).toEqual(['establishments: 2 trial end(s) moved to the next Tunis midnight']);
  });

  it('leaves a midnight end, an ended trial, a paid store and a trial with no end as they are', async () => {
    const midnight = await store({
      subscriptionStatus: 'trial',
      trialEndsAt: new Date('2026-12-01T00:00:00+01:00'),
    });
    const ended = await store({
      subscriptionStatus: 'suspended',
      trialEndsAt: new Date('2026-11-10T14:37:00+01:00'),
    });
    const paid = await store({
      subscriptionStatus: 'paid',
      trialEndsAt: new Date('2026-10-10T14:37:00+01:00'),
    });
    const noEnd = await store({ subscriptionStatus: 'trial' });

    await run();

    expect(await endOf(midnight)).toBe(new Date('2026-12-01T00:00:00+01:00').toISOString());
    expect(await endOf(ended)).toBe(new Date('2026-11-10T14:37:00+01:00').toISOString());
    expect(await endOf(paid)).toBe(new Date('2026-10-10T14:37:00+01:00').toISOString());
    expect(await endOf(noEnd)).toBeUndefined();
  });

  it('writes nothing on a rerun', async () => {
    await store({
      subscriptionStatus: 'trial',
      trialEndsAt: new Date('2026-11-30T14:37:00+01:00'),
    });
    await run();
    logs.length = 0;

    await run();

    expect(logs).toEqual(['establishments: 0 trial end(s) moved to the next Tunis midnight']);
  });
});
