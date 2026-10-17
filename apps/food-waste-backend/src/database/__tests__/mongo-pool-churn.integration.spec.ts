/**
 * Idle connection churn, on a real replica set (.claude/work/backend-cpu-bursts.md T3).
 *
 * When traffic is quiet the driver closes every connection idle longer than
 * `maxIdleTimeMS` and reopens up to `minPoolSize`, so a quiet pool opens about
 * minPoolSize connections per maxIdleTimeMS, each a TLS handshake and auth on
 * Atlas. The old defaults (10 per 60 s) did that all day; the new ones (2 per
 * 300 s) do it 25 times less. Times here are scaled down 150x so the suite runs
 * in seconds: 60 s -> 400 ms, 300 s -> 2 s. The settings come from
 * `mongoPoolOptions`, as AppModule uses it.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { ConfigService } from '@nestjs/config';
import mongoose from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { mongoPoolOptions } from '../mongo-pool-options';

const MONGO_URI = requireMongoTestUri();
/** Shorter than the scaled new idle limit (2 s), longer than the old (0.4 s). */
const WINDOW_MS = 1_900;

const sleep = async (ms: number): Promise<void> => {
  await new Promise<void>(resolve => setTimeout(resolve, ms));
};

/**
 * Connections opened in the first WINDOW_MS with no traffic: the fill to
 * minPoolSize, plus every idle close-and-reopen after it.
 */
const openedWhileIdle = async (env: Record<string, string>): Promise<number> => {
  const connection = mongoose.createConnection(MONGO_URI, mongoPoolOptions(new ConfigService(env)));
  let created = 0;
  connection.getClient().on('connectionCreated', () => {
    created += 1;
  });

  try {
    await connection.asPromise();
    await sleep(WINDOW_MS);
    return created;
  } finally {
    await connection.close();
  }
};

describe('Mongo pool churn while idle (real replica set, times / 150)', () => {
  it('the old defaults keep reopening connections with no traffic at all', async () => {
    const opened = await openedWhileIdle({
      MONGO_MIN_POOL_SIZE: '10',
      MONGO_MAX_IDLE_TIME_MS: '400',
    });

    // Far more than the 10 it keeps: each is closed after "60 s" idle and
    // reopened, again and again, with no request at all. (It cannot even
    // stay full at this scale: reopening one at a time is slower than closing.)
    expect(opened).toBeGreaterThanOrEqual(15);
  });

  it('the new defaults open only the two warm connections', async () => {
    const opened = await openedWhileIdle({
      MONGO_MIN_POOL_SIZE: '2',
      MONGO_MAX_IDLE_TIME_MS: '2000',
    });

    expect(opened).toBe(2);
  });
});
