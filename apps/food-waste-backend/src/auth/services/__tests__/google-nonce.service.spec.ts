import { ServiceUnavailableException } from '@nestjs/common';

import { appError } from '../../../common/errors';
import { GoogleNonceService, googleNonceKey, noncesMatch } from '../google-nonce.service';

import type { RedisService } from '../../../redis/redis.service';

/**
 * Redis being down is the one path the real-Redis HTTP specs cannot reach:
 * a nonce that cannot be stored or checked is never handed out or accepted.
 */
describe('GoogleNonceService when Redis fails (fail closed)', () => {
  const unavailable = new ServiceUnavailableException(appError('SERVICE_UNAVAILABLE'));

  const withClient = (client: Record<string, jest.Mock>): GoogleNonceService =>
    new GoogleNonceService({
      getClient: jest.fn().mockResolvedValue(client),
    } as unknown as RedisService);

  const unreachable = (): GoogleNonceService =>
    new GoogleNonceService({
      getClient: jest.fn().mockRejectedValue(new Error('ECONNREFUSED')),
    } as unknown as RedisService);

  it('issue: 503 when Redis cannot be reached, no nonce returned', async () => {
    await expect(unreachable().issue()).rejects.toThrow(unavailable);
  });

  it('issue: 503 when the write fails', async () => {
    const service = withClient({ set: jest.fn().mockRejectedValue(new Error('OOM')) });
    await expect(service.issue()).rejects.toThrow(unavailable);
  });

  it('consume: 503 when Redis cannot be reached, never "accepted"', async () => {
    await expect(unreachable().consume('any-nonce')).rejects.toThrow(unavailable);
  });

  it('consume: 503 when GETDEL fails', async () => {
    const service = withClient({ getDel: jest.fn().mockRejectedValue(new Error('READONLY')) });
    await expect(service.consume('any-nonce')).rejects.toThrow(unavailable);
  });

  it('consume: deletes by the hashed key and is true only when the entry was live', async () => {
    const getDel = jest.fn().mockResolvedValueOnce('1').mockResolvedValueOnce(null);
    const service = withClient({ getDel });

    expect(await service.consume('n1')).toBe(true);
    expect(await service.consume('n1')).toBe(false);
    expect(getDel).toHaveBeenCalledWith(googleNonceKey('n1'));
    expect(googleNonceKey('n1')).not.toContain('n1');
  });
});

describe('noncesMatch', () => {
  it('matches equal nonces and refuses different ones, including different lengths', () => {
    expect(noncesMatch('abc', 'abc')).toBe(true);
    expect(noncesMatch('abc', 'abd')).toBe(false);
    expect(noncesMatch('abc', 'abcd')).toBe(false);
  });
});
