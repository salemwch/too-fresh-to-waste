/**
 * The dead Bull queues, against a real Redis and real Bull.
 *
 * The script runs once, by hand, against production Redis, where one instance
 * also backs the live queues, the throttler, the cache and Socket.IO. So what
 * matters is what it does NOT delete: other queues, keys under a dead prefix
 * that Bull did not write, and a queue that is still being fed. The jobs are
 * added by Bull itself, so the keys are exactly the ones Bull writes.
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD, as the other Redis suites.
 */
import Bull from 'bull';
import { createClient } from 'redis';

import {
  DEAD_QUEUES,
  FRESH_JOB_GUARD_MS,
  isBullQueueKey,
  planDeadQueueCleanup,
  queuePrefix,
  runDeadQueueCleanup,
} from '../../scripts/maintenance/delete-dead-queue-keys';

const redis = {
  host: process.env['REDIS_HOST'] ?? 'localhost',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
};

const NOTIFICATIONS = 'notification-processing';

describe('delete-dead-queue-keys', () => {
  const client = createClient({
    socket: { host: redis.host, port: redis.port },
    ...(redis.password ? { password: redis.password } : {}),
  });
  const dead = new Map<string, Bull.Queue>(
    DEAD_QUEUES.map(name => [name, new Bull(name, { redis })] as const),
  );
  const queue = (name: string): Bull.Queue => {
    const found = dead.get(name);
    if (!found) {
      throw new Error(`not a dead queue: ${name}`);
    }
    return found;
  };
  // A live queue whose name shares the start of a dead one's.
  const live = new Bull('notifications', { redis });
  const foreign = `${queuePrefix(NOTIFICATIONS)}not-bulls`;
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

  const obliterateAll = async (): Promise<void> => {
    for (const q of dead.values()) {
      await q.obliterate({ force: true });
    }
    await live.obliterate({ force: true });
    await client.del(foreign);
  };

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    lines.length = 0;
    await obliterateAll();
    // What the review listener used to queue on a queue no processor takes.
    await queue(NOTIFICATIONS).add('new-review', { reviewId: 'r1' });
    await queue(NOTIFICATIONS).add('review-moderated', { reviewId: 'r2' });
    await queue(NOTIFICATIONS).add('new-review', { reviewId: 'r3' }, { delay: 3_600_000 });
    // The three review queues retired with structured reviews: whatever was
    // waiting, delayed or finished when the release went out.
    await queue('review-processing').add('analyze-review', { reviewId: 'r4' });
    await queue('review-moderation').add('moderate', { reviewId: 'r5' }, { delay: 60_000 });
    await queue('review-analytics').add('establishment-insights', { establishmentId: 'e1' });
    await live.add('send-notification', { userId: 'u1' });
    await client.set(foreign, 'kept');
  });

  afterAll(async () => {
    await obliterateAll();
    for (const q of dead.values()) {
      await q.close();
    }
    await live.close();
    await client.quit();
  });

  it('covers the queues retired by ee3ecff8 and by structured reviews', () => {
    expect([...DEAD_QUEUES].sort()).toEqual(
      [
        'notification-processing',
        'review-analytics',
        'review-moderation',
        'review-processing',
      ].sort(),
    );
  });

  it("finds Bull's keys for one dead queue and the jobs stranded in it", async () => {
    const plan = await planDeadQueueCleanup(client, NOTIFICATIONS);

    expect(plan.jobs).toBe(3);
    expect(plan.waiting).toBe(2);
    expect(plan.skipped).toBe(1);
    expect(plan.keys).not.toContain(foreign);
    expect(plan.keys.every(k => k.startsWith(queuePrefix(NOTIFICATIONS)))).toBe(true);
    expect(plan.newestJobAt?.getTime()).toBeGreaterThan(Date.now() - 60_000);
  });

  it('a dry run deletes nothing', async () => {
    const before = await keysUnder('bull:');

    await expect(runDeadQueueCleanup(client, false, log, later())).resolves.toBe(0);

    expect(await keysUnder('bull:')).toEqual(before);
    expect(lines.at(-1)).toMatch(/^DRY RUN/u);
  });

  it("execute removes every dead queue and nothing else: not the live queue, not a key Bull didn't write", async () => {
    const liveBefore = await keysUnder('bull:notifications:');

    const deleted = await runDeadQueueCleanup(client, true, log, later());

    expect(deleted).toBeGreaterThanOrEqual(10);
    expect(await keysUnder(queuePrefix(NOTIFICATIONS))).toEqual([foreign]);
    for (const name of ['review-processing', 'review-moderation', 'review-analytics']) {
      expect(await keysUnder(queuePrefix(name))).toEqual([]);
    }
    expect(await keysUnder('bull:notifications:')).toEqual(liveBefore);
    expect(await live.getWaitingCount()).toBe(1);
  });

  it('refuses a queue while it has a fresh job: something still produces into it', async () => {
    const before = await keysUnder('bull:');

    await expect(runDeadQueueCleanup(client, true, log, new Date())).resolves.toBe(0);

    expect(await keysUnder('bull:')).toEqual(before);
    expect(lines.filter(l => l.startsWith('REFUSED'))).toHaveLength(DEAD_QUEUES.length);
  });

  it('a fresh job holds back only its own queue; the others are deleted', async () => {
    const notificationKeys = await keysUnder(queuePrefix(NOTIFICATIONS));
    const plan = await planDeadQueueCleanup(client, NOTIFICATIONS);
    // Past the guard for the jobs added in beforeEach, then one more job lands.
    const now = new Date((plan.newestJobAt?.getTime() ?? 0) + FRESH_JOB_GUARD_MS + 1_000);
    await queue('review-analytics').add('establishment-insights', { establishmentId: 'e2' });
    const freshStamp = now.getTime() - 1_000;
    const { keys } = await planDeadQueueCleanup(client, 'review-analytics');
    for (const key of keys.filter(k => /:\d+$/u.test(k))) {
      await client.hSet(key, 'timestamp', String(freshStamp));
    }
    const analyticsKeys = await keysUnder(queuePrefix('review-analytics'));

    await expect(runDeadQueueCleanup(client, true, log, now)).resolves.toBeGreaterThan(0);

    expect(await keysUnder(queuePrefix('review-analytics'))).toEqual(analyticsKeys);
    expect(await keysUnder(queuePrefix(NOTIFICATIONS))).toEqual([foreign]);
    expect(notificationKeys.length).toBeGreaterThan(1);
    expect(await keysUnder(queuePrefix('review-processing'))).toEqual([]);
    expect(lines.filter(l => l.startsWith('REFUSED'))).toHaveLength(1);
  });

  it('just past the guard, it deletes', async () => {
    const plan = await planDeadQueueCleanup(client, NOTIFICATIONS);
    const justPast = new Date((plan.newestJobAt?.getTime() ?? 0) + FRESH_JOB_GUARD_MS);

    await expect(
      runDeadQueueCleanup(client, true, log, justPast, [NOTIFICATIONS]),
    ).resolves.toBeGreaterThan(0);
  });

  it('only the queues asked for are touched', async () => {
    const before = await keysUnder(queuePrefix('review-processing'));

    await runDeadQueueCleanup(client, true, log, later(), [NOTIFICATIONS]);

    expect(await keysUnder(queuePrefix('review-processing'))).toEqual(before);
    expect(before.length).toBeGreaterThan(0);
  });

  it('empty queues are reported and nothing is deleted', async () => {
    for (const q of dead.values()) {
      await q.obliterate({ force: true });
    }

    await expect(runDeadQueueCleanup(client, true, log, new Date())).resolves.toBe(0);
    expect(lines.join('\n')).toContain('none');
    expect(await keysUnder(queuePrefix(NOTIFICATIONS))).toEqual([foreign]);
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
