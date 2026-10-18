/**
 * RedisService tells listeners when the connection is ready again after a
 * drop, against a real Redis.
 *
 * Session revocation rebuilds Redis from MongoDB on that signal: a Redis
 * without persistence (Render's free Key Value) comes back empty, and the
 * reconnect can happen between requests, where no request would notice.
 *
 *   REDIS_HOST=127.0.0.1 REDIS_PORT=6380 pnpm --filter @foodwaste/backend test:db
 */
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createClient } from 'redis';

import { RedisService } from '../redis.service';

const REDIS_HOST = process.env['REDIS_HOST'] ?? '127.0.0.1';
const REDIS_PORT = process.env['REDIS_PORT'] ?? '6379';

const waitFor = async (condition: () => boolean, ms = 5_000): Promise<void> => {
  const deadline = Date.now() + ms;
  while (!condition()) {
    if (Date.now() > deadline) {
      throw new Error('condition not met in time');
    }
    await new Promise(resolve => setTimeout(resolve, 25));
  }
};

describe('RedisService reconnection (real Redis)', () => {
  let service: RedisService;

  beforeEach(async () => {
    const config = {
      get: (key: string, fallback?: string) =>
        ({ REDIS_HOST, REDIS_PORT, REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '' })[key] ??
        fallback,
    } as unknown as ConfigService;
    service = new RedisService(config);
    await service.onModuleInit();
  });

  afterEach(async () => {
    await service.onModuleDestroy();
  });

  /**
   * Drops every other client connection, as a Redis restart would. Signs in
   * with the same password as the service: without it, CLIENT KILL is refused
   * (NOAUTH) on any Redis that requires one, such as the docker-compose one,
   * and the suite only passed against CI's passwordless Redis.
   */
  const dropConnections = async (): Promise<void> => {
    const password = process.env['REDIS_PASSWORD'];
    const admin = createClient({
      socket: { host: REDIS_HOST, port: Number(REDIS_PORT) },
      ...(password ? { password } : {}),
    });
    await admin.connect();
    await admin.sendCommand(['CLIENT', 'KILL', 'TYPE', 'normal', 'SKIPME', 'yes']);
    await admin.quit();
  };

  it('does not report the first connect as a reconnection', () => {
    const listener = jest.fn();
    service.onReconnect(listener);

    expect(listener).not.toHaveBeenCalled();
  });

  it('tells listeners once the dropped connection is ready again', async () => {
    const listener = jest.fn();
    service.onReconnect(listener);

    await dropConnections();
    await waitFor(() => listener.mock.calls.length > 0);

    expect(listener).toHaveBeenCalledTimes(1);
    const client = await service.getClient();
    await expect(client.ping()).resolves.toBe('PONG');
  });

  it('stops telling a listener that unsubscribed', async () => {
    const kept = jest.fn();
    const removed = jest.fn();
    service.onReconnect(kept);
    const unsubscribe = service.onReconnect(removed);
    unsubscribe();

    await dropConnections();
    await waitFor(() => kept.mock.calls.length > 0);

    expect(removed).not.toHaveBeenCalled();
  });

  it('keeps notifying the others when one listener throws', async () => {
    const after = jest.fn();
    service.onReconnect(() => {
      throw new Error('listener bug');
    });
    service.onReconnect(after);

    await dropConnections();
    await waitFor(() => after.mock.calls.length > 0);

    expect(after).toHaveBeenCalledTimes(1);
  });

  it('logs the server eviction policy once connected (the test Redis runs noeviction)', async () => {
    const log = jest.spyOn(Logger.prototype, 'log');
    const config = {
      get: (key: string, fallback?: string) =>
        ({ REDIS_HOST, REDIS_PORT, REDIS_PASSWORD: process.env['REDIS_PASSWORD'] ?? '' })[key] ??
        fallback,
    } as unknown as ConfigService;
    const fresh = new RedisService(config);

    await fresh.onModuleInit();

    expect(log).toHaveBeenCalledWith('Redis maxmemory-policy is noeviction');
    await fresh.onModuleDestroy();
  });
});
