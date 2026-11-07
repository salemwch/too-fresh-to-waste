import type { mongo, Schema } from 'mongoose';

import { ONE_LIVE_REVIEW_PER_ORDER_INDEX, ReviewSchema } from '../../reviews/schemas/review.schema';
import { ONE_VERIFIED_PHONE_INDEX, UserSchema } from '../../users/schemas/user.schema';
import { declaredIndexNamed, hasDeclaredOptions, type DeclaredIndex } from '../index-plan';
import { liveIndexes } from '../migration-runner';

import type { Migration } from './migration';

const EMAIL_INDEX = 'email_1';
const REVIEW_ORDER_INDEX = 'orderId_1';
const PHONE_LOOKUP_INDEX = 'phoneNumber_1';

/** Numbers whose duplicates are unverified per batch. */
const DUPLICATE_NUMBERS_BATCH_SIZE = 500;

/**
 * Holds "one live account per email" while `email_1` is rebuilt. It cannot
 * be `{ email: 1 }` with the schema's filter: MongoDB refuses a second index
 * with the same key and the same filter under another name
 * (IndexOptionsConflict), so the final `email_1` could not be built beside
 * it. `deletedAt` is null for every document the filter admits, so a unique
 * `{ email, deletedAt }` there is exactly a unique email among live accounts.
 */
export const EMAIL_BRIDGE_INDEX = {
  name: 'email_1_deletedAt_1_converging',
  keys: { email: 1, deletedAt: 1 },
  options: { unique: true, partialFilterExpression: { deletedAt: null } },
} as const;

type Collection = mongo.Collection;
interface Declared {
  key: mongo.IndexSpecification;
  options: Record<string, unknown>;
}

/** The schema is the target: without its declaration there is nothing to converge to. */
function declared(schema: Schema, name: string): Declared | undefined {
  const found = declaredIndexNamed(schema.indexes() as unknown as DeclaredIndex[], name);
  // The key comes from a Mongoose schema declaration, which Mongoose has
  // already validated as an index specification (as migration-runner.ts).
  return found ? { key: found.key as mongo.IndexSpecification, options: found.options } : undefined;
}

/** Whether `name` exists with options other than the schema's. */
async function isStale(db: mongo.Db, collection: string, target: Declared, name: string) {
  const live = await liveIndexes(db, collection);
  const current = live.find(index => index.name === name);
  return {
    stale: current !== undefined && !hasDeclaredOptions(target.options, current),
    names: live.map(index => index.name),
  };
}

/**
 * `email_1` unique over every account, deleted ones too, becomes the schema's
 * unique among live accounts (`deletedAt: null`), so a closed account's email
 * can sign up again. A unique index holds the rule at every step: the bridge
 * is built before `email_1` is dropped and dropped after it is rebuilt.
 */
async function convergeEmail(db: mongo.Db, users: Collection): Promise<string> {
  const target = declared(UserSchema, EMAIL_INDEX);
  if (!target) {
    return 'users.email_1 not declared, left alone';
  }
  const { stale, names } = await isStale(db, 'users', target, EMAIL_INDEX);
  // A bridge left by a run that stopped part way means the rebuild is unfinished.
  const bridge = names.includes(EMAIL_BRIDGE_INDEX.name);
  if (!stale && !bridge) {
    return 'users.email_1 already as declared';
  }
  if (stale) {
    await users.createIndex(EMAIL_BRIDGE_INDEX.keys, {
      ...EMAIL_BRIDGE_INDEX.options,
      name: EMAIL_BRIDGE_INDEX.name,
    });
    await users.dropIndex(EMAIL_INDEX);
  }
  await users.createIndex(target.key, { ...target.options, name: EMAIL_INDEX });
  await users.dropIndex(EMAIL_BRIDGE_INDEX.name);
  return 'users.email_1 rebuilt as declared';
}

/**
 * Of each number's verified live accounts, the oldest keeps the flag (createdAt,
 * then _id); the others keep their number, unverified, and can confirm another.
 * Exactly the documents `one_verified_phone` would refuse to build over.
 * Timestamps are not touched (driver writes): this is not an edit of the account.
 */
async function keepOneVerifiedAccountPerNumber(users: Collection): Promise<string> {
  const groups = users.aggregate<{ ids: mongo.ObjectId[] }>(
    [
      { $match: ONE_VERIFIED_PHONE_INDEX.options.partialFilterExpression },
      { $sort: { phoneNumber: 1, createdAt: 1, _id: 1 } },
      { $group: { _id: '$phoneNumber', ids: { $push: '$_id' } } },
      { $match: { 'ids.1': { $exists: true } } },
      { $project: { _id: 0, ids: 1 } },
    ],
    { allowDiskUse: true },
  );

  let accounts = 0;
  let numbers = 0;
  let batch: mongo.ObjectId[] = [];
  const unverify = async (ids: mongo.ObjectId[]): Promise<void> => {
    const result = await users.updateMany(
      { _id: { $in: ids }, isPhoneVerified: true },
      { $set: { isPhoneVerified: false } },
    );
    accounts += result.modifiedCount;
  };

  for await (const group of groups) {
    numbers += 1;
    batch.push(...group.ids.slice(1));
    if (numbers % DUPLICATE_NUMBERS_BATCH_SIZE === 0) {
      await unverify(batch);
      batch = [];
    }
  }
  if (batch.length > 0) {
    await unverify(batch);
  }
  // Counts only: a phone number is personal data and the release log is kept.
  return `${accounts} account(s) unverified across ${numbers} number(s) held by more than one verified account`;
}

