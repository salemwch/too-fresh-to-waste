/**
 * `getOrSetInNamespace` / `invalidateNamespace`: cache-aside whose
 * invalidation also retires a value a slow read stores after it, through a
 * generation per namespace. The race itself is proven against a real Redis in
 * `offers/__tests__/discovery-cache-race.integration.spec.ts`; this file holds
 * the Redis commands and the failure paths a real Redis cannot be made to take.
 */

import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';

import { RedisService } from '../../../redis/redis.service';
import { CacheService, cacheGenerationKey } from '../cache.service';

import type { TestingModule } from '@nestjs/testing';

const NS = 'offers:featured:';
const GEN_KEY = cacheGenerationKey(NS);

describe('CacheService namespaces', () => {
  let service: CacheService;
  let warn: jest.SpyInstance;

  const transaction = {
    set: jest.fn(),
    incr: jest.fn(),
    exec: jest.fn(),
  };
  const redis = {
    get: jest.fn(),
    set: jest.fn(),
    setEx: jest.fn(),
    multi: jest.fn(),
    scan: jest.fn(),
    del: jest.fn(),
  };
  const redisService = { getClient: jest.fn() };

  beforeEach(async () => {
    jest.resetAllMocks();
    redisService.getClient.mockResolvedValue(redis);
    redis.setEx.mockResolvedValue('OK');
    redis.set.mockResolvedValue('OK');
    redis.multi.mockReturnValue(transaction);
    transaction.set.mockReturnValue(transaction);
    transaction.incr.mockReturnValue(transaction);
    transaction.exec.mockResolvedValue(['OK', 2]);
    redis.scan.mockResolvedValue({ cursor: '0', keys: [] });
    redis.del.mockResolvedValue(0);

    const module: TestingModule = await Test.createTestingModule({
      providers: [CacheService, { provide: RedisService, useValue: redisService }],
    }).compile();

    service = module.get(CacheService);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps the generation outside the namespace, so purging the namespace never resets it', () => {
    expect(GEN_KEY.startsWith(NS)).toBe(false);
  });

  describe('getOrSetInNamespace', () => {
    it('serves the value stored under the current generation', async () => {
      redis.get.mockImplementation(async (key: string) => {
        const reply = await Promise.resolve(
          key === GEN_KEY ? '41' : JSON.stringify({ page: 'cached' }),
        );
        return reply;
      });
      const factory = jest.fn();

      const value = await service.getOrSetInNamespace(NS, '1:10', factory, 120);

      expect(value).toEqual({ page: 'cached' });
      expect(redis.get.mock.calls).toEqual([[GEN_KEY], [`${NS}41:1:10`]]);
      expect(factory).not.toHaveBeenCalled();
    });

    it('stores a miss under the current generation with the TTL', async () => {
      redis.get.mockImplementation(async (key: string) => {
        const reply = await Promise.resolve(key === GEN_KEY ? '41' : null);
        return reply;
      });

      const value = await service.getOrSetInNamespace(
        NS,
        '1:10',
        jest.fn().mockResolvedValue({ page: 'fresh' }),
        120,
      );

      expect(value).toEqual({ page: 'fresh' });
      expect(redis.setEx).toHaveBeenCalledWith(`${NS}41:1:10`, 120, '{"page":"fresh"}');
    });

    it('seeds a namespace with no generation from the clock and uses the stored seed', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      // No generation yet; after the NX seed, another worker's seed is the one stored.
      redis.get.mockResolvedValueOnce(null).mockResolvedValueOnce('1699999999999');
      redis.get.mockResolvedValue(null);

      await service.getOrSetInNamespace(NS, '1:10', jest.fn().mockResolvedValue('fresh'), 120);

      expect(redis.set).toHaveBeenCalledWith(GEN_KEY, '1700000000000', { NX: true });
      expect(redis.setEx).toHaveBeenCalledWith(`${NS}1699999999999:1:10`, 120, '"fresh"');
    });

    it('builds the value uncached when the generation cannot be read, and logs it', async () => {
      redis.get.mockRejectedValue(new Error('ECONNREFUSED'));
      const factory = jest.fn().mockResolvedValue({ page: 'fresh' });

      const value = await service.getOrSetInNamespace(NS, '1:10', factory, 120);

      expect(value).toEqual({ page: 'fresh' });
      expect(factory).toHaveBeenCalledTimes(1);
      expect(redis.setEx).not.toHaveBeenCalled();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining(`"${GEN_KEY}": ECONNREFUSED`));
    });

    it('builds the value uncached when the seed it wrote is gone before it reads it back', async () => {
      redis.get.mockResolvedValue(null);
      const factory = jest.fn().mockResolvedValue('fresh');

      const value = await service.getOrSetInNamespace(NS, '1:10', factory, 120);

      expect(value).toBe('fresh');
      expect(redis.setEx).not.toHaveBeenCalled();
    });
  });

  describe('invalidateNamespace', () => {
    it('moves the namespace to a new generation, seeded first, and purges its stored values', async () => {
      jest.spyOn(Date, 'now').mockReturnValue(1_700_000_000_000);
      redis.scan.mockResolvedValue({ cursor: '0', keys: [`${NS}41:1:10`] });

      await service.invalidateNamespace(NS);

      expect(transaction.set).toHaveBeenCalledWith(GEN_KEY, '1700000000000', { NX: true });
      expect(transaction.incr).toHaveBeenCalledWith(GEN_KEY);
      expect(transaction.exec).toHaveBeenCalledTimes(1);
      expect(redis.scan).toHaveBeenCalledWith('0', expect.objectContaining({ MATCH: `${NS}*` }));
      expect(redis.del).toHaveBeenCalledWith([`${NS}41:1:10`]);
    });

    it('resolves and logs when the generation cannot be moved', async () => {
      transaction.exec.mockRejectedValue(new Error('ECONNREFUSED'));

      await expect(service.invalidateNamespace(NS)).resolves.toBeUndefined();

      expect(warn).toHaveBeenCalledWith(
        expect.stringContaining(`GENERATION bump failed for "${GEN_KEY}": ECONNREFUSED`),
      );
    });

    it('refuses an empty namespace without touching Redis: its purge would delete every key', async () => {
      await expect(service.invalidateNamespace('')).rejects.toThrow('cannot be empty');

      expect(redisService.getClient).not.toHaveBeenCalled();
    });
  });
});
