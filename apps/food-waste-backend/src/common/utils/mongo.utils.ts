// src/common/utils/mongo.utils.ts
import { Types } from 'mongoose';

export const toObjectId = (id?: string) => (id ? new Types.ObjectId(id) : undefined);

const OBJECT_ID_HEX = /^[0-9a-f]{24}$/i;

/**
 * Whether a value is an ObjectId in its only text form: 24 hexadecimal
 * characters, either case. Not `Types.ObjectId.isValid`, which also accepts
 * any 12-character string as raw bytes. The one copy of this pattern: route
 * pipes, notification targets and ids joined into keys all read ids through it.
 */
export function isObjectIdHex(value: unknown): boolean {
  return typeof value === 'string' && OBJECT_ID_HEX.test(value);
}

/**
 * An id string as one spelling: the lowercase hex an ObjectId prints, so
 * "ABC..." and "abc..." are one id wherever ids are compared or joined into a
 * key. Null for anything that is not 24 hex characters, including the
 * 12-character strings `Types.ObjectId.isValid` also accepts as raw bytes.
 */
export function objectIdHexOf(id: string): string | null {
  return isObjectIdHex(id) ? id.toLowerCase() : null;
}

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

/**
 * True when the driver labels an error `TransientTransactionError` (a write
 * conflict, a primary step-down): the whole transaction may be retried, and
 * `session.withTransaction` does so only when it sees the error as is.
 */
export function isTransientTransactionError(error: unknown): boolean {
  if (typeof error !== 'object' || error === null || !('hasErrorLabel' in error)) {
    return false;
  }
  const { hasErrorLabel } = error as { hasErrorLabel: unknown };
  return (
    typeof hasErrorLabel === 'function' &&
    (hasErrorLabel as (label: string) => boolean).call(error, 'TransientTransactionError') === true
  );
}
