import {
  buildRedisTlsOptions,
  buildRedisUrl,
  getRedisConnectionConfigFromEnv,
} from './redis.config';

describe('redis.config', () => {
  it('uses the dedicated TLS port when TLS is enabled', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_HOST: 'redis.example.com',
      REDIS_PORT: '6379',
      REDIS_TLS: 'true',
      REDIS_TLS_PORT: '6380',
      REDIS_USERNAME: 'default',
      REDIS_PASSWORD: 'secret',
    });

    expect(redisConfig.port).toBe(6380);
    expect(buildRedisUrl(redisConfig)).toBe('rediss://default:secret@redis.example.com:6380');
  });

  it('keeps the standard port when TLS is disabled', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_HOST: 'redis.internal',
      REDIS_PORT: '6379',
      REDIS_TLS: 'false',
    });

    expect(redisConfig.port).toBe(6379);
    // No password configured: no credentials, so no AUTH is sent.
    expect(buildRedisUrl(redisConfig)).toBe('redis://redis.internal:6379');
    expect(buildRedisTlsOptions(redisConfig)).toBeUndefined();
  });

  it('parses REDIS_URL into discrete connection parts (Upstash/Render convention)', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_URL: 'rediss://default:placeholder-not-a-real-token@cache.example.com:6379',
    });

    expect(redisConfig.host).toBe('cache.example.com');
    expect(redisConfig.port).toBe(6379);
    expect(redisConfig.username).toBe('default');
    expect(redisConfig.password).toBe('placeholder-not-a-real-token');
    expect(redisConfig.useTls).toBe(true);
  });

  it('recovers when a full connection URL was accidentally pasted into REDIS_HOST', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_HOST: 'rediss://default:secret@cache.example.com:6379',
    });

    expect(redisConfig.host).toBe('cache.example.com');
    expect(redisConfig.port).toBe(6379);
    expect(redisConfig.password).toBe('secret');
    expect(redisConfig.useTls).toBe(true);
  });

  it('a REDIS_URL without credentials means no password, even with a stale REDIS_PASSWORD', () => {
    // A Render Key Value internal URL, after moving from a provider whose
    // password is still set in the environment.
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_URL: 'redis://red-abc123:6379',
      REDIS_PASSWORD: 'stale-password-from-the-old-provider',
      REDIS_USERNAME: 'old-user',
    });

    expect(redisConfig.host).toBe('red-abc123');
    // Neither the stale password nor the stale username is sent: no AUTH at all.
    expect(redisConfig.password).toBeUndefined();
    expect(redisConfig.username).toBeUndefined();
    expect(buildRedisUrl(redisConfig)).toBe('redis://red-abc123:6379');
  });

  it('keeps an ACL username that needs no password', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_URL: 'redis://app-user@cache:6379',
    });

    expect(redisConfig.username).toBe('app-user');
    expect(redisConfig.password).toBe('');
  });

  it('REDIS_PASSWORD still applies when REDIS_HOST, not REDIS_URL, holds the address', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_HOST: 'redis://cache.example.com:6379',
      REDIS_PASSWORD: 'set-on-purpose',
    });

    expect(redisConfig.password).toBe('set-on-purpose');
  });

  it('URL protocol is authoritative over REDIS_TLS env var', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_URL: 'rediss://default:secret@cache.example.com:6379',
      REDIS_TLS: 'false',
    });

    expect(redisConfig.useTls).toBe(true);
  });

  it('builds TLS options that can relax certificate checks when explicitly configured', () => {
    const redisConfig = getRedisConnectionConfigFromEnv({
      REDIS_TLS: 'true',
      REDIS_TLS_REJECT_UNAUTHORIZED: 'false',
      REDIS_TLS_CHECK_SERVER_IDENTITY: 'false',
      REDIS_TLS_MIN_VERSION: 'TLSv1.3',
    });

    const tlsOptions = buildRedisTlsOptions(redisConfig);

    expect(tlsOptions?.rejectUnauthorized).toBe(false);
    expect(tlsOptions?.minVersion).toBe('TLSv1.3');
    expect(tlsOptions?.checkServerIdentity).toBeDefined();
    expect(tlsOptions?.checkServerIdentity?.('redis.example.com', {} as never)).toBeUndefined();
  });
});
