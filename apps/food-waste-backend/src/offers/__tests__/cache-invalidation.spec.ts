/**
 * What an offer write does with the cached discovery lists, through the real
 * `CacheService` over a fake Redis client: it waits until every list it
 * changed moved to a new generation before it answers, and a Redis that
 * fails never fails the write (`CacheService` logs the failure and the old
 * pages then live until their TTL).
 *
 * The answer reaching a read right after the write is proven over HTTP on a
 * real Redis in `discovery-cache-race.integration.spec.ts`; this file holds the
 * Redis failures a real Redis cannot be made to take.
 */

import { Logger } from '@nestjs/common';

import { CacheService, cacheGenerationKey } from '../../common/services/cache.service';
import { OffersService, type AdminOfferAction } from '../offers.service';

import type { RedisService } from '../../redis/redis.service';

const FEATURED = 'offers:featured:';
const URGENT = 'offers:urgent:';

/** The slice of the node-redis client `invalidateNamespace` uses. */
interface FakeRedis {
  multi: jest.Mock;
  exec: jest.Mock;
  scan: jest.Mock;
  del: jest.Mock;
}

function fakeRedis(): FakeRedis {
  const exec = jest.fn().mockResolvedValue(['OK', 2]);
  const transaction = { set: jest.fn(), incr: jest.fn(), exec };
  transaction.set.mockReturnValue(transaction);
  transaction.incr.mockReturnValue(transaction);
  return {
    multi: jest.fn().mockReturnValue(transaction),
    exec,
    scan: jest.fn().mockResolvedValue({ cursor: '0', keys: [] }),
    del: jest.fn().mockResolvedValue(0),
  };
}

/**
 * An `OffersService` holding only the real `CacheService` over `getClient`.
 * `Object.create` on the real prototype runs the real methods without wiring
 * the service's unrelated collaborators; nothing here reaches them.
 */
function buildService(getClient: jest.Mock): {
  purge: (action: AdminOfferAction) => Promise<void>;
} {
  const cacheService = new CacheService({ getClient } as unknown as RedisService);
  const service = Object.create(OffersService.prototype) as OffersService;
  Object.assign(service, { cacheService });
  return {
    purge: async action => {
      await service.purgeDiscoveryListsAfter(action);
    },
  };
}

/** The generations a fake client was asked to move, from its MULTI calls. */
function movedGenerations(redis: FakeRedis): string[] {
  const transaction = redis.multi.mock.results[0]?.value as { incr: jest.Mock } | undefined;
  return (transaction?.incr.mock.calls ?? []).map(call => String(call[0]));
}

describe('OffersService - discovery lists after a write (real CacheService)', () => {
  let warn: jest.SpyInstance;
  let unhandled: jest.Mock;

  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    unhandled = jest.fn();
    process.on('unhandledRejection', unhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', unhandled);
    jest.restoreAllMocks();
  });

  it('moves the generation of every list the action changes, and logs nothing', async () => {
    const redis = fakeRedis();
    const { purge } = buildService(jest.fn().mockResolvedValue(redis));

    await purge('delete');

    expect(movedGenerations(redis).sort()).toEqual(
      [cacheGenerationKey(FEATURED), cacheGenerationKey(URGENT)].sort(),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it('answers only once every list moved to its new generation', async () => {
    // Fire-and-forget answered first: a read sent right after the answer was
    // served the page from before the write.
    const redis = fakeRedis();
    const releases: Array<() => void> = [];
    redis.exec.mockImplementation(async () => {
      const reply = await new Promise(resolve => {
        releases.push(() => resolve(['OK', 2]));
      });
      return reply;
    });
    const { purge } = buildService(jest.fn().mockResolvedValue(redis));
    let answered = false;

    const write = purge('enable').then(() => {
      answered = true;
    });
    await new Promise(resolve => setImmediate(resolve));

    // Both lists are moving at once (not one after the other), and the write waits.
    expect(releases).toHaveLength(2);
    expect(answered).toBe(false);
    releases[0]?.();
    await new Promise(resolve => setImmediate(resolve));
    expect(answered).toBe(false);
    releases[1]?.();
    await write;
    expect(answered).toBe(true);
  });

  describe.each([
    {
      failure: 'Redis is unreachable',
      getClient: (): jest.Mock => jest.fn().mockRejectedValue(new Error('connect ECONNREFUSED')),
      reason: 'connect ECONNREFUSED',
    },
    {
      failure: 'every Redis command fails',
      getClient: (): jest.Mock => {
        const redis = fakeRedis();
        redis.exec.mockRejectedValue(new Error('READONLY'));
        redis.scan.mockRejectedValue(new Error('READONLY'));
        return jest.fn().mockResolvedValue(redis);
      },
      reason: 'READONLY',
    },
  ])('when $failure', ({ getClient: failingClient, reason }) => {
    it('the write still answers, with no unhandled rejection', async () => {
      const { purge } = buildService(failingClient());

      await expect(purge('feature')).resolves.toBeUndefined();
      await new Promise(resolve => setImmediate(resolve));

      expect(unhandled).not.toHaveBeenCalled();
    });

    it('CacheService logs the failed generation move and purge, naming the list', async () => {
      const { purge } = buildService(failingClient());

      await purge('feature');

      const messages = warn.mock.calls.map(call => String(call[0]));
      expect(messages).toEqual(
        expect.arrayContaining([
          `Cache GENERATION bump failed for "${cacheGenerationKey(FEATURED)}": ${reason}`,
          `Cache DEL_BY_PREFIX failed for "${FEATURED}": ${reason}`,
        ]),
      );
      expect(messages).toHaveLength(2);
    });
  });
});