/**
 * One account per verified number. The release step builds a declared index
 * after the migrations (migration-runner.ts: data first), which would be too
 * late for `phoneNumber_1`, so `one_verified_phone` is built here, right after
 * its duplicates go and before the old unique index loses its uniqueness. A
 * collection that does not exist yet has neither: the release step builds them.
 *
 * Expand/contract, as 20261025-02: the version still serving during the deploy
 * can verify a duplicate between the two steps. The build then fails and so does
 * the deploy, the old version keeps serving, and a rerun removes it.
 */
async function convergePhone(
  db: mongo.Db,
  users: Collection,
  log: (message: string) => void,
): Promise<void> {
  const live = await liveIndexes(db, 'users');
  if (live.length === 0) {
    log('users has no indexes yet: the release step builds them');
    return;
  }
  const { name } = ONE_VERIFIED_PHONE_INDEX.options;
  if (live.some(index => index.name === name)) {
    log(`users.${name} already built`);
  } else {
    log(await keepOneVerifiedAccountPerNumber(users));
    await users.createIndex(ONE_VERIFIED_PHONE_INDEX.fields, ONE_VERIFIED_PHONE_INDEX.options);
    log(`users.${name} built`);
  }

  const target = declared(UserSchema, PHONE_LOOKUP_INDEX);
  if (!target) {
    log('users.phoneNumber_1 not declared, left alone');
    return;
  }
  const { stale } = await isStale(db, 'users', target, PHONE_LOOKUP_INDEX);
  if (!stale) {
    log('users.phoneNumber_1 already as declared');
    return;
  }
  await users.dropIndex(PHONE_LOOKUP_INDEX);
  await users.createIndex(target.key, { ...target.options, name: PHONE_LOOKUP_INDEX });
  log('users.phoneNumber_1 rebuilt as declared');
}

/**
 * `orderId_1` unique becomes the schema's sparse lookup index. One live
 * review per order is the rule of `one_live_review_per_order`, so that index
 * is built first (migrations 20261025-02 and 20261026-01 removed what it
 * would refuse) and the rule holds while `orderId_1` is rebuilt.
 */
async function convergeReviewOrder(db: mongo.Db, reviews: Collection): Promise<string> {
  const target = declared(ReviewSchema, REVIEW_ORDER_INDEX);
  if (!target) {
    return 'reviews.orderId_1 not declared, left alone';
  }
  const { stale } = await isStale(db, 'reviews', target, REVIEW_ORDER_INDEX);
  if (!stale) {
    return 'reviews.orderId_1 already as declared';
  }
  await reviews.createIndex(
    ONE_LIVE_REVIEW_PER_ORDER_INDEX.fields,
    ONE_LIVE_REVIEW_PER_ORDER_INDEX.options,
  );
  await reviews.dropIndex(REVIEW_ORDER_INDEX);
  await reviews.createIndex(target.key, { ...target.options, name: REVIEW_ORDER_INDEX });
  return 'reviews.orderId_1 rebuilt as declared';
}

/**
 * The Docker init script (scripts/mongo-init.js) used to create indexes of
 * its own, and three contradict the schemas, so `verify:indexes:strict`
 * failed on every database docker compose built. Production never ran that
 * script.
 *
 * Converged here, only when the live index differs from the schema:
 * - `users.email_1`: unique, to unique among live accounts.
 * - `users.phoneNumber_1`: unique sparse, to sparse.
 * - `reviews.orderId_1`: unique, to sparse.
 *
 * Also on every database, production too: one account per verified phone number
 * (owner, 2026-11-07), by `keepOneVerifiedAccountPerNumber` and
 * `one_verified_phone`. That index replaces the uniqueness `phoneNumber_1` loses.
 *
 * Indexes no schema declares are not dropped (the audit lists them as EXTRA).
 * Idempotent: a rerun finds every index as declared, or finishes a rebuild a
 * failure interrupted.
 */
export const indexesMatchTheirSchemas: Migration = {
  id: '20261106-01-indexes-match-their-schemas',
  description:
    'Rebuild users.email_1, users.phoneNumber_1 and reviews.orderId_1 as their schemas declare where the Docker init script created them differently; keep the verified flag on the oldest account of a number and build one_verified_phone',
  async up({ db, log }) {
    log(await convergeEmail(db, db.collection('users')));
    await convergePhone(db, db.collection('users'), log);
    log(await convergeReviewOrder(db, db.collection('reviews')));
  },
};
