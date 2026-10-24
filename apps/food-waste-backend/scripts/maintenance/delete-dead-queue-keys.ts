/**
 * =========================================
 * DELETE DEAD BULL QUEUES FROM REDIS
 * =========================================
 *
 * A queue whose name the app no longer registers is never read again, and a
 * Bull job nobody takes waits in Redis for ever: `removeOnComplete` and
 * `removeOnFail` only apply to jobs that ran. DEAD_QUEUES lists them:
 *
 * - `notification-processing`: until ee3ecff8 the review listener queued
 *   notification jobs on it and no processor ever consumed it. Every review
 *   created, updated, moderated or deleted left jobs behind, each a hash with
 *   the payload (review text and user ids among it).
 * - `review-processing`, `review-moderation`, `review-analytics`: retired
 *   with structured reviews (2026-10-24, see .claude/work/structured-reviews.md).
 *   What remains is whatever was waiting, delayed, stalled or finished when the
 *   release went out.
 *
 * Only keys that are unmistakably Bull's are deleted: a queue's own structures
 * (`wait`, `id`, `failed`, ...) and job keys (`<numeric id>`, `<id>:lock`,
 * `<id>:logs`). Anything else under a prefix is counted and left alone.
 * Values are never printed.
 *
 * A guard, per queue, refuses to delete when its newest job is less than
 * FRESH_JOB_GUARD_MS old: something would still be producing into it (the
 * release that removed its producers is not deployed yet, or an old instance
 * is still draining), and deleting under it would only race it. The other
 * queues are still cleaned; run again later for the refused one.
 *
 * The newest job is the one Bull's id counter (`bull:<queue>:id`) last
 * handed out, dated by the latest of its `timestamp`, `processedOn` and
 * `finishedOn`. When that job's hash is gone (removeOnComplete on an
 * instance still draining, or removed between the scan and the read), its age
 * cannot be known, so the queue is refused as well, unless `--force` is
 * given: use it only once you know nothing produces into the queue any more
 * (the counter outlives every job of a queue drained long ago). `--force`
 * never lifts the refusal of a queue with a fresh job.
 *
 * Any refused queue is named on the last line and makes the command exit 1.
 *
 * Usage (reads REDIS_* from apps/food-waste-backend/.env unless already set):
 *   pnpm maintenance:dead-queue-keys                      # Dry run (counts only)
 *   pnpm maintenance:dead-queue-keys:execute              # Delete
 *   pnpm maintenance:dead-queue-keys:execute -- --force   # Also an undatable queue
 */
import * as path from 'path';

import * as dotenv from 'dotenv';
import { createClient } from 'redis';

import {
  buildRedisTlsOptions,
  getRedisConnectionConfigFromEnv,
} from '../../src/redis/redis.config';
import { scanKeys } from '../../src/common/utils/redis-scan.util';

/** Queues no release registers any more. Never add one the app still registers. */
export const DEAD_QUEUES: readonly string[] = Object.freeze([
  'notification-processing',
  'review-processing',
  'review-moderation',
  'review-analytics',
]);

/** The default Bull prefix; the app sets no other (app.module BullModule.forRootAsync). */
export function queuePrefix(queue: string): string {
  return `bull:${queue}:`;
}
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
/** The job hash fields Bull stamps: added, started, finished (epoch ms). */
const JOB_TIME_FIELDS = ['timestamp', 'processedOn', 'finishedOn'] as const;

/** The node-redis surface this script uses, structural so a test can pass a real client. */
export interface DeadQueueRedisClient {
  scan(
    cursor: string,
    options: { MATCH: string; COUNT: number },
  ): Promise<{ cursor: string | number; keys: string[] }>;
  del(keys: string[]): Promise<number>;
  hGet(key: string, field: string): Promise<string | null | undefined>;
  get(key: string): Promise<string | null | undefined>;
  lLen(key: string): Promise<number>;
}

export interface DeadQueuePlan {
  /** Every key to delete: queue structures and job keys. */
  keys: string[];
  /** Job hashes among them, i.e. the jobs that were stranded. */
  jobs: number;
  /** Jobs still in the `wait` list. */
  waiting: number;
  /** The newest job's id: Bull's id counter, else the highest job hash found. */
  newestJobId: number | undefined;
  /** The latest of the newest job's added / started / finished times. */
  newestJobAt: Date | undefined;
  /** A newest job exists but its hash is gone, so its age is unknown. */
  newestJobUndated: boolean;
  /** Keys under the prefix that are not Bull's: never deleted. */
  skipped: number;
}

/** Whether the part of a key after the queue prefix is one Bull writes. */
export function isBullQueueKey(suffix: string): boolean {
  return QUEUE_STRUCTURES.has(suffix) || JOB_KEY.test(suffix);
}

