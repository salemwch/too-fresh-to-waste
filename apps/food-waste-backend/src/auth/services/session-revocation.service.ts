import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import {
  JWT_EXPIRES_IN_DEFAULT,
  parseTokenLifetimeSeconds,
  UNPARSEABLE_LIFETIME_SECONDS,
} from '../../config/token-lifetimes';
import { RedisService } from '../../redis/redis.service';
import { RefreshToken, RefreshTokenDocument } from '../schemas/refresh-token.schema';

import { SESSION_CONTINUING_REASONS } from './session-reasons';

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
 * and JwtStrategy refuses a token whose session has ended.
 *
 * Where the answer comes from, fastest first:
 *
 * 1. This process's memory, which holds every session this process ended.
 * 2. Redis, a cache every process shares. An entry outlives the access tokens
 *    of its session: their lifetime, read with the parser TokenService signs
 *    them with, plus a minute for clock skew.
 * 3. MongoDB, the source of truth, only when Redis cannot answer (not ready,
 *    an error, or no reply in time). A session is ended there when a token of
 *    its family was revoked for a reason that ends sessions, which is what
 *    endFamily, revokeFamilyTokens and markFamilyAsCompromised write. So every
 *    process refuses an ended session while Redis is down, not only the one
 *    that ended it, at the cost of one indexed query per request until Redis
 *    answers again. While Redis is healthy, MongoDB is never asked.
 *
 * A Redis write that fails is retried every few seconds until it lands or the
 * entry expires, so once Redis is back the processes that never saw the
 * sign-out find it there too.
 *
 * Neither store may stall a request: node-redis keeps a client "open" while it
 * reconnects and queues commands meanwhile, and no command timeout is set, so
 * this service uses a client only when it is ready, and bounds every call.
 */

const KEY_PREFIX = 'auth:ended-session:';
const CLOCK_SKEW_SECONDS = 60;
const WARN_INTERVAL_MS = 60_000;
/**
 * Longest a request waits for Redis. A healthy reply takes a few
 * milliseconds; past this, the request asks MongoDB instead.
 */
const LOOKUP_TIMEOUT_MS = 250;
/** Longest one Redis write may take before it is left to the retry. */
const RECORD_TIMEOUT_MS = 1_000;
/** How often Redis writes that failed are retried. */
const RETRY_INTERVAL_MS = 5_000;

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
export class SessionRevocationService implements OnModuleDestroy {
  private readonly logger = new Logger(SessionRevocationService.name);
  /** Session id -> epoch ms after which no access token of it can still be valid. */
  private readonly local = new Map<string, number>();
  /** Entries whose Redis write has not landed yet: session id -> epoch ms it expires. */
  private readonly unsynced = new Map<string, number>();
  private retryTimer: ReturnType<typeof setInterval> | undefined;
  private retrying = false;
  private readonly ttlSeconds: number;
  private lastWarnAt = Number.NEGATIVE_INFINITY;

  constructor(
    configService: ConfigService,
    private readonly redisService: RedisService,
    @InjectModel(RefreshToken.name)
    private readonly refreshTokens: Model<RefreshTokenDocument>,
  ) {
    const lifetime = configService.get<string>('JWT_EXPIRES_IN') ?? JWT_EXPIRES_IN_DEFAULT;
    this.ttlSeconds =
      (parseTokenLifetimeSeconds(lifetime) ?? UNPARSEABLE_LIFETIME_SECONDS) + CLOCK_SKEW_SECONDS;
  }

  onModuleDestroy(): void {
    this.stopRetrying();
  }

  /** How long an entry is kept, in seconds. */
  get entryTtlSeconds(): number {
    return this.ttlSeconds;
  }

  /** How many entries still wait for their Redis write. */
  get unsyncedCount(): number {
    return this.unsynced.size;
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
    const entries = new Map(ids.map(id => [id, until]));
    for (const [id, expiry] of entries) {
      this.local.set(id, expiry);
    }

    if (!(await this.writeToRedis(entries))) {
      for (const [id, expiry] of entries) {
        this.unsynced.set(id, expiry);
      }
      this.startRetrying();
    }
  }

