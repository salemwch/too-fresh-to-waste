import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Model } from 'mongoose';

import type { RedisService } from '../../redis/redis.service';
import type { RefreshTokenDocument } from '../schemas/refresh-token.schema';

import { ORPHANED_REVOKE_REASON, ROTATION_REVOKE_REASON } from './session-reasons';
import { SessionRevocationService } from './session-revocation.service';

/*
 * The ended-session list in isolation, with an in-memory stand-in for Redis
 * whose failures can be switched on. The real Redis and the HTTP path are in
 * auth/__tests__/access-token-revocation.integration.spec.ts.
 */

const KEY = (sid: string): string => `auth:ended-session:${sid}`;
const USER = '507f1f77bcf86cd799439011';

/** MongoDB, as far as this service reads it: the families TokenService ended. */
class FakeDb {
  readonly ended = new Set<string>();
  readonly filters: Array<Record<string, unknown>> = [];
  /** Families revoked for a reason that ends sessions, as the resync reads them. */
  readonly revoked: Array<{ familyId: string; revokedAt: Date }> = [];
  readonly findFilters: Array<Record<string, unknown>> = [];
  fail = false;
  /** While set, the resync query waits on it: a rebuild caught mid-flight. */
  gate: Promise<void> | null = null;

  model(): Model<RefreshTokenDocument> {
    return {
      find: (filter: Record<string, unknown>) => {
        const chain = {
          select: () => chain,
          lean: () => chain,
          exec: async () => {
            this.findFilters.push(filter);
            if (this.gate) {
              await this.gate;
            }
            if (this.fail) {
              throw new Error('MongoServerSelectionError');
            }
            const since = (filter['revokedAt'] as { $gt: Date }).$gt.getTime();
            const rows = await Promise.resolve(
              this.revoked.filter(row => row.revokedAt.getTime() > since),
            );
            return rows;
          },
        };
        return chain;
      },
      exists: (filter: Record<string, unknown>) => ({
        exec: async () => {
          this.filters.push(filter);
          if (this.fail) {
            throw new Error('MongoServerSelectionError');
          }
          const found = this.ended.has(String(filter['familyId'])) && filter['userId'] === USER;
          const reply = await Promise.resolve(found ? { _id: 'token' } : null);
          return reply;
        },
      }),
    } as unknown as Model<RefreshTokenDocument>;
  }
}

/** A Redis shared by every "process" (service instance) built on it. */
class FakeRedis {
  readonly keys = new Map<string, { value: string; ex: number }>();
  connected = true;
  /** node-redis keeps a reconnecting client open but not ready. */
  ready = true;
  /** Commands are accepted and never answered (a half-open socket). */
  hang = false;
  failWrites = false;
  failReads = false;
  failClient = false;
  batches = 0;
  execCalls = 0;
  private readonly reconnectListeners = new Set<() => void>();

  /** A Redis without persistence restarting between requests: empty, then ready again. */
  restart(): void {
    this.keys.clear();
    for (const listener of this.reconnectListeners) {
      listener();
    }
  }

  service(): RedisService {
    return {
      onReconnect: (listener: () => void) => {
        this.reconnectListeners.add(listener);
        return () => this.reconnectListeners.delete(listener);
      },
      isConnected: () => this.connected,
      getClient: async () => {
        if (this.failClient) {
          throw new Error('pool exhausted');
        }
        const client = await Promise.resolve(this.client());
        return client;
      },
    } as unknown as RedisService;
  }

  private client(): unknown {
    const fake = this;
    const never = new Promise<never>(() => undefined);
    return {
      get isReady(): boolean {
        return fake.ready;
      },
      multi: () => {
        const pending: Array<[string, string, number]> = [];
        const batch = {
          set: (key: string, value: string, options: { EX: number }) => {
            pending.push([key, value, options.EX]);
            return batch;
          },
          exec: async () => {
            this.execCalls += 1;
            if (this.hang) {
              await never;
            }
            if (this.failWrites) {
              throw new Error('READONLY replica');
            }
            this.batches += 1;
            for (const [key, value, ex] of pending) {
              this.keys.set(key, { value, ex });
            }
            const replies = await Promise.resolve(pending.map(() => 'OK'));
            return replies;
          },
        };
        return batch;
      },
      exists: async (key: string) => {
        if (this.hang) {
          await never;
        }
        if (this.failReads) {
          throw new Error('connection reset');
        }
        const found = await Promise.resolve(this.keys.has(key) ? 1 : 0);
        return found;
      },
    };
  }
}

