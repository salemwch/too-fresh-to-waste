// src/common/utils/mongo.utils.ts
import { Types } from 'mongoose';

export const toObjectId = (id?: string) => (id ? new Types.ObjectId(id) : undefined);

/**
 * True when MongoDB rejected a write because a unique index already held the
 * key (E11000).
 *
 * This is routinely a *success* signal rather than a fault. Startup code runs
 * once per PM2 cluster worker, so "create the default row if absent" executes
 * concurrently in every process; the unique index is what decides which one
 * wins, and the losers see this error. Treating it as a failure produces noisy
 * logs at best and a crash-looping boot at worst.
 */
/**
 * The id behind a Mongo reference, as a string, whether it is a bare ObjectId,
 * an id string, or the document a `$lookup` or `populate` put in its place
 * (whose own `toString()` is "[object Object]"). Undefined when there is
 * none.
 *
 * Reads `_id` one level only: a bson ObjectId has an `_id` getter that
 * returns itself, so following it again would never end.
 */
export function refIdOf(ref: unknown): string | undefined {
  if (ref === null || ref === undefined) {
    return undefined;
  }
  if (typeof ref === 'object' && '_id' in ref) {
    const id = (ref as { _id?: unknown })._id;
    return id === null || id === undefined ? undefined : String(id);
  }
  return String(ref);
}

export function isDuplicateKeyError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: number }).code === 11000
  );
}
