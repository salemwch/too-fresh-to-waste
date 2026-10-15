/**
 * IndexSyncService against a real MongoDB replica set: with autoIndex off, as
 * in production, a declared index that is missing from the database is created
 * by the sync, and an index already there is left exactly as it was.
 */
import { Logger } from '@nestjs/common';
import mongoose, { Connection } from 'mongoose';

import { requireMongoTestUri } from '../../../../test/helpers/mongo-test-uri';
import { OrderSchema } from '../../../orders/schemas/order.schema';
import type { CronLockService } from '../cron-lock.service';
import { IndexSyncService } from '../index-sync.service';

const MONGO_URI = requireMongoTestUri();
const DB_NAME = `tftw_index_sync_${process.pid}`;

describe('IndexSyncService - against a real MongoDB replica set', () => {
  let connection: Connection;

  beforeAll(async () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    // autoIndex off, as production runs: nothing builds indexes but the sync.
    connection = mongoose.createConnection(MONGO_URI, { dbName: DB_NAME, autoIndex: false });
    await connection.asPromise();
    connection.model('Order', OrderSchema);
    await connection.model('Order').createCollection();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const indexNames = async (): Promise<string[]> => {
    const indexes = await connection.collection('orders').indexes();
    return indexes.map(index => String(index.name));
  };

  const service = () =>
    new IndexSyncService(connection, {
      runExclusive: async (_name: string, _ttl: number, task: () => Promise<unknown>) => {
        const result = await task();
        return result;
      },
    } as unknown as CronLockService);

  it('creates a declared index that is missing, such as the order idempotency guarantee', async () => {
    expect(await indexNames()).not.toContain('uniq_customer_idempotency_key');

    const result = await service().sync();

    expect(result).toEqual({ models: 1, failed: [] });
    expect(await indexNames()).toContain('uniq_customer_idempotency_key');
  });

  it('is a no-op the second time: the same indexes, nothing dropped', async () => {
    const before = (await indexNames()).sort();

    await service().sync();

    expect((await indexNames()).sort()).toEqual(before);
  });
});
