/**
 * The queue concurrency defaults, and the two places that state them.
 *
 * `sum(concurrency) x processes` is the queues' share of the Mongo pool, so the
 * sum is a number people size the pool by. It used to be written in two
 * comments and in `.env.example` by hand, and drifted (48 written, 62 real,
 * three variables for queues that no longer exist). These checks keep both in
 * step with the code.
 */
import { readFileSync } from 'fs';
import { join } from 'path';

import { MONGO_POOL_DEFAULTS } from '../../../database/mongo-pool-options';

const BACKEND_ROOT = join(__dirname, '..', '..', '..', '..');
const CONSTANT_FILE = join(__dirname, '..', 'queue-concurrency.constant.ts');
const ENV_EXAMPLE = join(BACKEND_ROOT, '.env.example');
const ENV_NAME = /\bQUEUE_CONCURRENCY_[A-Z_]+\b/gu;

/** The defaults, read with every override removed from the environment. */
function defaults(): Record<string, number> {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('QUEUE_CONCURRENCY_'));
  saved.forEach(([key]) => {
    delete process.env[key];
  });
  try {
    let loaded: Record<string, number> = {};
    jest.isolateModules(() => {
      loaded = (
        require('../queue-concurrency.constant') as {
          QueueConcurrency: Record<string, number>;
        }
      ).QueueConcurrency;
    });
    return loaded;
  } finally {
    saved.forEach(([key, value]) => {
      process.env[key] = value;
    });
  }
}

const sumOf = (values: Record<string, number>): number =>
  Object.values(values).reduce((total, n) => total + n, 0);

describe('queue concurrency defaults', () => {
  const values = defaults();
  const sum = sumOf(values);

  it('leave most of the default Mongo pool to HTTP handlers', () => {
    expect(Object.keys(values).length).toBeGreaterThan(0);
    expect(sum).toBeLessThanOrEqual(MONGO_POOL_DEFAULTS.maxPoolSize / 2);
  });

  it('are summed correctly where the constant documents them', () => {
    const stated = /defaults below\s*\*?\s*sum to (\d+)/u.exec(readFileSync(CONSTANT_FILE, 'utf8'));

    expect(Number(stated?.[1])).toBe(sum);
  });

  it('are summed correctly in .env.example', () => {
    const stated = /Defaults sum to (\d+)/u.exec(readFileSync(ENV_EXAMPLE, 'utf8'));

    expect(Number(stated?.[1])).toBe(sum);
  });

  it('.env.example names exactly the variables the constant reads', () => {
    const read = [...readFileSync(CONSTANT_FILE, 'utf8').matchAll(ENV_NAME)].map(m => m[0]);
    const named = [...readFileSync(ENV_EXAMPLE, 'utf8').matchAll(ENV_NAME)].map(m => m[0]);

    expect([...new Set(named)].sort()).toEqual([...new Set(read)].sort());
  });
});
