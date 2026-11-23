/**
 * Release step `public-store-identity`: every approved store has its public
 * page address, on a real replica set.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/public-store-identity
 */
import { EstablishmentStatus } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { RELEASE_STEPS } from '../release-steps';
import { publicStoreIdentity } from '../release-steps/public-store-identity';

describe('Release step public-store-identity (real MongoDB replica set)', () => {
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
    await publicStoreIdentity.run({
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
    expect(RELEASE_STEPS).toContain(publicStoreIdentity);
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
    // An older document with no status was never approved; nor is a status added later.
    ['a store with no status', { status: undefined }],
    ['a store in a status not listed as approved', { status: 'ARCHIVED' }],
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
    expect(logs).toEqual([
      'establishments: 0 public address(es) claimed, 0 left without one',
      'establishments: 0 Founding Partner date(s) from approval',
    ]);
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
    expect(logs).toEqual([
      'establishments: 1 approved store(s) would get a public address, 0 a Founding Partner date',
    ]);
    const indexes = await establishments().indexes();
    expect(indexes.some(i => i.name === 'public_slug_unique')).toBe(false);
  });

  it('says how many stores are left without an address when every candidate is taken', async () => {
    const id = await store();
    const shortId = id.toHexString().slice(-6);
    for (const slug of [
      'chez-ali-tunis',
      ...Array.from({ length: 8 }, (_, n) => `chez-ali-tunis-${n + 2}`),
      `chez-ali-tunis-${shortId}`,
    ]) {
      await store({ publicSlug: slug });
    }

    await run();

    expect(await slugOf(id)).toBeUndefined();
    expect(logs[0]).toBe('establishments: 0 public address(es) claimed, 1 left without one');
  });

  describe('Founding Partner from the approval date', () => {
    const partnerAt = async (id: Types.ObjectId) =>
      (await establishments().findOne({ _id: id }))?.['foundingPartnerAt'] as Date | undefined;

    it('gives a store approved before the cutoff without the date its approval date', async () => {
      // Approved by the version still serving while this one deployed.
      const verifiedAt = new Date('2026-11-23T10:00:00+01:00');
      const id = await store({ verifiedAt, publicSlug: 'already-here' });

      await run();

      expect(await partnerAt(id)).toEqual(verifiedAt);
      expect(logs[1]).toBe('establishments: 1 Founding Partner date(s) from approval');
    });

    it.each([
      ['approved on 1 January in Tunis', { verifiedAt: new Date('2027-01-01T00:00:00+01:00') }],
      // No approval date: the sign-up date is the migration's rule, used once, never here.
      ['with no approval date', { createdAt: new Date('2026-01-01T00:00:00Z') }],
      [
        'pending',
        { status: EstablishmentStatus.PENDING, verifiedAt: new Date('2026-11-01T00:00:00Z') },
      ],
    ])('gives none to a store %s', async (_l, fields) => {
      const id = await store(fields);

      await run();

      expect(await partnerAt(id)).toBeUndefined();
    });

    it('never moves a date already set', async () => {
      const since = new Date('2026-10-01T00:00:00+01:00');
      const id = await store({
        verifiedAt: new Date('2026-11-02T00:00:00Z'),
        foundingPartnerAt: since,
      });

      await run();

      expect(await partnerAt(id)).toEqual(since);
    });
  });
});
