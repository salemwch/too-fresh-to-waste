/**
 * The dead `notification-processing` queue, against a real Redis and real Bull.
 *
 * The script runs once, by hand, against production Redis, where one instance
 * also backs the live queues, the throttler, the cache and Socket.IO. So what
 * matters is what it does NOT delete: other queues, keys under the prefix that
 * Bull did not write, and anything at all while the queue is still being fed.
 * The jobs are added by Bull itself, so the keys are exactly the ones Bull
 * writes.
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD, as the other Redis suites.
 */
import Bull from 'bull';
import { createClient } from 'redis';

import {
  DEAD_QUEUE_PREFIX,
  FRESH_JOB_GUARD_MS,
  isBullQueueKey,
  planDeadQueueCleanup,
  runDeadQueueCleanup,
} from '../../scripts/maintenance/delete-dead-queue-keys';

const redis = {
  host: process.env['REDIS_HOST'] ?? 'localhost',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
};

describe('delete-dead-queue-keys', () => {
  const client = createClient({
    socket: { host: redis.host, port: redis.port },
    ...(redis.password ? { password: redis.password } : {}),
  });
  const dead = new Bull('notification-processing', { redis });
  // A live queue whose name shares the start of the dead one's.
  const live = new Bull('notifications', { redis });
  const foreign = `${DEAD_QUEUE_PREFIX}not-bulls`;
  const later = (): Date => new Date(Date.now() + FRESH_JOB_GUARD_MS + 60_000);
  const lines: string[] = [];
  const log = (line: string): void => {
    lines.push(line);
  };

  const keysUnder = async (prefix: string): Promise<string[]> => {
    const found: string[] = [];
    for await (const key of client.scanIterator({ MATCH: `${prefix}*`, COUNT: 100 })) {
      found.push(...(Array.isArray(key) ? key : [key]));
    }
    return found.sort();
  };

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    lines.length = 0;
    await dead.obliterate({ force: true });
    await live.obliterate({ force: true });
    await client.del(foreign);
    // What the review listener used to queue: jobs no processor takes.
    await dead.add('new-review', { reviewId: 'r1' });
    await dead.add('review-moderated', { reviewId: 'r2' });
    await dead.add('new-review', { reviewId: 'r3' }, { delay: 3_600_000 });
    await live.add('send-notification', { userId: 'u1' });
    await client.set(foreign, 'kept');
  });

  afterAll(async () => {
    await dead.obliterate({ force: true });
    await live.obliterate({ force: true });
    await client.del(foreign);
    await dead.close();
    await live.close();
    await client.quit();
  });

  it("finds Bull's keys for the dead queue and the jobs stranded in it", async () => {
    const plan = await planDeadQueueCleanup(client);

    expect(plan.jobs).toBe(3);
    expect(plan.waiting).toBe(2);
    expect(plan.skipped).toBe(1);
    expect(plan.keys).not.toContain(foreign);
    expect(plan.keys.every(k => k.startsWith(DEAD_QUEUE_PREFIX))).toBe(true);
    expect(plan.newestJobAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('a dry run deletes nothing', async () => {
    const before = await keysUnder('bull:');

    await expect(runDeadQueueCleanup(client, false, log, later())).resolves.toBe(0);

    expect(await keysUnder('bull:')).toEqual(before);
    expect(lines.at(-1)).toMatch(/^DRY RUN/u);
  });

  it("execute removes the dead queue and nothing else: not the live queue, not a key Bull didn't write", async () => {
    const liveBefore = await keysUnder('bull:notifications:');

    const deleted = await runDeadQueueCleanup(client, true, log, later());

    expect(deleted).toBeGreaterThanOrEqual(4);
    expect(await keysUnder(DEAD_QUEUE_PREFIX)).toEqual([foreign]);
    expect(await keysUnder('bull:notifications:')).toEqual(liveBefore);
    expect(await live.getWaitingCount()).toBe(1);
  });

  it('refuses while a job is fresh: something still produces into the queue', async () => {
    const before = await keysUnder(DEAD_QUEUE_PREFIX);

    await expect(runDeadQueueCleanup(client, true, log, new Date())).resolves.toBe(0);

    expect(await keysUnder(DEAD_QUEUE_PREFIX)).toEqual(before);
    expect(lines.at(-1)).toMatch(/^REFUSED/u);
  });

  it('just past the guard, it deletes', async () => {
    const plan = await planDeadQueueCleanup(client);
    const justPast = new Date((plan.newestJobAt?.getTime() ?? 0) + FRESH_JOB_GUARD_MS);

    await expect(runDeadQueueCleanup(client, true, log, justPast)).resolves.toBeGreaterThan(0);
  });

  it('an empty queue is reported and nothing is deleted', async () => {
    await dead.obliterate({ force: true });

    await expect(runDeadQueueCleanup(client, true, log, new Date())).resolves.toBe(0);
    expect(lines.join('\n')).toContain('none');
    expect(await keysUnder(DEAD_QUEUE_PREFIX)).toEqual([foreign]);
  });

  it.each([
    ['wait', true],
    ['stalled-check', true],
    ['17', true],
    ['17:lock', true],
    ['17:logs', true],
    ['de:abc', true],
    ['', false],
    ['17:other', false],
    ['meta', false],
    ['custom', false],
  ])('isBullQueueKey(%p) is %p', (suffix, expected) => {
    expect(isBullQueueKey(suffix)).toBe(expected);
  });
});
