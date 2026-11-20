/**
 * Migration 20261120-01 against a real MongoDB replica set.
 *
 * `system_configs.configKey_1` was unique over every version, and every
 * version shares `platform_config`, so the second save of the admin settings
 * failed (E11000). The migration replaces it with `one_active_config`
 * (unique among active versions), after switching off all but the newest of
 * several active versions, which that index would refuse.
 *
 *   pnpm --filter @foodwaste/backend test:db:local src/database/__tests__/one-active-config-version
 */
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { ONE_ACTIVE_CONFIG_INDEX } from '../../admin/schemas/system-config.schema';
import { MIGRATIONS } from '../migrations';
import { oneActiveConfigVersion } from '../migrations/20261120-01-one-active-config-version';

const MONGO_URI = requireMongoTestUri();
const KEY = 'platform_config';
const LONG_AGO = new Date('2026-09-01T09:00:00.000Z');

type Json = Record<string, unknown>;

describe('Migration 20261120-01 one active config version (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_one_active_config_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const configs = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db.collection('system_configs');
  };

  const run = async (): Promise<void> => {
    if (!connection.db) {
      throw new Error('no db');
    }
    await oneActiveConfigVersion.up({ db: connection.db, connection, log: m => logs.push(m) });
  };

  /**
   * The collection as the old schema left it: `configKey_1` unique. Several
   * versions of one key can only exist where that index was never built
   * (`autoIndex` is off in production), so there it is built without
   * uniqueness, which is how the release step would have reported it.
   */
  const withOldIndex = async (versions: Json[]): Promise<void> => {
    await configs().insertMany(versions);
    const oneVersionPerKey = new Set(versions.map(v => v['configKey'])).size === versions.length;
    await configs().createIndex(
      { configKey: 1 },
      { name: 'configKey_1', ...(oneVersionPerKey ? { unique: true } : {}) },
    );
  };

  const version = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    configKey: KEY,
    version: '1.0.1',
    isActive: true,
    createdAt: LONG_AGO,
    updatedAt: LONG_AGO,
    ...over,
  });

  const indexNames = async (): Promise<string[]> => {
    const indexes = await configs().indexes();
    return indexes.map(index => String(index.name)).sort();
  };

  it('is registered', () => {
    expect(MIGRATIONS).toContain(oneActiveConfigVersion);
  });

  it('replaces configKey_1 with one_active_config, as the schema declares it', async () => {
    const only = version();
    await withOldIndex([only]);

    await run();

    expect(await indexNames()).toEqual(['_id_', ONE_ACTIVE_CONFIG_INDEX.options.name]);
    const built = (await configs().indexes()).find(
      index => index.name === ONE_ACTIVE_CONFIG_INDEX.options.name,
    );
    expect(built).toMatchObject({
      key: ONE_ACTIVE_CONFIG_INDEX.fields,
      unique: true,
      partialFilterExpression: ONE_ACTIVE_CONFIG_INDEX.options.partialFilterExpression,
    });
    expect(await configs().find().toArray()).toEqual([only]);
  });

  it('afterwards a second version is stored, and a second active one is refused', async () => {
    await withOldIndex([version()]);
    await run();

    await configs().insertOne(version({ version: '1.0.0', isActive: false }));
    await expect(configs().insertOne(version({ version: '1.0.2' }))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('of several active versions keeps the newest active, by createdAt then _id', async () => {
    const oldest = version({ version: '1.0.1', createdAt: new Date('2026-10-01T00:00:00Z') });
    const tiedLow = version({
      _id: new Types.ObjectId('650000000000000000000001'),
      version: '1.0.2',
      createdAt: new Date('2026-11-01T00:00:00Z'),
    });
    const tiedHigh = version({
      _id: new Types.ObjectId('650000000000000000000002'),
      version: '1.0.3',
      createdAt: new Date('2026-11-01T00:00:00Z'),
    });
    const inactive = version({ version: '1.0.0', isActive: false });
    const otherKey = version({ configKey: 'other_config' });
    await withOldIndex([oldest, tiedLow, tiedHigh, inactive, otherKey]);

    await run();

    const stored = await configs().find().sort({ version: 1 }).toArray();
    expect(stored.map(v => [v['configKey'], v['version'], v['isActive']])).toEqual([
      [KEY, '1.0.0', false],
      [KEY, '1.0.1', false],
      ['other_config', '1.0.1', true],
      [KEY, '1.0.2', false],
      [KEY, '1.0.3', true],
    ]);
    // Not an edit of the versions: their timestamps stay.
    expect(stored.every(v => (v['updatedAt'] as Date).getTime() === LONG_AGO.getTime())).toBe(true);
    expect(logs.join('\n')).toContain('2 version(s) switched off');
  });

  it('leaves a collection with no active version as it is, and says so', async () => {
    const inactive = version({ isActive: false });
    await withOldIndex([inactive]);

    await run();

    expect(await configs().find().toArray()).toEqual([inactive]);
    expect(logs.join('\n')).toContain('no active version');
  });

  it('a database without the collection: nothing is created, the release step builds the index', async () => {
    await run();

    if (!connection.db) {
      throw new Error('no db');
    }
    const names = await connection.db.listCollections({ name: 'system_configs' }).toArray();
    expect(names).toEqual([]);
  });

  it('a rerun changes nothing', async () => {
    await withOldIndex([version()]);
    await run();
    const indexes = await configs().indexes();
    const stored = await configs().find().toArray();

    await run();

    expect(await configs().indexes()).toEqual(indexes);
    expect(await configs().find().toArray()).toEqual(stored);
  });
});
