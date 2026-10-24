/**
 * Bull's connection roles, and why sharing them is not uniform.
 *
 * Bull opens three connections per queue by default. At four queues that is
 * twelve, and with the Socket.IO adapter, RedisService and the throttler on top
 * a single process asked for roughly sixteen. Production hit its provider's
 * limit and could not boot:
 *
 *   ERROR [RedisService] Redis error: ERR max number of clients reached
 *
 * The failure exits the process; PM2 restarts it; the replacement asks for
 * sixteen more while the killed process's sockets are still held. The shortage
 * compounds per restart, so the loop cannot clear on its own.
 *
 * The sharing rules are asymmetric and a wrong guess fails quietly rather than
 * loudly — a `bclient` that inherits `commandTimeout` aborts its blocking read,
 * and the queue simply stops consuming. Nothing throws. So each rule is pinned
 * here rather than left to the comment.
 *
 * ioredis is mocked: these assertions are about which options reach the
 * constructor and how many instances are built, and a real connection would
 * make that unobservable while also requiring a Redis server.
 */

jest.mock('ioredis', () => {
  const instances: Array<Record<string, unknown>> = [];
  const MockRedis = jest.fn().mockImplementation((options: Record<string, unknown>) => {
    // Node's EventEmitter default, so the listener-budget assertions below
    // measure the same starting point the real connection has.
    let maxListeners = 10;
    const instance = {
      options,
      id: instances.length,
      getMaxListeners: () => maxListeners,
      setMaxListeners: (next: number) => {
        maxListeners = next;
        return instance;
      },
    };
    instances.push(instance);
    return instance;
  });
  return { __esModule: true, default: MockRedis, __instances: instances };
});

import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import IORedis from 'ioredis';

import { createBullClientFactory, type RedisConnectionConfig } from './redis.config';

/**
 * Every Bull queue registered in a module, as written in the source: a string
 * literal, or the constant's name for the two registered under constants.
 * The connection count below is derived from this list, and the source scan
 * further down fails when a queue is added or removed without it.
 */
const REGISTERED_QUEUES = [
  'DELIVERY_TIMEOUT_QUEUE',
  'NOTIFICATION_QUEUE',
  'donations',
  'pickup-reminders',
  'search-analytics',
  'search-indexing',
];

const SRC_ROOT = join(__dirname, '..');

/** Every non-test `.ts` file under `dir`. */
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap(entry => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      return ['node_modules', 'dist', '__tests__'].includes(entry) ? [] : sourceFiles(full);
    }
    return entry.endsWith('.ts') && !entry.endsWith('.spec.ts') ? [full] : [];
  });
}

