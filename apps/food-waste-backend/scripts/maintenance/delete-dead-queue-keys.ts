/**
 * =========================================
 * DELETE THE DEAD `notification-processing` BULL QUEUE FROM REDIS
 * =========================================
 *
 * Until ee3ecff8 the review listener queued notification jobs on
 * `notification-processing`, a queue no processor ever consumed. A Bull job
 * nobody takes waits in the `wait` list for ever: `removeOnComplete` and
 * `removeOnFail` only apply to jobs that ran. Every review created, updated,
 * moderated or deleted in production left one or more such jobs behind, each a
 * hash holding the job payload (review text and user ids among it).
 *
 * Nothing produces into the queue any more and nothing ever read it, so every
 * key under `bull:notification-processing:` can go. Only keys that are
 * unmistakably Bull's are deleted: the queue's own structures (`wait`, `id`,
 * `failed`, ...) and job keys (`<numeric id>`, `<id>:lock`, `<id>:logs`).
 * Anything else under the prefix is counted and left alone. Values are never
 * printed.
 *
 * A guard refuses to delete when the newest job is less than
 * FRESH_JOB_GUARD_MS old: something would still be producing into the queue
 * (the release that removed the producers is not deployed yet), and deleting
 * under it would only race it.
 *
 * Usage (reads REDIS_* from apps/food-waste-backend/.env unless already set):
 *   pnpm maintenance:dead-queue-keys            # Dry run (counts only)
 *   pnpm maintenance:dead-queue-keys:execute    # Delete
 */
import * as path from 'path';

import * as dotenv from 'dotenv';
import { createClient } from 'redis';

import {
  buildRedisTlsOptions,
  getRedisConnectionConfigFromEnv,
} from '../../src/redis/redis.config';
import { scanKeys } from '../../src/common/utils/redis-scan.util';

/** The default Bull prefix; the app sets no other (app.module BullModule.forRootAsync). */
export const DEAD_QUEUE_PREFIX = 'bull:notification-processing:';
const DELETE_BATCH = 100;
export const FRESH_JOB_GUARD_MS = 15 * 60 * 1000;

/** Bull 4's per-queue keys (node_modules/bull/lib/queue.js, `keys`), besides the job keys. */
const QUEUE_STRUCTURES: ReadonlySet<string> = new Set([
  'active',
  'wait',
  'waiting',
  'paused',
  'resumed',
  'meta-paused',
  'id',
  'delayed',
  'priority',
  'stalled-check',
  'completed',
  'failed',
  'stalled',
  'repeat',
  'limiter',
  'drained',
  'duplicated',
  'progress',
  'de',
]);
/** A job hash, its lock and logs, or a debounce key `de:<id>`. */
const JOB_KEY = /^(?:\d+(?::lock|:logs)?|de:.+)$/u;
const JOB_HASH = /^\d+$/u;

/** The node-redis surface this script uses, structural so a test can pass a real client. */
export interface DeadQueueRedisClient {
  scan(
    cursor: string,
    options: { MATCH: string; COUNT: number },
  ): Promise<{ cursor: string | number; keys: string[] }>;
  del(keys: string[]): Promise<number>;
  hGet(key: string, field: string): Promise<string | null | undefined>;
  lLen(key: string): Promise<number>;
}

export interface DeadQueuePlan {
  /** Every key to delete: queue structures and job keys. */
  keys: string[];
  /** Job hashes among them, i.e. the jobs that were stranded. */
  jobs: number;
  /** Jobs still in the `wait` list. */
  waiting: number;
  /** When the newest job was added, if any job has a timestamp. */
  newestJobAt: Date | undefined;
  /** Keys under the prefix that are not Bull's: never deleted. */
  skipped: number;
}

/** Whether the part of a key after the queue prefix is one Bull writes. */
export function isBullQueueKey(suffix: string): boolean {
  return QUEUE_STRUCTURES.has(suffix) || JOB_KEY.test(suffix);
}

