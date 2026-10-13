import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import {
  JWT_EXPIRES_IN_DEFAULT,
  parseTokenLifetimeSeconds,
  UNPARSEABLE_LIFETIME_SECONDS,
} from '../../config/token-lifetimes';
import { RedisService } from '../../redis/redis.service';

/**
 * Sessions that have ended, so an access token of a signed-out session stops
 * working at once instead of when it expires.
 *
 * JwtStrategy checks an access token against its account (status and
 * revocation version). That covers every "all devices" event, which bumps the
 * version, but not the end of one session: a single-device sign-out or a
 * revoked token family leaves the version alone, so the session's access
 * token kept working over HTTP for up to JWT_EXPIRES_IN. TokenService records
 * the session id (`sid`, the refresh-token family) here whenever it ends one,
 * and JwtStrategy refuses a token whose session is listed.
 *
 * An entry only has to outlive the access tokens issued in its session, so it
 * expires after their lifetime, read with the parser TokenService signs them
 * with, plus a minute for clock skew. Redis holds the list, so every process
 * sees it; JwtStrategy reads it in parallel with the account lookup it already
 * makes, so a request waits for no extra round trip.
 *
 * Every entry is also kept in this process's memory. When Redis is unavailable
 * that copy answers alone: complete for a single process, best effort across
 * several until Redis returns, which is never worse than before this list
 * existed. Production runs one process today (Render sets WEB_CONCURRENCY=1
 * for the instance's CPU share, per its boot log); a larger instance would run
 * more, and the fallback would then cover only the process that ended the
 * session.
 *
 * Redis must never stall a request. node-redis keeps a client "open" while it
 * reconnects and queues commands meanwhile, and no command timeout is set, so
 * this service uses a client only when it is ready, and bounds every call.
 */

const KEY_PREFIX = 'auth:ended-session:';
const CLOCK_SKEW_SECONDS = 60;
const WARN_INTERVAL_MS = 60_000;
/**
 * Longest a request waits for the ended-session lookup. A healthy reply takes
 * a few milliseconds; past this, the request goes on with this process's copy.
 */
const LOOKUP_TIMEOUT_MS = 250;
/** Longest a sign-out waits to record the session in Redis (the local copy is already written). */
const RECORD_TIMEOUT_MS = 1_000;

/** Rejects if `work` has not settled within `ms`. */
async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const expired = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(`no reply within ${ms} ms`)), ms);
  });
  try {
    const result = await Promise.race([work, expired]);
    return result;
  } finally {
    clearTimeout(timer);
  }
}

type RedisClient = Awaited<ReturnType<RedisService['getClient']>>;

@Injectable()
export class SessionRevocationService {
  private readonly logger = new Logger(SessionRevocationService.name);
  /** Session id -> epoch ms after which no access token of it can still be valid. */
  private readonly local = new Map<string, number>();
  private readonly ttlSeconds: number;
  private lastWarnAt = Number.NEGATIVE_INFINITY;

  constructor(
    configService: ConfigService,
    private readonly redisService: RedisService,
  ) {
    const lifetime = configService.get<string>('JWT_EXPIRES_IN') ?? JWT_EXPIRES_IN_DEFAULT;
    this.ttlSeconds =
      (parseTokenLifetimeSeconds(lifetime) ?? UNPARSEABLE_LIFETIME_SECONDS) + CLOCK_SKEW_SECONDS;
  }

  /** How long an entry is kept, in seconds. */
  get entryTtlSeconds(): number {
    return this.ttlSeconds;
  }

  /**
   * Records sessions as ended. Never throws: ending a session must not fail on
   * it. `keepForSeconds` keeps the entries longer than the access-token
   * lifetime (never shorter), for a session the database could not end.
   */
  async markEnded(sessionIds: readonly string[], keepForSeconds?: number): Promise<void> {
    const ids = [...new Set(sessionIds.filter(id => id.length > 0))];
    if (ids.length === 0) {
      return;
    }
    const ttlSeconds = Math.max(this.ttlSeconds, keepForSeconds ?? 0);
    const until = Date.now() + ttlSeconds * 1_000;
    this.prune();
    for (const id of ids) {
      this.local.set(id, until);
    }

    const client = await this.connectedClient();
    if (client === null) {
      return;
    }
    try {
      const batch = client.multi();
      for (const id of ids) {
        batch.set(`${KEY_PREFIX}${id}`, '1', { EX: ttlSeconds });
      }
      await within(RECORD_TIMEOUT_MS, batch.exec());
    } catch (error) {
      this.warn('record ended sessions in', error);
    }
  }

  /** Whether a session has ended: Redis when it answers, this process's copy as well. */
  async isEnded(sessionId: string): Promise<boolean> {
    if (this.isEndedLocally(sessionId)) {
      return true;
    }
    const client = await this.connectedClient();
    if (client === null) {
      return false;
    }
    try {
      const found = await within(LOOKUP_TIMEOUT_MS, client.exists(`${KEY_PREFIX}${sessionId}`));
      return found > 0;
    } catch (error) {
      this.warn('read ended sessions from', error);
      return false;
    }
  }

  private isEndedLocally(sessionId: string): boolean {
    const until = this.local.get(sessionId);
    if (until === undefined) {
      return false;
    }
    if (until <= Date.now()) {
      this.local.delete(sessionId);
      return false;
    }
    return true;
  }

  /** Drops expired entries, so memory is bounded by the sign-outs of one token lifetime. */
  private prune(): void {
    const now = Date.now();
    for (const [id, until] of this.local) {
      if (until <= now) {
        this.local.delete(id);
      }
    }
  }

  private async connectedClient(): Promise<RedisClient | null> {
    if (!this.redisService.isConnected()) {
      return null;
    }
    try {
      const client = await this.redisService.getClient();
      // Open is not enough: a reconnecting client is open and would queue the command.
      return client.isReady ? client : null;
    } catch (error) {
      this.warn('reach', error);
      return null;
    }
  }

  /** At most one warning a minute: a Redis fault would otherwise log on every request. */
  private warn(action: string, error: unknown): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) {
      return;
    }
    this.lastWarnAt = now;
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(
      `Could not ${action} Redis; using this process's list of ended sessions (${reason})`,
    );
  }
}