/** The argument text of each `BullModule.registerQueue(...)` call, parentheses matched. */
function registerQueueCalls(contents: string): string[] {
  const calls: string[] = [];
  for (const match of contents.matchAll(/BullModule\.registerQueue\(/g)) {
    const start = (match.index ?? 0) + match[0].length;
    let depth = 1;
    let end = start;
    while (end < contents.length && depth > 0) {
      if (contents[end] === '(') {
        depth += 1;
      }
      if (contents[end] === ')') {
        depth -= 1;
      }
      end += 1;
    }
    calls.push(contents.slice(start, end - 1));
  }
  return calls;
}

const CONFIG: RedisConnectionConfig = {
  host: 'redis.example.com',
  port: 6379,
  password: 'secret',
  useTls: false,
  rejectUnauthorized: true,
  checkServerIdentity: true,
  connectTimeout: 10_000,
  commandTimeout: 5_000,
  maxRetries: 10,
};

/** Options handed to the ioredis constructor on the Nth call. */
const optionsOfCall = (n: number): Record<string, unknown> =>
  (IORedis as unknown as jest.Mock).mock.calls[n]?.[0] as Record<string, unknown>;

beforeEach(() => {
  (IORedis as unknown as jest.Mock).mockClear();
});

describe('createBullClientFactory', () => {
  describe('sharing', () => {
    it('hands every queue the same client connection', () => {
      const createClient = createBullClientFactory(CONFIG);

      const first = createClient('client');
      const second = createClient('client');

      expect(second).toBe(first);
      expect(IORedis).toHaveBeenCalledTimes(1);
    });

    it('hands every queue the same subscriber connection', () => {
      const createClient = createBullClientFactory(CONFIG);

      const first = createClient('subscriber');
      const second = createClient('subscriber');

      expect(second).toBe(first);
      expect(IORedis).toHaveBeenCalledTimes(1);
    });

    it('gives each queue its own bclient', () => {
      // Blocking reads hold a connection for their whole duration. Sharing one
      // would serialise every queue behind whichever blocked first, which is a
      // stall rather than an error — no exception, just jobs that stop moving.
      const createClient = createBullClientFactory(CONFIG);

      const first = createClient('bclient');
      const second = createClient('bclient');

      expect(second).not.toBe(first);
      expect(IORedis).toHaveBeenCalledTimes(2);
    });

    it('opens nothing until a queue actually asks', () => {
      createBullClientFactory(CONFIG);

      expect(IORedis).not.toHaveBeenCalled();
    });

    it('opens eight connections for the six real queues instead of eighteen', () => {
      // The whole point: 3n becomes n + 2. Six is the production count
      // (REGISTERED_QUEUES, held to the source by the scan below).
      const QUEUE_COUNT = REGISTERED_QUEUES.length;
      expect(QUEUE_COUNT).toBe(6);
      const createClient = createBullClientFactory(CONFIG);

      for (let queue = 0; queue < QUEUE_COUNT; queue += 1) {
        createClient('client');
        createClient('subscriber');
        createClient('bclient');
      }

      expect(IORedis).toHaveBeenCalledTimes(QUEUE_COUNT + 2);
    });
  });

  describe('options per role', () => {
    it('keeps commandTimeout on the ordinary client', () => {
      const createClient = createBullClientFactory(CONFIG);

      createClient('client');

      expect(optionsOfCall(0)['commandTimeout']).toBe(5_000);
    });

    it.each(['subscriber', 'bclient'] as const)(
      'drops commandTimeout for %s, which is meant to sit idle',
      role => {
        // A blocking read waiting for work is not a stuck command. With a
        // timeout it is aborted and the queue quietly stops consuming.
        const createClient = createBullClientFactory(CONFIG);

        createClient(role);

        expect(optionsOfCall(0)).not.toHaveProperty('commandTimeout');
      },
    );

    it.each(['subscriber', 'bclient'] as const)(
      'sets maxRetriesPerRequest to null for %s, as ioredis requires',
      role => {
        const createClient = createBullClientFactory(CONFIG);

        createClient(role);

        expect(optionsOfCall(0)['maxRetriesPerRequest']).toBeNull();
        expect(optionsOfCall(0)['enableReadyCheck']).toBe(false);
      },
    );

    it('carries connection details through to every role', () => {
      // Sharing must not quietly drop credentials or host details.
      const createClient = createBullClientFactory(CONFIG);

      createClient('bclient');

      expect(optionsOfCall(0)).toMatchObject({
        host: 'redis.example.com',
        port: 6379,
        password: 'secret',
      });
    });
  });

  describe('listener budget on shared connections', () => {
    /*
     * Bull attaches handlers per queue to whatever connection it is given.
     * Those used to spread across six clients; sharing concentrates them on
     * one, which crossed Node's default of ten and printed in production:
     *
     *   MaxListenersExceededWarning: Possible EventEmitter memory leak
     *   detected. 11 error listeners added to [Commander]
     */
    it.each(['client', 'subscriber'] as const)(
      'raises the ceiling on %s as more queues share it',
      role => {
        const createClient = createBullClientFactory(CONFIG);

        const connection = createClient(role) as unknown as {
          getMaxListeners: () => number;
        };
        const afterOne = connection.getMaxListeners();

        createClient(role);
        createClient(role);

        expect(connection.getMaxListeners()).toBeGreaterThan(afterOne);
      },
    );

    it('clears the default ceiling at the six queues in production', () => {
      // Ten was not enough for six queues, which is what produced the warning.
      const createClient = createBullClientFactory(CONFIG);

      let connection!: { getMaxListeners: () => number };
      for (let queue = 0; queue < 6; queue += 1) {
        connection = createClient('client') as unknown as { getMaxListeners: () => number };
      }

      expect(connection.getMaxListeners()).toBeGreaterThan(10 + 6);
    });

    it('keeps a finite ceiling rather than disabling the detector', () => {
      // setMaxListeners(0) would silence the warning permanently and take the
      // real leak signal with it. The ceiling must stay a number that a
      // runaway registration can still exceed.
      const createClient = createBullClientFactory(CONFIG);

      const connection = createClient('client') as unknown as {
        getMaxListeners: () => number;
      };

      expect(connection.getMaxListeners()).toBeGreaterThan(0);
      expect(Number.isFinite(connection.getMaxListeners())).toBe(true);
    });

    it('does not touch the ceiling on bclient, which is never shared', () => {
      const createClient = createBullClientFactory(CONFIG);

      const connection = createClient('bclient') as unknown as {
        getMaxListeners: () => number;
      };

      expect(connection.getMaxListeners()).toBe(10);
    });
  });

  it('rejects a connection role it does not recognise', () => {
    // Bull only asks for the three. A fourth means the library changed, and
    // guessing a connection shape would be worse than failing loudly.
    const createClient = createBullClientFactory(CONFIG);

    expect(() => createClient('unexpected' as 'client')).toThrow(/Unsupported Bull client type/);
  });
});

describe('registered queues', () => {
  const files = sourceFiles(SRC_ROOT);

  it('match REGISTERED_QUEUES, so the connection count above is real', () => {
    const registered = files
      .flatMap(file => registerQueueCalls(readFileSync(file, 'utf8')))
      .flatMap(call =>
        [...call.matchAll(/\bname:\s*(?:['"]([\w-]+)['"]|([A-Z_]+))/g)].map(m => m[1] ?? m[2]),
      )
      .sort();

    expect(registered).toEqual([...REGISTERED_QUEUES].sort());
  });

  it('every QueueConcurrency entry is read by a processor', () => {
    // An entry left behind by a deleted queue still reads its env var and
    // documents a queue that no longer exists.
    const constantsFile = join(SRC_ROOT, 'common', 'constants', 'queue-concurrency.constant.ts');
    const keys = [
      ...(/export const QueueConcurrency = \{([\s\S]*?)\} as const/
        .exec(readFileSync(constantsFile, 'utf8'))?.[1]
        ?.matchAll(/^\s{2}([A-Z_]+):/gm) ?? []),
    ].map(m => m[1]);
    const usage = files
      .filter(file => file !== constantsFile)
      .map(file => readFileSync(file, 'utf8'))
      .join('\n');

    expect(keys.length).toBeGreaterThan(0);
    const unread = keys.filter(key => !new RegExp(`\\bQueueConcurrency\\.${key}\\b`).test(usage));

    expect(unread).toEqual([]);
  });
});
