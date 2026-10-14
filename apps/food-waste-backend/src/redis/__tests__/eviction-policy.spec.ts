/**
 * The startup check that says whether Redis may evict Bull's job keys.
 * Reads `INFO memory` and never throws: a Redis that refuses INFO still serves.
 */
import { checkEvictionPolicy, parseEvictionPolicy } from '../eviction-policy';

const infoWith = (policy: string) =>
  `# Memory\r\nused_memory:1048576\r\nmaxmemory:0\r\nmaxmemory_policy:${policy}\r\nmem_fragmentation_ratio:1.2\r\n`;

describe('Redis eviction policy check', () => {
  it('reads the policy from an INFO memory reply with CRLF line ends', () => {
    expect(parseEvictionPolicy(infoWith('noeviction'))).toBe('noeviction');
  });

  it('is ok for noeviction', async () => {
    await expect(
      checkEvictionPolicy(async () => {
        const reply = await Promise.resolve(infoWith('noeviction'));
        return reply;
      }),
    ).resolves.toEqual({
      status: 'ok',
      policy: 'noeviction',
    });
  });

  it.each(['allkeys-lru', 'volatile-lru', 'allkeys-lfu', 'volatile-ttl', 'allkeys-random'])(
    'flags %s as unsafe',
    async policy => {
      await expect(
        checkEvictionPolicy(async () => {
          const reply = await Promise.resolve(infoWith(policy));
          return reply;
        }),
      ).resolves.toEqual({
        status: 'unsafe',
        policy,
      });
    },
  );

  it('reports unknown, without throwing, when INFO is refused', async () => {
    const result = await checkEvictionPolicy(async () => {
      await Promise.resolve();
      throw new Error('NOPERM this user has no permissions to run the info command');
    });

    expect(result).toEqual({ status: 'unknown', reason: expect.stringContaining('NOPERM') });
  });

  it('reports unknown when the reply has no policy line', async () => {
    const noPolicyLine = async () => {
      const reply = await Promise.resolve('# Memory\r\nused_memory:1\r\n');
      return reply;
    };
    await expect(checkEvictionPolicy(noPolicyLine)).resolves.toEqual({
      status: 'unknown',
      reason: expect.any(String),
    });
  });
});
