/**
 * Migration 20261123-02: every store approved on or before 2026-12-31 (Tunis)
 * becomes a Founding Partner, on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/founding-partners
 */
import { EstablishmentStatus } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { MIGRATIONS } from '../migrations';
import { foundingPartners } from '../migrations/20261123-02-founding-partners';

describe('Migration 20261123-02 founding partners (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_founding_${process.pid}_${Date.now()}`,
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
    await foundingPartners.up({ db: connection.db, connection, log: m => logs.push(m) });
  };
  const october = new Date('2026-10-03T09:00:00+01:00');
  const store = async (fields: Record<string, unknown>): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await establishments().insertOne({
      _id,
      name: 'Chez Ali',
      status: EstablishmentStatus.ACTIVE,
      isDeleted: false,
      createdAt: new Date('2026-09-20T09:00:00+01:00'),
      verifiedAt: october,
      ...fields,
    });
    return _id;
  };
  const foundingOf = async (id: Types.ObjectId) =>
    (await establishments().findOne({ _id: id }))?.['foundingPartnerAt'] as Date | undefined;

  it('is registered, so the release step runs it', () => {
    expect(MIGRATIONS).toContain(foundingPartners);
  });

  it.each([
    ['an active store', EstablishmentStatus.ACTIVE],
    ['a suspended store', EstablishmentStatus.SUSPENDED],
    ['an inactive store', EstablishmentStatus.INACTIVE],
  ])('%s approved in October is a Founding Partner from its approval', async (_l, status) => {
    const id = await store({ status });

    await run();

    expect(await foundingOf(id)).toEqual(october);
  });

  it('dates it from sign-up when the store was never verified', async () => {
    const created = new Date('2026-08-01T10:00:00+01:00');
    const id = await store({ verifiedAt: undefined, createdAt: created });

    await run();

    expect(await foundingOf(id)).toEqual(created);
  });

  it.each([
    ['a pending store', { status: EstablishmentStatus.PENDING }],
    ['a rejected store', { status: EstablishmentStatus.REJECTED }],
    ['a deleted store', { isDeleted: true, status: EstablishmentStatus.INACTIVE }],
    ['a store approved on 1 January in Tunis', { verifiedAt: new Date('2026-12-31T23:00:00Z') }],
    ['a store with no date at all', { verifiedAt: undefined, createdAt: undefined }],
  ])('%s is not', async (_l, fields) => {
    const id = await store(fields);

    await run();

    expect(await foundingOf(id)).toBeUndefined();
  });

  it('never moves a date already set, and a rerun writes nothing', async () => {
    const earlier = new Date('2026-07-01T00:00:00+01:00');
    const kept = await store({ foundingPartnerAt: earlier });
    const filled = await store({});

    await run();
    logs.length = 0;
    await run();

    expect(await foundingOf(kept)).toEqual(earlier);
    expect(await foundingOf(filled)).toEqual(october);
    expect(logs).toEqual(['establishments: 0 Founding Partner date(s)']);
  });
});