/** Finds the keys to delete. Reads only. */
export async function planDeadQueueCleanup(client: DeadQueueRedisClient): Promise<DeadQueuePlan> {
  const plan: DeadQueuePlan = {
    keys: [],
    jobs: 0,
    waiting: 0,
    newestJobAt: undefined,
    skipped: 0,
  };
  // SCAN may return a key twice; count each once.
  const seen = new Set(await scanKeys(client, `${DEAD_QUEUE_PREFIX}*`));
  let newestId = -1;
  for (const key of seen) {
    const suffix = key.slice(DEAD_QUEUE_PREFIX.length);
    if (!isBullQueueKey(suffix)) {
      plan.skipped += 1;
      continue;
    }
    plan.keys.push(key);
    if (JOB_HASH.test(suffix)) {
      plan.jobs += 1;
      newestId = Math.max(newestId, Number(suffix));
    }
  }
  if (seen.has(`${DEAD_QUEUE_PREFIX}wait`)) {
    plan.waiting = await client.lLen(`${DEAD_QUEUE_PREFIX}wait`);
  }
  if (newestId >= 0) {
    const stamp = Number(await client.hGet(`${DEAD_QUEUE_PREFIX}${newestId}`, 'timestamp'));
    plan.newestJobAt = Number.isFinite(stamp) && stamp > 0 ? new Date(stamp) : undefined;
  }
  return plan;
}

/** Deletes what the plan found, in batches. Returns the number Redis removed. */
export async function applyDeadQueueCleanup(
  client: DeadQueueRedisClient,
  plan: DeadQueuePlan,
): Promise<number> {
  let deleted = 0;
  for (let i = 0; i < plan.keys.length; i += DELETE_BATCH) {
    deleted += await client.del(plan.keys.slice(i, i + DELETE_BATCH));
  }
  return deleted;
}

/**
 * One cleanup: always reports what it found, deletes only with `execute`, and
 * never while the queue is still being written to. Separate from run() so the
 * dry-run gate and the guard are tested against a real Redis.
 */
export async function runDeadQueueCleanup(
  client: DeadQueueRedisClient,
  execute: boolean,
  log: (line: string) => void,
  now: Date = new Date(),
): Promise<number> {
  const plan = await planDeadQueueCleanup(client);
  log(`Keys under ${DEAD_QUEUE_PREFIX}*:  ${plan.keys.length} (Bull's, to delete)`);
  log(`Stranded jobs:                         ${plan.jobs} (${plan.waiting} in the wait list)`);
  log(`Newest job added:                      ${plan.newestJobAt?.toISOString() ?? 'none'}`);
  log(`Other keys under the prefix:           ${plan.skipped} (left alone)`);
  if (
    plan.newestJobAt !== undefined &&
    now.getTime() - plan.newestJobAt.getTime() < FRESH_JOB_GUARD_MS
  ) {
    log(
      'REFUSED - a job was added in the last 15 minutes, so something still produces into ' +
        'this queue. Deploy the release without the producers (ee3ecff8) first, then run again.',
    );
    return 0;
  }
  if (!execute) {
    log('DRY RUN - nothing deleted. Run with --execute to delete the keys above.');
    return 0;
  }
  const deleted = await applyDeadQueueCleanup(client, plan);
  log(`EXECUTED: ${deleted} keys deleted`);
  return deleted;
}

async function run(): Promise<void> {
  const config = getRedisConnectionConfigFromEnv(process.env);
  const execute = process.argv.includes('--execute');
  const tls = buildRedisTlsOptions(config);
  const client = createClient({
    socket: {
      host: config.host,
      port: config.port,
      connectTimeout: config.connectTimeout,
      ...(config.useTls ? { tls: true as const, ...tls } : {}),
    },
    ...(config.password ? { password: config.password } : {}),
    ...(config.username ? { username: config.username } : {}),
  });
  await client.connect();
  try {
    // Printed before anything is read or written, without credentials, so the
    // operator can stop if this is not the Redis they meant.
    console.log(`Target: ${config.host}:${config.port} (TLS: ${config.useTls})`);
    await runDeadQueueCleanup(client, execute, line => console.log(line));
  } finally {
    await client.quit();
  }
}

if (require.main === module) {
  // Only when run as a command: importing this module (its spec does) must not
  // load an environment file into the importing process.
  dotenv.config({ path: path.resolve(__dirname, '../../.env') });
  run().catch((err: unknown) => {
    console.error('Cleanup failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
