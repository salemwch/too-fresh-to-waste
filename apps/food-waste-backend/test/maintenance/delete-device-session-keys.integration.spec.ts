/**
 * The retired device-session keys, against a real Redis.
 *
 * The script runs once, by hand, against production Redis, where one instance
 * also backs the throttler, Bull, the cache and Socket.IO. So the property
 * that matters is what it does NOT delete: anything under the same prefixes
 * that is not unmistakably a device record, and everything else.
 *
 * Needs REDIS_HOST / REDIS_PORT / REDIS_PASSWORD, as the other Redis suites.
 */
import { randomUUID } from 'crypto';

import { createClient } from 'redis';

import {
  applyDeviceSessionCleanup,
  isDeviceRecord,
  planDeviceSessionCleanup,
} from '../../scripts/maintenance/delete-device-session-keys';

describe('delete-device-session-keys', () => {
  const client = createClient({
    socket: {
      host: process.env['REDIS_HOST'] ?? 'localhost',
      port: Number(process.env['REDIS_PORT'] ?? '6379'),
    },
    ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
  });

  const record = (id: string): string =>
    JSON.stringify({
      sessionId: id,
      userId: '507f1f77bcf86cd799439011',
      deviceInfo: { platform: 'Windows', browser: 'Chrome', ipAddress: '203.0.113.1' },
      isActive: true,
    });

  const recordId = randomUUID();
  const keys = {
    record: `session:${recordId}`,
    accountSet: `user:sessions:${randomUUID()}`,
    // Same prefixes, not device records: must survive.
    otherJson: `session:${randomUUID()}`,
    wrongId: `session:${randomUUID()}`,
    hash: `session:${randomUUID()}`,
    accountString: `user:sessions:${randomUUID()}`,
    // A different feature entirely.
    unrelated: `auth:ended-session:${randomUUID()}`,
  };

  beforeAll(async () => {
    await client.connect();
  });

  beforeEach(async () => {
    await client.set(keys.record, record(recordId), { EX: 3_600 });
    await client.sAdd(keys.accountSet, recordId);
    await client.set(keys.otherJson, JSON.stringify({ sessionId: 'x', cart: [] }));
    await client.set(keys.wrongId, record(randomUUID()));
    await client.hSet(keys.hash, 'sessionId', 'y');
    await client.set(keys.accountString, 'not-a-set');
    await client.set(keys.unrelated, '1', { EX: 3_600 });
  });

  afterAll(async () => {
    await client.del(Object.values(keys));
    await client.quit();
  });

  const exists = async (key: string): Promise<boolean> => {
    const found = await client.exists(key);
    return found === 1;
  };

  it('finds the device records and the account sets, and nothing else', async () => {
    const plan = await planDeviceSessionCleanup(client);

    expect(plan.records).toContain(keys.record);
    expect(plan.accountSets).toContain(keys.accountSet);
    for (const key of [keys.otherJson, keys.wrongId, keys.hash, keys.accountString]) {
      expect([...plan.records, ...plan.accountSets]).not.toContain(key);
    }
    expect(plan.skipped).toBeGreaterThanOrEqual(4);
  });

  it('changes nothing while it only plans (the dry run)', async () => {
    await planDeviceSessionCleanup(client);

    for (const key of Object.values(keys)) {
      expect(await exists(key)).toBe(true);
    }
  });

  it('deletes exactly the device records and account sets', async () => {
    const plan = await planDeviceSessionCleanup(client);

    const deleted = await applyDeviceSessionCleanup(client, plan);

    expect(deleted).toBeGreaterThanOrEqual(2);
    expect(await exists(keys.record)).toBe(false);
    expect(await exists(keys.accountSet)).toBe(false);
    for (const key of [
      keys.otherJson,
      keys.wrongId,
      keys.hash,
      keys.accountString,
      keys.unrelated,
    ]) {
      expect(await exists(key)).toBe(true);
    }
  });
});

describe('isDeviceRecord', () => {
  const id = '3f2c8a8e-1b8e-4a55-9b0a-6c1d2e3f4a5b';

  it.each([
    ['no value', null],
    ['text that is not JSON', 'not json'],
    ['JSON null', 'null'],
    [
      'a record naming another id',
      JSON.stringify({ sessionId: 'other', userId: 'u', deviceInfo: {} }),
    ],
    ['no user', JSON.stringify({ sessionId: id, deviceInfo: {} })],
    ['no device details', JSON.stringify({ sessionId: id, userId: 'u' })],
    ['null device details', JSON.stringify({ sessionId: id, userId: 'u', deviceInfo: null })],
  ])('rejects %s', (_case, value) => {
    expect(isDeviceRecord(`session:${id}`, value)).toBe(false);
  });

  it('accepts a record naming its own id, a user and device details', () => {
    const value = JSON.stringify({ sessionId: id, userId: 'u', deviceInfo: { platform: 'iOS' } });

    expect(isDeviceRecord(`session:${id}`, value)).toBe(true);
  });
});
