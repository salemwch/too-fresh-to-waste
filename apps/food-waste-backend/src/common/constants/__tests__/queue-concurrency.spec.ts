/**
 * The queue concurrency defaults, and the two places that state them.
 *
 * `jobs in flight x processes` is the queues' share of the Mongo pool, so the
 * total is a number people size the pool by. It used to be written in two
 * comments and in `.env.example` by hand, and drifted (48 written, 62 real,
 * three variables for queues that no longer exist). These checks keep both in
 * step with the code.
 *
 * Counted per handler, not per queue: Bull starts `concurrency` job loops for
 * every `@Process()` (`queue.process(name, concurrency, fn)` calls
 * `run(concurrency)` each time), so a queue with six handlers at 5 runs 30 jobs
 * at once, not 5, and a handler with no `concurrency` adds one. Summing the
 * constant's values once each read the notifications queue as 20 when its
 * three handlers run 22, and the search queue as 5 when it ran 30.
 */
import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

import { MONGO_POOL_DEFAULTS } from '../../../database/mongo-pool-options';

const BACKEND_ROOT = join(__dirname, '..', '..', '..', '..');
const SRC = join(BACKEND_ROOT, 'src');
const CONSTANT_FILE = join(__dirname, '..', 'queue-concurrency.constant.ts');
const ENV_EXAMPLE = join(BACKEND_ROOT, '.env.example');
const ENV_NAME = /\bQUEUE_CONCURRENCY_[A-Z_]+\b/gu;
/** How both files state the total; the same words, so one pattern reads both. */
const STATED_TOTAL = /Counted per handler,\s*(?:\*|#)?\s*the defaults\s*(?:\*|#)?\s*sum to (\d+)/u;

/** `@nestjs/bull` metadata keys (bull.constants.js), set by @Processor / @Process. */
const QUEUE_KEY = 'bull:module_queue';
const PROCESS_KEY = 'bull:module_queue_process';

interface Handler {
  queue: string;
  handler: string;
  concurrency: number;
}

/** Every non-test source file that declares a Bull processor. */
function processorFiles(dir: string = SRC): string[] {
  return readdirSync(dir).flatMap(entry => {
    const path = join(dir, entry);
    if (statSync(path).isDirectory()) {
      return entry === '__tests__' ? [] : processorFiles(path);
    }
    if (!entry.endsWith('.ts') || entry.endsWith('.spec.ts')) {
      return [];
    }
    return readFileSync(path, 'utf8').includes('@Processor(') ? [path] : [];
  });
}

/** The handlers a processor class registers, as the Bull explorer reads them. */
function handlersOf(cls: unknown): Handler[] {
  if (typeof cls !== 'function') {
    return [];
  }
  const queueMeta = Reflect.getMetadata(QUEUE_KEY, cls) as { name?: string } | undefined;
  if (!queueMeta) {
    return [];
  }
  const proto = (cls as { prototype: object }).prototype;
  return Object.getOwnPropertyNames(proto).flatMap(key => {
    const method = (proto as Record<string, unknown>)[key];
    if (key === 'constructor' || typeof method !== 'function') {
      return [];
    }
    const options = Reflect.getMetadata(PROCESS_KEY, method) as
      { name?: string; concurrency?: number } | undefined;
    if (!options) {
      return [];
    }
    // No concurrency: the explorer calls process(name, fn), which Bull runs at 1.
    return [
      {
        queue: queueMeta.name ?? '(default)',
        handler: options.name ?? key,
        concurrency: options.concurrency ?? 1,
      },
    ];
  });
}

/** Every handler, loaded with every override removed from the environment. */
function defaultHandlers(): Handler[] {
  const saved = Object.entries(process.env).filter(([key]) => key.startsWith('QUEUE_CONCURRENCY_'));
  saved.forEach(([key]) => {
    delete process.env[key];
  });
  try {
    const found: Handler[] = [];
    jest.isolateModules(() => {
      for (const file of processorFiles()) {
        const exported = require(file) as Record<string, unknown>;
        found.push(...Object.values(exported).flatMap(handlersOf));
      }
    });
    return found;
  } finally {
    saved.forEach(([key, value]) => {
      process.env[key] = value;
    });
  }
}

describe('queue concurrency defaults', () => {
  const handlers = defaultHandlers();
  const total = handlers.reduce((sum, h) => sum + h.concurrency, 0);
  const perQueue = (queue: string): number =>
    handlers.filter(h => h.queue === queue).reduce((sum, h) => sum + h.concurrency, 0);

  it('finds every processor and its handlers', () => {
    expect(processorFiles().length).toBeGreaterThan(0);
    const queues = new Set(handlers.map(h => h.queue));
    expect(queues).toEqual(
      new Set([
        'notifications',
        'pickup-reminders',
        'search-indexing',
        'donations',
        'driver-delivery-timeouts',
      ]),
    );
  });

  it('count every handler a queue runs, not each queue once', () => {
    // Four handlers share the notifications queue: send-notification, the two
    // owed notices (review owner, season winner) and the engine send, the
    // last three at 1 each.
    expect(handlers.filter(h => h.queue === 'notifications')).toHaveLength(4);
    expect(perQueue('notifications')).toBe(23);
    expect(perQueue('search-indexing')).toBe(6);
  });

  it('leave most of the default Mongo pool to HTTP handlers', () => {
    expect(total).toBeLessThanOrEqual(MONGO_POOL_DEFAULTS.maxPoolSize / 2);
  });

  it('are summed correctly where the constant documents them', () => {
    const stated = STATED_TOTAL.exec(readFileSync(CONSTANT_FILE, 'utf8'));

    expect(Number(stated?.[1])).toBe(total);
  });

  it('are summed correctly in .env.example', () => {
    const stated = STATED_TOTAL.exec(readFileSync(ENV_EXAMPLE, 'utf8'));

    expect(Number(stated?.[1])).toBe(total);
  });

  it('.env.example names exactly the variables the constant reads', () => {
    const read = [...readFileSync(CONSTANT_FILE, 'utf8').matchAll(ENV_NAME)].map(m => m[0]);
    const named = [...readFileSync(ENV_EXAMPLE, 'utf8').matchAll(ENV_NAME)].map(m => m[0]);

    expect([...new Set(named)].sort()).toEqual([...new Set(read)].sort());
  });
});
