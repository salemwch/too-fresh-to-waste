/**
 * UserThrottlerGuard keys a signed-in route's limit on the account, so users
 * sharing an address (office NAT, carrier gateway, the Vercel proxy) never
 * share a budget, and one user cannot reset theirs by changing networks.
 */
import { Reflector } from '@nestjs/core';
import { type ThrottlerStorage } from '@nestjs/throttler';

import { UserThrottlerGuard } from './user-throttler.guard';

class ExposedGuard extends UserThrottlerGuard {
  async trackerFor(req: Record<string, unknown>): Promise<string> {
    const tracker = await this.getTracker(req);
    return tracker;
  }
}

// getTracker reads neither the options nor the storage.
const guard = new ExposedGuard(
  { throttlers: [{ ttl: 60_000, limit: 10 }] },
  {} as ThrottlerStorage,
  new Reflector(),
);

describe('UserThrottlerGuard', () => {
  it('keys on the user, so two users behind one address get separate budgets', async () => {
    const a = await guard.trackerFor({ ip: '203.0.113.7', user: { userId: 'u-1' } });
    const b = await guard.trackerFor({ ip: '203.0.113.7', user: { userId: 'u-2' } });

    expect(a).toBe('user:u-1');
    expect(b).toBe('user:u-2');
  });

  it('keeps one user on one budget across addresses', async () => {
    const home = await guard.trackerFor({ ip: '198.51.100.1', user: { userId: 'u-1' } });
    const mobile = await guard.trackerFor({ ip: '192.0.2.44', user: { userId: 'u-1' } });

    expect(home).toBe(mobile);
  });

  it.each([
    ['no user', {}],
    ['a user without an id', { user: {} }],
    ['an empty id', { user: { userId: '' } }],
    ['a non-string id', { user: { userId: 42 } }],
  ])('falls back to the address with %s, never to a shared bucket', async (_case, extra) => {
    const tracker = await guard.trackerFor({ ip: '203.0.113.7', ...extra });

    expect(tracker).toBe('203.0.113.7');
  });
});
