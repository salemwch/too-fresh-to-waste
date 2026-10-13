/**
 * =========================================
 * DELETE THE RETIRED DEVICE-SESSION KEYS FROM REDIS
 * =========================================
 *
 * SessionManagementService kept a "device record" per sign-in in Redis and
 * was removed on 2026-10-13: nothing read the records any more (the sessions
 * list moved to the refresh-token families in !117). Its keys outlive it:
 *
 * - `session:<uuid>`: a JSON record per sign-in, with a TTL (gone within
 *   30 days on their own).
 * - `user:sessions:<userId>`: a set of record ids per account, written with no
 *   TTL. These never expire, so they are what this script is for.
 *
 * Only keys that are unmistakably those records are deleted: a `session:` key
 * must hold JSON naming its own id, a user id and device details, and a
 * `user:sessions:` key must be a set. Anything else under those prefixes is
 * counted and left alone. Values are never printed: they hold IP addresses and
 * user agents.
 *
 * Usage (reads REDIS_* from apps/food-waste-backend/.env unless already set):
 *   pnpm maintenance:device-session-keys            # Dry run (counts only)
 *   pnpm maintenance:device-session-keys:execute    # Delete
 */
import * as path from 'path';

import * as dotenv from 'dotenv';
import { createClient } from 'redis';

import {
  buildRedisTlsOptions,
  getRedisConnectionConfigFromEnv,
} from '../../src/redis/redis.config';
import { scanKeys } from '../../src/common/utils/redis-scan.util';

export const RECORD_PATTERN = 'session:*';
export const ACCOUNT_SET_PATTERN = 'user:sessions:*';
const DELETE_BATCH = 100;

/** The node-redis surface this script uses, structural so a test can pass a real client. */
export interface CleanupRedisClient {
  scan(
    cursor: string,
    options: { MATCH: string; COUNT: number },
  ): Promise<{ cursor: string | number; keys: string[] }>;
  del(keys: string[]): Promise<number>;
  get(key: string): Promise<string | null>;
  type(key: string): Promise<string>;
}

export interface CleanupPlan {
  /** `session:<uuid>` keys holding a device record. */
  records: string[];
  /** `user:sessions:<userId>` sets. */
  accountSets: string[];
  /** Keys under those prefixes that are not device records: never deleted. */
  skipped: number;
}

/** Whether `value`, stored at `key`, is a device record SessionManagementService wrote. */
export function isDeviceRecord(key: string, value: string | null): boolean {
  if (value === null) {
    return false;
  }
  try {
    const record = JSON.parse(value) as Record<string, unknown> | null;
    return (
      record !== null &&
      typeof record === 'object' &&
      record['sessionId'] === key.slice('session:'.length) &&
      typeof record['userId'] === 'string' &&
      typeof record['deviceInfo'] === 'object' &&
      record['deviceInfo'] !== null
    );
  } catch {
    return false;
  }
}

/** Finds the keys to delete. Reads only. */
export async function planDeviceSessionCleanup(client: CleanupRedisClient): Promise<CleanupPlan> {
  const plan: CleanupPlan = { records: [], accountSets: [], skipped: 0 };
  for (const key of await scanKeys(client, RECORD_PATTERN)) {
    if ((await client.type(key)) === 'string' && isDeviceRecord(key, await client.get(key))) {
      plan.records.push(key);
    } else {
      plan.skipped += 1;
    }
  }
  for (const key of await scanKeys(client, ACCOUNT_SET_PATTERN)) {
    if ((await client.type(key)) === 'set') {
      plan.accountSets.push(key);
    } else {
      plan.skipped += 1;
    }
  }
  return plan;
}

/** Deletes what the plan found, in batches. Returns the number Redis removed. */
export async function applyDeviceSessionCleanup(
  client: CleanupRedisClient,
  plan: CleanupPlan,
): Promise<number> {
  const keys = [...plan.records, ...plan.accountSets];
  let deleted = 0;
  for (let i = 0; i < keys.length; i += DELETE_BATCH) {
    deleted += await client.del(keys.slice(i, i + DELETE_BATCH));
  }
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
    const plan = await planDeviceSessionCleanup(client);
    console.log(`Device records (session:*):        ${plan.records.length}`);
    console.log(`Account sets (user:sessions:*):    ${plan.accountSets.length}`);
    console.log(`Other keys under those prefixes:   ${plan.skipped} (left alone)`);
    if (!execute) {
      console.log('DRY RUN - nothing deleted. Run with --execute to delete the keys above.');
      return;
    }
    const deleted = await applyDeviceSessionCleanup(client, plan);
    console.log(`EXECUTED: ${deleted} keys deleted`);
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