  /**
   * Whether the session of `userId` named `sessionId` has ended: this
   * process's memory, then Redis, then (only if Redis cannot answer) MongoDB.
   */
  async isEnded(userId: string, sessionId: string): Promise<boolean> {
    if (this.isEndedLocally(sessionId)) {
      return true;
    }
    const client = await this.connectedClient();
    if (client !== null) {
      try {
        const found = await within(LOOKUP_TIMEOUT_MS, client.exists(`${KEY_PREFIX}${sessionId}`));
        return found > 0;
      } catch (error) {
        this.warn('read ended sessions from Redis', error);
      }
    }
    const ended = await this.isEndedInDatabase(userId, sessionId);
    return ended;
  }

  /** The source of truth: a token of the family revoked for a reason that ends sessions. */
  private async isEndedInDatabase(userId: string, sessionId: string): Promise<boolean> {
    try {
      const ended = await this.refreshTokens
        .exists({
          userId,
          familyId: sessionId,
          isRevoked: true,
          revokedReason: { $nin: SESSION_CONTINUING_REASONS },
        })
        .exec();
      return ended !== null;
    } catch (error) {
      // MongoDB down too. The account lookup the request also makes will
      // fail on its own; this answer cannot be better than "not known ended".
      this.warn('read ended sessions from MongoDB', error);
      return false;
    }
  }

  /** Writes `entries` to Redis with their remaining lifetime. False if it did not land. */
  private async writeToRedis(entries: ReadonlyMap<string, number>): Promise<boolean> {
    const client = await this.connectedClient();
    if (client === null) {
      return false;
    }
    try {
      const now = Date.now();
      const batch = client.multi();
      for (const [id, until] of entries) {
        const seconds = Math.ceil((until - now) / 1_000);
        if (seconds > 0) {
          batch.set(`${KEY_PREFIX}${id}`, '1', { EX: seconds });
        }
      }
      await within(RECORD_TIMEOUT_MS, batch.exec());
      return true;
    } catch (error) {
      this.warn('record ended sessions in Redis', error);
      return false;
    }
  }

  private startRetrying(): void {
    if (this.retryTimer !== undefined) {
      return;
    }
    this.retryTimer = setInterval(() => {
      void this.retryUnsynced();
    }, RETRY_INTERVAL_MS);
    // Never keeps the process alive on its own (tests, shutdown).
    this.retryTimer.unref?.();
  }

  private stopRetrying(): void {
    if (this.retryTimer !== undefined) {
      clearInterval(this.retryTimer);
      this.retryTimer = undefined;
    }
  }

  /** One retry round. Exposed to the spec through retryUnsynced; never throws. */
  async retryUnsynced(): Promise<void> {
    if (this.retrying) {
      return;
    }
    this.retrying = true;
    try {
      const now = Date.now();
      for (const [id, until] of this.unsynced) {
        if (until <= now) {
          this.unsynced.delete(id);
        }
      }
      if (this.unsynced.size > 0) {
        const batch = new Map(this.unsynced);
        if (await this.writeToRedis(batch)) {
          for (const [id, until] of batch) {
            // Only what this round wrote: a newer entry for the same id stays queued.
            if (this.unsynced.get(id) === until) {
              this.unsynced.delete(id);
            }
          }
        }
      }
      if (this.unsynced.size === 0) {
        this.stopRetrying();
      }
    } finally {
      this.retrying = false;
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
      this.warn('reach Redis', error);
      return null;
    }
  }

  /** At most one warning a minute: a store fault would otherwise log on every request. */
  private warn(action: string, error: unknown): void {
    const now = Date.now();
    if (now - this.lastWarnAt < WARN_INTERVAL_MS) {
      return;
    }
    this.lastWarnAt = now;
    const reason = error instanceof Error ? error.message : String(error);
    this.logger.warn(`Could not ${action} (${reason}); falling back`);
  }
}
