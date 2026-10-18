import { ConfigService } from '@nestjs/config';

import { MONGO_POOL_DEFAULTS, mongoPoolOptions } from '../mongo-pool-options';

const withEnv = (env: Record<string, string>) => mongoPoolOptions(new ConfigService(env));

describe('mongoPoolOptions', () => {
  it('keeps two warm connections for five minutes by default', () => {
    expect(withEnv({})).toEqual({
      maxPoolSize: 100,
      minPoolSize: 2,
      maxIdleTimeMS: 300_000,
      waitQueueTimeoutMS: 10_000,
    });
  });

  it('takes every value from the environment', () => {
    expect(
      withEnv({
        MONGO_MAX_POOL_SIZE: '20',
        MONGO_MIN_POOL_SIZE: '5',
        MONGO_MAX_IDLE_TIME_MS: '60000',
        MONGO_WAIT_QUEUE_TIMEOUT_MS: '5000',
      }),
    ).toEqual({
      maxPoolSize: 20,
      minPoolSize: 5,
      maxIdleTimeMS: 60_000,
      waitQueueTimeoutMS: 5_000,
    });
  });

  it('accepts 0 where the driver gives it a meaning (no warm pool, no idle limit)', () => {
    const options = withEnv({ MONGO_MIN_POOL_SIZE: '0', MONGO_MAX_IDLE_TIME_MS: '0' });

    expect(options.minPoolSize).toBe(0);
    expect(options.maxIdleTimeMS).toBe(0);
  });

  it('treats a max pool of 0 (unlimited to the driver) as unset', () => {
    expect(withEnv({ MONGO_MAX_POOL_SIZE: '0' }).maxPoolSize).toBe(MONGO_POOL_DEFAULTS.maxPoolSize);
  });

  it.each(['', 'abc', '-3', '2.5'])('falls back to the default for %j', raw => {
    expect(withEnv({ MONGO_MIN_POOL_SIZE: raw }).minPoolSize).toBe(MONGO_POOL_DEFAULTS.minPoolSize);
  });

  it('caps the minimum at the maximum, which the driver would otherwise refuse', () => {
    const options = withEnv({ MONGO_MAX_POOL_SIZE: '4', MONGO_MIN_POOL_SIZE: '10' });

    expect(options).toMatchObject({ maxPoolSize: 4, minPoolSize: 4 });
  });
});