/** Finds the keys to delete for one queue. Reads only. */
export async function planDeadQueueCleanup(
  client: DeadQueueRedisClient,
  queue: string,
): Promise<DeadQueuePlan> {
  const prefix = queuePrefix(queue);
  const plan: DeadQueuePlan = {
    keys: [],
    jobs: 0,
    waiting: 0,
    newestJobId: undefined,
    newestJobAt: undefined,
    newestJobUndated: false,
    skipped: 0,
  };
  // SCAN may return a key twice; count each once.
  const seen = new Set(await scanKeys(client, `${prefix}*`));
  let newestId = -1;
  for (const key of seen) {
    const suffix = key.slice(prefix.length);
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
  if (seen.has(`${prefix}wait`)) {
    plan.waiting = await client.lLen(`${prefix}wait`);
  }
  // The counter, not the scan: the highest hash the scan saw may be an older
  // job when the newest one was already removed.
  const counter = Number(await client.get(`${prefix}id`));
  if (Number.isSafeInteger(counter) && counter > 0) {
    newestId = Math.max(newestId, counter);
  }
  if (newestId > 0) {
    plan.newestJobId = newestId;
    plan.newestJobAt = await jobLastTouched(client, `${prefix}${newestId}`);
    plan.newestJobUndated = plan.newestJobAt === undefined;
  }
  return plan;
}

/** The latest of a job's added / started / finished stamps; undefined when the hash has none. */
async function jobLastTouched(
  client: DeadQueueRedisClient,
  jobKey: string,
): Promise<Date | undefined> {
  let latest = 0;
  for (const field of JOB_TIME_FIELDS) {
    const stamp = Number(await client.hGet(jobKey, field));
    if (Number.isFinite(stamp) && stamp > latest) {
      latest = stamp;
    }
  }
  return latest > 0 ? new Date(latest) : undefined;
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

export interface DeadQueueRunResult {
  /** Keys Redis removed across all queues. */
  deleted: number;
  /** Queues a guard left untouched: run again later (or with --force for an undatable one). */
  refused: string[];
}

/** Non-zero when any queue was refused: the run did not finish its job. */
export const deadQueueExitCode = (result: DeadQueueRunResult): number =>
  result.refused.length > 0 ? 1 : 0;

/**
 * One cleanup per queue: always reports what it found, deletes only with
 * `execute`, and never a queue that is still being written to, nor one
 * whose newest job cannot be dated unless `force`. Separate from run() so
 * the dry-run gate and the guards are tested against a real Redis.
 */
export async function runDeadQueueCleanup(
  client: DeadQueueRedisClient,
  execute: boolean,
  log: (line: string) => void,
  now: Date = new Date(),
  queues: readonly string[] = DEAD_QUEUES,
  force = false,
): Promise<DeadQueueRunResult> {
  let deleted = 0;
  const refused: string[] = [];
  for (const queue of queues) {
    const prefix = queuePrefix(queue);
    const plan = await planDeadQueueCleanup(client, queue);
    log(`Keys under ${prefix}*:  ${plan.keys.length} (Bull's, to delete)`);
    log(`  Stranded jobs:         ${plan.jobs} (${plan.waiting} in the wait list)`);
    const newest =
      plan.newestJobId === undefined
        ? 'none'
        : `#${plan.newestJobId}, ${plan.newestJobAt?.toISOString() ?? 'unknown (job gone)'}`;
    log(`  Newest job:            ${newest}`);
    log(`  Other keys:            ${plan.skipped} (left alone)`);
    if (
      plan.newestJobAt !== undefined &&
      now.getTime() - plan.newestJobAt.getTime() < FRESH_JOB_GUARD_MS
    ) {
      log(
        `REFUSED ${queue} - a job was added or ran in the last 15 minutes, so something still ` +
          'produces into it. Deploy the release without its producers first, then run again.',
      );
      refused.push(queue);
      continue;
    }
    if (plan.newestJobUndated && !force) {
      log(
        `REFUSED ${queue} - its newest job (#${plan.newestJobId}) is gone, so when it last ran ` +
          'is unknown. Run again later, or with --force once nothing produces into it.',
      );
      refused.push(queue);
      continue;
    }
    if (!execute) {
      continue;
    }
    const removed = await applyDeadQueueCleanup(client, plan);
    log(`  Deleted:               ${removed}`);
    deleted += removed;
  }
  const outcome = execute
    ? `EXECUTED: ${deleted} keys deleted`
    : 'DRY RUN - nothing deleted. Run with --execute to delete the keys above.';
  log(refused.length > 0 ? `INCOMPLETE - REFUSED: ${refused.join(', ')}. ${outcome}` : outcome);
  return { deleted, refused };
}

async function run(): Promise<void> {
  const config = getRedisConnectionConfigFromEnv(process.env);
  const execute = process.argv.includes('--execute');
  const force = process.argv.includes('--force');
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
    const result = await runDeadQueueCleanup(
      client,
      execute,
      line => console.log(line),
      new Date(),
      DEAD_QUEUES,
      force,
    );
    process.exitCode = deadQueueExitCode(result);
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
