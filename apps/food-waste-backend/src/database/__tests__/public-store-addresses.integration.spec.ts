/**
 * Release step `public-store-addresses`: every approved store has its public
 * page address, on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/public-store-addresses
 */
import { EstablishmentStatus } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { RELEASE_STEPS } from '../release-steps';
import { publicStoreAddresses } from '../release-steps/public-store-addresses';

describe('Release step public-store-addresses (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(requireMongoTestUri(), {
      dbName: `tftw_public_addresses_${process.pid}_${Date.now()}`,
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
  const run = async (dryRun = false): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await publicStoreAddresses.run({
      db: connection.db,
      connection,
      log: m => logs.push(m),
      dryRun,
    });
  };
  const store = async (fields: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await establishments().insertOne({
      _id,
      name: 'Chez Ali',
      type: 'restaurant',
      address: { city: 'Tunis' },
      status: EstablishmentStatus.ACTIVE,
      isDeleted: false,
      ...fields,
    });
    return _id;
  };
  const slugOf = async (id: Types.ObjectId) =>
    (await establishments().findOne({ _id: id }))?.['publicSlug'] as string | undefined;

  it('runs on every deploy', () => {
    expect(RELEASE_STEPS).toContain(publicStoreAddresses);
  });

  it.each([
    ['an active store', EstablishmentStatus.ACTIVE],
    ['a suspended store', EstablishmentStatus.SUSPENDED],
    ['an inactive store', EstablishmentStatus.INACTIVE],
  ])('%s gets its address', async (_l, status) => {
    const id = await store({ status });

    await run();

    expect(await slugOf(id)).toBe('chez-ali-tunis');
  });

  it.each([
    ['a pending store', { status: EstablishmentStatus.PENDING }],
    ['a rejected store', { status: EstablishmentStatus.REJECTED }],
    ['a deleted store', { isDeleted: true, status: EstablishmentStatus.INACTIVE }],
  ])('%s gets none', async (_l, fields) => {
    const id = await store(fields);

    await run();

    expect(await slugOf(id)).toBeUndefined();
  });

  it('gives two stores of the same name in one city two addresses, building the unique index first', async () => {
    const first = await store();
    const second = await store();

    await run();

    expect(new Set([await slugOf(first), await slugOf(second)])).toEqual(
      new Set(['chez-ali-tunis', 'chez-ali-tunis-2']),
    );
    const indexes = await establishments().indexes();
    expect(indexes.find(i => i.name === 'public_slug_unique')).toMatchObject({
      key: { publicSlug: 1 },
      unique: true,
      partialFilterExpression: { publicSlug: { $type: 'string' } },
    });
  });

  it('skips an address another store holds, and never changes one already set', async () => {
    const holder = await store({ publicSlug: 'chez-ali-tunis', name: 'Renamed' });
    const id = await store();

    await run();
    logs.length = 0;
    await run();

    expect(await slugOf(holder)).toBe('chez-ali-tunis');
    expect(await slugOf(id)).toBe('chez-ali-tunis-2');
    expect(logs).toEqual(['establishments: 0 public address(es) claimed']);
  });

  it('transliterates an Arabic name', async () => {
    const id = await store({ name: 'مخبزة المنزه', address: { city: 'Ariana' } });

    await run();

    expect(await slugOf(id)).toBe('mkhbzh-almnzh-ariana');
  });

  it('a dry run counts and writes nothing, index included', async () => {
    const id = await store();

    await run(true);

    expect(await slugOf(id)).toBeUndefined();
    expect(logs).toEqual(['establishments: 1 approved store(s) would get a public address']);
    const indexes = await establishments().indexes();
    expect(indexes.some(i => i.name === 'public_slug_unique')).toBe(false);
  });
});
