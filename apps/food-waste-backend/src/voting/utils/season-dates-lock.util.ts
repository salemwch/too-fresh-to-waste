import { randomUUID } from 'crypto';

import { Logger } from '@nestjs/common';
import type { Connection } from 'mongoose';

/**
 * One writer of season dates at a time (L10).
 *
 * The overlap check reads the other seasons, then the create or the date edit
 * writes: two of them at once (a double submit, two admins) could both pass
 * the check and store overlapping seasons. The same lock as the release
 * step's `schema_migrations_lock` (`database/migration-runner.ts`): one
 * document, taken by an upsert that matches only a free or expired lock, so
 * a second taker collides on `_id` (E11000) and waits. A holder that crashed
 * frees it when `lockedUntil` passes.
 */
export const SEASON_DATES_LOCK_COLLECTION = 'voting_season_dates_lock';

const LOCK_ID = 'season-dates';

/** Far longer than a check and one write; a crashed holder blocks no longer. */
export const SEASON_DATES_LOCK_TTL_MS = 10_000;

/** Past the TTL, so a waiter outlasts a crashed holder. */
const WAIT_MS = SEASON_DATES_LOCK_TTL_MS + 5_000;

const POLL_MS = 50;

const logger = new Logger('SeasonDatesLock');

interface LockDoc {
  _id: string;
  owner: string;
  lockedUntil: Date;
}

const sleep = async (ms: number): Promise<void> => {
  await new Promise(resolve => setTimeout(resolve, ms));
};

async function acquire(db: Connection, owner: string): Promise<boolean> {
  const locks = db.collection<LockDoc>(SEASON_DATES_LOCK_COLLECTION);
  const deadline = Date.now() + WAIT_MS;
  for (;;) {
    const now = new Date();
    try {
      await locks.updateOne(
        { _id: LOCK_ID, lockedUntil: { $lt: now } },
        { $set: { owner, lockedUntil: new Date(now.getTime() + SEASON_DATES_LOCK_TTL_MS) } },
        { upsert: true },
      );
      return true;
    } catch (error) {
      if ((error as { code?: unknown }).code !== 11000) {
        throw error;
      }
    }
    if (Date.now() >= deadline) {
      return false;
    }
    await sleep(POLL_MS);
  }
}

/**
 * Runs `task` holding the season-dates lock; `busy()` is thrown when it could
 * not be taken within the wait. The lock is released whatever `task` does.
 */
export async function withSeasonDatesLock<T>(
  db: Connection,
  task: () => Promise<T>,
  busy: () => Error,
): Promise<T> {
  const owner = randomUUID();
  if (!(await acquire(db, owner))) {
    throw busy();
  }
  try {
    const result = await task();
    return result;
  } finally {
    // Never fails the write it guarded: the lock expires on its own.
    try {
      await db.collection<LockDoc>(SEASON_DATES_LOCK_COLLECTION).deleteOne({ _id: LOCK_ID, owner });
    } catch (error) {
      logger.warn(
        `Season dates lock not released, free in ${SEASON_DATES_LOCK_TTL_MS} ms: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }
}
