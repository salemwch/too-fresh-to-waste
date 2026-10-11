import { HealthController } from './health.controller';

import type { DatabasePoolHealthIndicator } from './indicators/database-pool.health';
import type { RedisHealthIndicator } from './indicators/redis.health';
import type { ConfigService } from '@nestjs/config';
import type {
  HealthCheckService,
  MemoryHealthIndicator,
  MongooseHealthIndicator,
} from '@nestjs/terminus';

const SHA = '9a123b06c2f1e0d4b5a6978877665544332211ff';
const RELEASE_KEYS = ['RENDER_GIT_COMMIT', 'RENDER_INSTANCE_ID'] as const;

function buildController(): HealthController {
  const health = {
    check: jest.fn(async (indicators: (() => Promise<unknown>)[]) => {
      await Promise.all(
        indicators.map(async indicator => {
          const outcome = await indicator();
          return outcome;
        }),
      );
      return { status: 'ok', info: {}, error: {}, details: {} };
    }),
  };
  const memory = {
    checkHeap: jest.fn().mockResolvedValue({ memory_heap: { status: 'up' } }),
    checkRSS: jest.fn().mockResolvedValue({ memory_rss: { status: 'up' } }),
  };
  const config = { get: jest.fn((_key: string, fallback?: string) => fallback) };

  return new HealthController(
    health as unknown as HealthCheckService,
    {} as MongooseHealthIndicator,
    memory as unknown as MemoryHealthIndicator,
    {} as RedisHealthIndicator,
    {} as DatabasePoolHealthIndicator,
    config as unknown as ConfigService,
  );
}

describe('HealthController liveness release identity', () => {
  const saved: Partial<Record<(typeof RELEASE_KEYS)[number], string | undefined>> = {};

  beforeEach(() => {
    for (const key of RELEASE_KEYS) {
      saved[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of RELEASE_KEYS) {
      const value = saved[key];
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  it('reports the commit the serving process was built from', async () => {
    process.env['RENDER_GIT_COMMIT'] = SHA;
    const body = await buildController().liveness();
    expect(body.release).toEqual({ commit: SHA });
  });

  it('reports unknown outside Render rather than guessing', async () => {
    const body = await buildController().liveness();
    expect(body.release).toEqual({ commit: 'unknown' });
  });

  it('keeps the instance identifier out of the public response', async () => {
    process.env['RENDER_GIT_COMMIT'] = SHA;
    process.env['RENDER_INSTANCE_ID'] = 'srv-private-instance-7f9c';
    const body = await buildController().liveness();
    expect(JSON.stringify(body)).not.toContain('srv-private-instance-7f9c');
  });
});