const config = (jwtExpiresIn?: string): ConfigService =>
  new ConfigService(jwtExpiresIn === undefined ? {} : { JWT_EXPIRES_IN: jwtExpiresIn });

describe('SessionRevocationService', () => {
  let redis: FakeRedis;
  let db: FakeDb;
  let now: number;
  let warn: jest.SpyInstance;

  beforeEach(() => {
    redis = new FakeRedis();
    db = new FakeDb();
    now = Date.UTC(2026, 9, 13, 12, 0, 0);
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  const aProcess = (jwtExpiresIn = '15m'): SessionRevocationService =>
    new SessionRevocationService(config(jwtExpiresIn), redis.service(), db.model());

  describe('how long an entry lives', () => {
    it.each([
      ['15m', 15 * 60 + 60],
      ['1h', 3_600 + 60],
      ['30s', 30 + 60],
      ['2d', 2 * 86_400 + 60],
      // TokenService signs an unparseable lifetime as 900 s; the entry must outlive that.
      ['2 hours', 900 + 60],
      ['', 900 + 60],
    ])('JWT_EXPIRES_IN=%p keeps entries %i s', (setting, seconds) => {
      expect(aProcess(setting).entryTtlSeconds).toBe(seconds);
    });

    it('uses the 15 minute default when JWT_EXPIRES_IN is unset', () => {
      const service = new SessionRevocationService(config(), redis.service(), db.model());
      expect(service.entryTtlSeconds).toBe(15 * 60 + 60);
    });

    it('writes that lifetime to Redis as the key expiry', async () => {
      await aProcess('1h').markEnded(['fam-1']);

      expect(redis.keys.get(KEY('fam-1'))).toEqual({ value: '1', ex: 3_660 });
    });

    it('keeps an entry longer when asked (a session the database could not end)', async () => {
      const yearAndADay = 366 * 86_400;
      const process = aProcess('15m');

      await process.markEnded(['fam-1'], yearAndADay);

      expect(redis.keys.get(KEY('fam-1'))?.ex).toBe(yearAndADay);
      redis.connected = false;
      now += 30 * 86_400 * 1_000;
      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
    });

    it('never keeps an entry shorter than the access-token lifetime', async () => {
      await aProcess('15m').markEnded(['fam-1'], 10);

      expect(redis.keys.get(KEY('fam-1'))?.ex).toBe(15 * 60 + 60);
    });
  });

  describe('with Redis answering', () => {
    it('an ended session is ended for every process sharing Redis', async () => {
      await aProcess().markEnded(['fam-1']);

      await expect(aProcess().isEnded(USER, 'fam-1')).resolves.toBe(true);
    });

    it('a session nobody ended is not ended', async () => {
      await aProcess().markEnded(['fam-1']);

      await expect(aProcess().isEnded(USER, 'fam-2')).resolves.toBe(false);
    });

    it('never asks MongoDB while Redis answers', async () => {
      db.ended.add('fam-2');

      await expect(aProcess().isEnded(USER, 'fam-2')).resolves.toBe(false);
      expect(db.filters).toHaveLength(0);
    });

    it('writes each distinct session once, in one round trip, and skips empty ids', async () => {
      await aProcess().markEnded(['fam-1', 'fam-1', '', 'fam-2']);

      expect([...redis.keys.keys()].sort()).toEqual([KEY('fam-1'), KEY('fam-2')]);
      expect(redis.batches).toBe(1);
    });

    it('sends nothing for no sessions', async () => {
      await aProcess().markEnded([]);
      await aProcess().markEnded(['']);

      expect(redis.batches).toBe(0);
    });
  });

  describe('when Redis is not available', () => {
    it('remembers the session in the process that ended it', async () => {
      redis.connected = false;
      const process = aProcess();

      await process.markEnded(['fam-1']);

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
      expect(redis.keys.size).toBe(0);
    });

    it('another process asks MongoDB, which holds every session TokenService ended', async () => {
      redis.connected = false;
      await aProcess().markEnded(['fam-1']);
      db.ended.add('fam-1');

      await expect(aProcess().isEnded(USER, 'fam-1')).resolves.toBe(true);
      await expect(aProcess().isEnded(USER, 'fam-2')).resolves.toBe(false);
    });

    it('asks MongoDB for a token of the family revoked for a reason that ends sessions', async () => {
      redis.connected = false;

      await aProcess().isEnded(USER, 'fam-9');

      expect(db.filters).toEqual([
        {
          userId: USER,
          familyId: 'fam-9',
          isRevoked: true,
          revokedReason: { $nin: [ROTATION_REVOKE_REASON, ORPHANED_REVOKE_REASON] },
        },
      ]);
    });

    it('scopes the MongoDB answer to the account the token names', async () => {
      redis.connected = false;
      db.ended.add('fam-1');

      await expect(aProcess().isEnded('another-user', 'fam-1')).resolves.toBe(false);
    });

    it('answers "not known to have ended" when MongoDB is down too, without throwing', async () => {
      redis.connected = false;
      db.fail = true;

      await expect(aProcess().isEnded(USER, 'fam-1')).resolves.toBe(false);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('keeps the session when the Redis write fails, and does not throw', async () => {
      redis.failWrites = true;
      const process = aProcess();

      await expect(process.markEnded(['fam-1'])).resolves.toBeUndefined();

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
      expect(warn).toHaveBeenCalledTimes(1);
    });

    it('answers from its own copy, then MongoDB, when the Redis read fails', async () => {
      const process = aProcess();
      await process.markEnded(['fam-1']);
      redis.failReads = true;
      db.ended.add('fam-3');

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
      await expect(process.isEnded(USER, 'fam-2')).resolves.toBe(false);
      await expect(process.isEnded(USER, 'fam-3')).resolves.toBe(true);
      expect(db.filters.map(filter => filter['familyId'])).toEqual(['fam-2', 'fam-3']);
    });

    it('treats a client that cannot be obtained as unavailable', async () => {
      redis.failClient = true;
      const process = aProcess();

      await process.markEnded(['fam-1']);

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
      await expect(process.isEnded(USER, 'fam-2')).resolves.toBe(false);
    });

    it('warns at most once a minute, not once per request', async () => {
      redis.failReads = true;
      const process = aProcess();

      await process.isEnded(USER, 'a');
      await process.isEnded(USER, 'b');
      now += 59_999;
      await process.isEnded(USER, 'c');
      expect(warn).toHaveBeenCalledTimes(1);

      now += 1;
      await process.isEnded(USER, 'd');
      expect(warn).toHaveBeenCalledTimes(2);
    });
  });

  describe('Redis never stalls a request', () => {
    beforeEach(() => {
      // Date stays on the spy above; only the timers are simulated.
      jest.useFakeTimers({ doNotFake: ['Date'] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('does not use a client that is open but not ready (reconnecting)', async () => {
      redis.ready = false;
      const process = aProcess();

      await process.markEnded(['fam-1']);

      expect(redis.batches).toBe(0);
      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
      await expect(aProcess().isEnded(USER, 'fam-1')).resolves.toBe(false);
    });

    it('asks MongoDB when Redis does not reply within 250 ms', async () => {
      const process = aProcess();
      await process.markEnded(['fam-1']);
      redis.hang = true;

      let settled: boolean | undefined;
      void process.isEnded(USER, 'fam-2').then(answer => {
        settled = answer;
      });
      await jest.advanceTimersByTimeAsync(249);
      expect(settled).toBeUndefined();
      await jest.advanceTimersByTimeAsync(1);
      expect(settled).toBe(false);
      expect(db.filters.map(filter => filter['familyId'])).toEqual(['fam-2']);

      // A session this process ended is refused without asking Redis at all.
      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
    });

    it('lets a sign-out finish when the Redis write is never answered', async () => {
      redis.hang = true;
      const process = aProcess();

      let done = false;
      void process.markEnded(['fam-1']).then(() => {
        done = true;
      });
      await jest.advanceTimersByTimeAsync(999);
      expect(done).toBe(false);
      await jest.advanceTimersByTimeAsync(1);
      expect(done).toBe(true);

      redis.hang = false;
      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
    });
  });

  describe('a Redis write that failed is retried', () => {
    it('lands once Redis is back, with the time the entry has left', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);
      expect(process.unsyncedCount).toBe(1);

      now += 60_000;
      redis.connected = true;
      await process.retryUnsynced();

      expect(redis.keys.get(KEY('fam-1'))?.ex).toBe(15 * 60 + 60 - 60);
      expect(process.unsyncedCount).toBe(0);
    });

    it('keeps waiting while Redis is still down', async () => {
      redis.connected = false;
      const process = aProcess();
      await process.markEnded(['fam-1']);

      await process.retryUnsynced();

      expect(process.unsyncedCount).toBe(1);
      expect(redis.keys.size).toBe(0);
    });

    it('drops an entry that expired before Redis came back, instead of writing it', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);

      now += process.entryTtlSeconds * 1_000;
      redis.connected = true;
      await process.retryUnsynced();

      expect(redis.keys.size).toBe(0);
      expect(process.unsyncedCount).toBe(0);
    });

    it('forgets entries that expire while Redis stays down, so the queue cannot grow without end', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);

      now += process.entryTtlSeconds * 1_000;
      await process.retryUnsynced();

      expect(process.unsyncedCount).toBe(0);
    });

    it('queues nothing when the write lands the first time', async () => {
      const process = aProcess();

      await process.markEnded(['fam-1']);

      expect(process.unsyncedCount).toBe(0);
    });

    describe('on its own schedule', () => {
      beforeEach(() => {
        jest.useFakeTimers({ doNotFake: ['Date'] });
      });

      afterEach(() => {
        jest.useRealTimers();
      });

      it('retries every 5 s and stops once nothing is left', async () => {
        redis.connected = false;
        const process = aProcess();
        await process.markEnded(['fam-1']);
        redis.connected = true;

        await jest.advanceTimersByTimeAsync(4_999);
        expect(redis.keys.has(KEY('fam-1'))).toBe(false);
        await jest.advanceTimersByTimeAsync(1);
        expect(redis.keys.has(KEY('fam-1'))).toBe(true);
        expect(jest.getTimerCount()).toBe(0);
      });

      it('never runs two rounds at once', async () => {
        redis.connected = false;
        const process = aProcess();
        await process.markEnded(['fam-1']);
        redis.connected = true;
        redis.hang = true;

        const first = process.retryUnsynced();
        await jest.advanceTimersByTimeAsync(0);
        // Redis coming back also starts a rebuild, with a write of its own.
        const inFlight = redis.execCalls;
        await process.retryUnsynced();
        expect(redis.execCalls).toBe(inFlight);

        await jest.advanceTimersByTimeAsync(1_000);
        await first;
        expect(process.unsyncedCount).toBe(1);
      });

      it('stops retrying when the module is destroyed', async () => {
        redis.connected = false;
        const process = aProcess();
        await process.markEnded(['fam-1']);
        expect(jest.getTimerCount()).toBe(1);

        process.onModuleDestroy();

        expect(jest.getTimerCount()).toBe(0);
      });
    });
  });

  describe('Redis is rebuilt from MongoDB', () => {
    it('writes back every session ended within one entry lifetime, with the time it has left', async () => {
      // A process that queued a write and restarted, or a Redis that lost its
      // keys: MongoDB still knows, and the rebuild puts it back.
      db.revoked.push({ familyId: 'fam-recent', revokedAt: new Date(now - 600_000) });
      db.revoked.push({ familyId: 'fam-old', revokedAt: new Date(now - 961_000) });
      const process = aProcess('15m');

      await process.resyncFromDatabase();

      expect(redis.keys.get(KEY('fam-recent'))?.ex).toBe(960 - 600);
      expect(redis.keys.has(KEY('fam-old'))).toBe(false);
      expect(db.findFilters[0]).toEqual({
        isRevoked: true,
        revokedReason: { $nin: [ROTATION_REVOKE_REASON, ORPHANED_REVOKE_REASON] },
        revokedAt: { $gt: new Date(now - 960_000) },
      });
    });

    it("includes this process's own entries, which MongoDB may not have", async () => {
      // A session whose database write failed exists only here.
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-unstored'], 365 * 86_400);
      redis.connected = true;

      await process.resyncFromDatabase();

      expect(redis.keys.get(KEY('fam-unstored'))?.ex).toBe(365 * 86_400);
      expect(process.unsyncedCount).toBe(0);
    });

    it('runs when Redis is found ready again after it was not', async () => {
      db.revoked.push({ familyId: 'fam-1', revokedAt: new Date(now - 1_000) });
      const process = aProcess();
      redis.connected = false;
      await process.isEnded(USER, 'fam-x');
      redis.connected = true;

      await process.isEnded(USER, 'fam-x');
      await Promise.resolve();
      await new Promise(resolve => setImmediate(resolve));

      expect(redis.keys.has(KEY('fam-1'))).toBe(true);
    });

    it('runs at application startup', async () => {
      db.revoked.push({ familyId: 'fam-1', revokedAt: new Date(now - 1_000) });
      const process = aProcess();

      process.onApplicationBootstrap();
      await new Promise(resolve => setImmediate(resolve));

      expect(redis.keys.has(KEY('fam-1'))).toBe(true);
    });

    it('runs again when Redis restarts empty between requests, so an ended session stays ended', async () => {
      db.revoked.push({ familyId: 'fam-1', revokedAt: new Date(now - 1_000) });
      const process = aProcess();
      process.onApplicationBootstrap();
      await new Promise(resolve => setImmediate(resolve));

      // No request saw Redis go down: it simply came back without its keys.
      redis.restart();
      await new Promise(resolve => setImmediate(resolve));

      expect(redis.keys.has(KEY('fam-1'))).toBe(true);
      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
    });

    it('answers from MongoDB while Redis is being rebuilt, so an ended session is refused', async () => {
      db.ended.add('fam-9');
      let release = (): void => undefined;
      db.gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const process = aProcess();
      process.onApplicationBootstrap();

      // Redis is empty and the rebuild has not finished.
      await expect(process.isEnded(USER, 'fam-9')).resolves.toBe(true);

      release();
      db.gate = null;
    });

    it('rebuilds once more when Redis reconnects during a rebuild', async () => {
      let release = (): void => undefined;
      db.gate = new Promise<void>(resolve => {
        release = resolve;
      });
      const process = aProcess();
      process.onApplicationBootstrap();
      await new Promise(resolve => setImmediate(resolve));

      redis.restart();
      db.gate = null;
      release();
      await new Promise(resolve => setTimeout(resolve, 10));

      expect(db.findFilters).toHaveLength(2);
    });

    it('stops listening for reconnections once the module is destroyed', async () => {
      const process = aProcess();
      process.onApplicationBootstrap();
      await new Promise(resolve => setImmediate(resolve));
      process.onModuleDestroy();
      db.findFilters.length = 0;

      redis.restart();
      await new Promise(resolve => setImmediate(resolve));

      expect(db.findFilters).toHaveLength(0);
    });

    it('does not run while Redis stays healthy', async () => {
      const process = aProcess();

      await process.isEnded(USER, 'fam-1');
      await process.isEnded(USER, 'fam-2');

      expect(db.findFilters).toHaveLength(0);
    });

    it('survives MongoDB being down, without throwing', async () => {
      db.fail = true;

      await expect(aProcess().resyncFromDatabase()).resolves.toBeUndefined();
      expect(warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('a session ended twice keeps the longer lifetime', () => {
    it('a queued shorter write does not overwrite a longer one that landed', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);
      redis.connected = true;
      // The database write failed this time: kept for the refresh lifetime.
      await process.markEnded(['fam-1'], 365 * 86_400);

      await process.retryUnsynced();

      expect(redis.keys.get(KEY('fam-1'))?.ex).toBe(365 * 86_400);
      expect(process.unsyncedCount).toBe(0);
    });

    it('a later, shorter end does not shorten the entry', async () => {
      const process = aProcess('15m');
      await process.markEnded(['fam-1'], 365 * 86_400);

      await process.markEnded(['fam-1']);

      expect(redis.keys.get(KEY('fam-1'))?.ex).toBe(365 * 86_400);
    });
  });

  describe('after shutdown', () => {
    beforeEach(() => {
      jest.useFakeTimers({ doNotFake: ['Date'] });
    });

    afterEach(() => {
      jest.useRealTimers();
    });

    it('a late sign-out starts no retry timer', async () => {
      redis.connected = false;
      const process = aProcess();
      process.onModuleDestroy();

      await process.markEnded(['fam-1']);

      expect(jest.getTimerCount()).toBe(0);
    });
  });

  describe('the in-process copy expires with the tokens it guards', () => {
    it('still refuses one millisecond before the entry lifetime ends', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);

      now += process.entryTtlSeconds * 1_000 - 1;

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(true);
    });

    it('forgets the session once its lifetime has passed', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['fam-1']);

      now += process.entryTtlSeconds * 1_000;

      await expect(process.isEnded(USER, 'fam-1')).resolves.toBe(false);
    });

    it('drops expired sessions when new ones are recorded, so memory stays bounded', async () => {
      redis.connected = false;
      const process = aProcess('15m');
      await process.markEnded(['old-1', 'old-2']);
      now += process.entryTtlSeconds * 1_000;

      await process.markEnded(['new-1']);

      // The map's size is the behaviour here: it is the process's memory use.
      const local = (process as unknown as { local: Map<string, number> }).local;
      expect([...local.keys()]).toEqual(['new-1']);
    });
  });
});
