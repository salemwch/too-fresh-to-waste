import { Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';

/**
 * Rate-limits a signed-in route per user rather than per address.
 *
 * ThrottlerGuard keys on the client address, which is the wrong unit once a
 * session exists: everyone behind one office NAT or mobile carrier gateway
 * shares a budget, and one user switching networks gets a fresh one. Behind
 * the Vercel proxy it was worse still (see ClientIpMiddleware). The account is
 * the thing being limited, so it is the key.
 *
 * Runs after JwtAuthGuard (guard chain: Auth -> Roles -> Throttler), so
 * `req.user` is set. Without a user it falls back to the address, never to a
 * shared bucket.
 */
@Injectable()
export class UserThrottlerGuard extends ThrottlerGuard {
  protected override async getTracker(req: Record<string, unknown>): Promise<string> {
    const userId = (req['user'] as { userId?: unknown } | undefined)?.userId;
    if (typeof userId === 'string' && userId !== '') {
      return `user:${userId}`;
    }
    const address = await super.getTracker(req);
    return address;
  }
}
