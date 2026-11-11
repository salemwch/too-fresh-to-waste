import { ServiceUnavailableException, type Logger } from '@nestjs/common';

import { appError } from '../../common/errors';
import type { RedisService } from '../../redis/redis.service';

export type RedisClient = Awaited<ReturnType<RedisService['getClient']>>;

/**
 * Runs `fn` on a Redis client for a store a security check depends on, and
 * fails closed: when the client cannot be had or a command fails, it logs the
 * step and answers 503 SERVICE_UNAVAILABLE, so nobody gets past a limit Redis
 * could not count. Used by the two-step code limit (MfaChallengeService) and
 * the re-authentication password limit (ReauthenticationService); `store`
 * names which one in the log.
 */
export async function withFailClosedRedis<T>(
  redisService: RedisService,
  logger: Logger,
  store: string,
  step: string,
  fn: (client: RedisClient) => Promise<T>,
): Promise<T> {
  try {
    const client = await redisService.getClient();
    const value = await fn(client);
    return value;
  } catch (error) {
    logger.error(`${store} unavailable`, {
      step,
      error: error instanceof Error ? error.message : String(error),
    });
    throw new ServiceUnavailableException(appError('SERVICE_UNAVAILABLE'));
  }
}
