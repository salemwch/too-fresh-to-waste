/**
 * IndexSyncService: the automatic `db:create-indexes`. What matters is that
 * it runs only where autoIndex is off, only under the lock, never blocks or
 * fails the boot, and keeps going past a model whose indexes conflict.
 * The real-database half is index-sync.integration.spec.ts.
 */
import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

import { CronLockName, CronLockTtl } from '../../constants/cron-lock.constant';
import type { CronLockService } from '../cron-lock.service';
import { IndexSyncService } from '../index-sync.service';

const settle = async (): Promise<void> => {
  await new Promise(resolve => setImmediate(resolve));
};

function setup({ conflictOn }: { conflictOn?: string } = {}) {
  const model = (name: string) => ({
    modelName: name,
    createIndexes: jest.fn(async () => {
      await Promise.resolve();
      if (name === conflictOn) {
        throw new Error('IndexOptionsConflict');
      }
    }),
  });
  const models = { Order: model('Order'), Offer: model('Offer'), User: model('User') };
  const runExclusive = jest.fn(
    async (_name: string, _ttl: number, task: () => Promise<unknown>) => {
      const result = await task();
      return result;
    },
  );
  const service = new IndexSyncService(
    { models } as unknown as Connection,
    { runExclusive } as unknown as CronLockService,
  );
  return { service, models, runExclusive };
}

describe('IndexSyncService', () => {
  const env = process.env['NODE_ENV'];

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    process.env['NODE_ENV'] = env;
  });

  it('creates the indexes of every registered model, under the index-sync lock', async () => {
    const { service, models, runExclusive } = setup();

    const result = await service.sync();

    expect(runExclusive).toHaveBeenCalledWith(
      CronLockName.INDEX_SYNC,
      CronLockTtl.HEAVY,
      expect.any(Function),
    );
    for (const m of Object.values(models)) {
      expect(m.createIndexes).toHaveBeenCalledTimes(1);
    }
    expect(result).toEqual({ models: 3, failed: [] });
  });

  it('keeps going past a model whose indexes conflict, and reports it', async () => {
    const { service, models } = setup({ conflictOn: 'Offer' });

    const result = await service.sync();

    expect(models.User.createIndexes).toHaveBeenCalledTimes(1);
    expect(result).toEqual({ models: 3, failed: ['Offer'] });
    expect(jest.mocked(Logger.prototype.error)).toHaveBeenCalledWith(
      expect.stringContaining('Indexes for Offer not created'),
    );
  });

  it('does nothing when another replica holds the lock', async () => {
    const { service, models, runExclusive } = setup();
    runExclusive.mockResolvedValueOnce(undefined);

    await expect(service.sync()).resolves.toBeUndefined();
    expect(models.Order.createIndexes).not.toHaveBeenCalled();
  });

  it('runs at boot in production, without holding up the boot', async () => {
    process.env['NODE_ENV'] = 'production';
    const { service, models } = setup();

    // Returns at once; the sync carries on afterwards.
    expect(service.onApplicationBootstrap()).toBeUndefined();
    await settle();
    await settle();

    expect(models.Order.createIndexes).toHaveBeenCalledTimes(1);
  });

  it.each(['development', 'test', undefined])(
    'leaves NODE_ENV=%s alone (autoIndex already builds indexes there)',
    async nodeEnv => {
      if (nodeEnv === undefined) {
        delete process.env['NODE_ENV'];
      } else {
        process.env['NODE_ENV'] = nodeEnv;
      }
      const { service, runExclusive } = setup();

      service.onApplicationBootstrap();
      await settle();

      expect(runExclusive).not.toHaveBeenCalled();
    },
  );

  it('never lets a failed sync reach the boot (logged instead)', async () => {
    process.env['NODE_ENV'] = 'production';
    const { service, runExclusive } = setup();
    runExclusive.mockRejectedValueOnce(new Error('redis exploded'));

    expect(() => service.onApplicationBootstrap()).not.toThrow();
    await settle();

    expect(jest.mocked(Logger.prototype.error)).toHaveBeenCalledWith(
      expect.stringContaining('Index sync failed: redis exploded'),
    );
  });
});
