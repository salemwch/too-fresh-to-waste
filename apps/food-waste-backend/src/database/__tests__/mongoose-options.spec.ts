/**
 * The app's Mongoose options wire in the pool settings and the pool count.
 *
 * test/boot/app-module-wiring.integration.spec.ts builds AppModule's graph,
 * but it proves only that every provider resolves, not which options the
 * connection got. Without this the two halves could come apart silently: drop
 * the attach and the pool gauges and health check report nothing; drop the
 * spread and the old churning pool defaults return.
 */

import { ConfigService } from '@nestjs/config';
import type { MongoClient } from 'mongodb';
import type { Connection } from 'mongoose';

import { mongoPoolOptions } from '../mongo-pool-options';
import { MongoPoolStats } from '../mongo-pool-stats';
import { mongooseModuleOptions } from '../mongoose-options';

describe('mongooseModuleOptions', () => {
  it('uses the pool settings from mongoPoolOptions', () => {
    const config = new ConfigService({ MONGO_MIN_POOL_SIZE: '3' });

    expect(mongooseModuleOptions(config)).toMatchObject(mongoPoolOptions(config));
    expect(mongooseModuleOptions(new ConfigService({}))).toMatchObject({
      minPoolSize: 2,
      maxIdleTimeMS: 300_000,
    });
  });

  it('attaches the pool count to the client as the connection is created', () => {
    const stats = new MongoPoolStats();
    const on = jest.fn();
    const client = { on, off: jest.fn() } as unknown as MongoClient;
    const connection = { getClient: () => client } as unknown as Connection;

    const options = mongooseModuleOptions(new ConfigService({}), stats);
    expect(stats.snapshot()).toBeNull();

    options.onConnectionCreate?.(connection);

    expect(stats.snapshot()).toEqual({ total: 0, inUse: 0, available: 0, maxInUsePerServer: 0 });
    expect(on.mock.calls.map(([event]) => event as string)).toEqual([
      'connectionReady',
      'connectionClosed',
      'connectionCheckedOut',
      'connectionCheckedIn',
    ]);
  });
});
