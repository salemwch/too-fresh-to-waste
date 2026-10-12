/**
 * =========================================
 * REFUND CASES: UNIQUE PER PAYMENT, NOT PER ORDER
 * =========================================
 *
 * Replaces the unique `{ orderId: 1 }` index on `refund_requests` with a unique
 * `{ providerReference: 1 }` (partial: only where it is a string) and a plain
 * `{ orderId: 1, createdAt: -1 }`.
 *
 * Why. A refund case belongs to a captured payment. One order can have more
 * than one: a superseded attempt captured late, then the attempt that paid.
 * With one case per order, the second captured payment silently got none
 * (`$setOnInsert` on an existing case does nothing), and a later customer
 * cancellation of an order that already had an anomalous case failed on the
 * duplicate key.
 *
 * Why this cannot be a code-only change. In production `autoIndex` is false,
 * so the schema change creates nothing, and the old unique index keeps
 * rejecting the second case until it is dropped.
 *
 * Order of operations. The new unique index is built FIRST and the old one
 * dropped after, so there is no window without a uniqueness guard. The two do
 * not conflict: different keys.
 *
 * Usage:
 *   pnpm migration:scope-refund-index            # Dry run (preview)
 *   pnpm migration:scope-refund-index:execute    # Execute
 */
import * as path from 'path';

import * as dotenv from 'dotenv';
import { MongoClient, type Db } from 'mongodb';

import { RefundRequestSchema } from '../../src/payments/schemas/refund-request.schema';

dotenv.config({ path: path.resolve(__dirname, '../../.env') });

/**
 * Read from the schema, never typed by hand: the schema names it explicitly
 * (`refund_requests`), not the default pluralisation, and a migration aimed at
 * the wrong collection finds no index, reports nothing to do, and leaves the
 * old unique index in place.
 */
export const COLLECTION: string = (() => {
  const name = RefundRequestSchema.get('collection') as string | undefined;
  if (!name) {
    throw new Error('RefundRequestSchema declares no collection name.');
  }
  return name;
})();
export const OLD_INDEX = 'orderId_1';
export const PAYMENT_INDEX = {
  name: 'providerReference_1',
  keys: { providerReference: 1 },
  options: { unique: true, partialFilterExpression: { providerReference: { $type: 'string' } } },
} as const;
export const ORDER_INDEX = {
  name: 'orderId_1_createdAt_-1',
  keys: { orderId: 1, createdAt: -1 },
} as const;

export interface IndexPlan {
  steps: string[];
  /** Provider references held by more than one case: the new index cannot be built. */
  duplicates: string[];
}

/** Reads the collection and says what --execute would do. Writes nothing. */
export async function planRefundIndexScope(db: Db): Promise<IndexPlan> {
  const collection = db.collection(COLLECTION);
  const existing = (await collection.indexes().catch(() => [])).map(i => i.name);
  const duplicates = (
    await collection
      .aggregate<{ _id: string }>([
        { $match: { providerReference: { $type: 'string' } } },
        { $group: { _id: '$providerReference', n: { $sum: 1 } } },
        { $match: { n: { $gt: 1 } } },
      ])
      .toArray()
  ).map(d => d._id);

  const steps: string[] = [];
  if (!existing.includes(PAYMENT_INDEX.name)) {
    steps.push(`createIndex ${PAYMENT_INDEX.name} (unique, partial)`);
  }
  if (!existing.includes(ORDER_INDEX.name)) {
    steps.push(`createIndex ${ORDER_INDEX.name}`);
  }
  if (existing.includes(OLD_INDEX)) {
    steps.push(`dropIndex ${OLD_INDEX}`);
  }
  return { steps, duplicates };
}

/** Applies the plan. Refuses, before any change, if the new index cannot be built. */
export async function applyRefundIndexScope(db: Db): Promise<IndexPlan> {
  const plan = await planRefundIndexScope(db);
  if (plan.duplicates.length > 0) {
    throw new Error(
      `${plan.duplicates.length} provider reference(s) have more than one refund case; resolve by hand first.`,
    );
  }
  const collection = db.collection(COLLECTION);
  await collection.createIndex(PAYMENT_INDEX.keys, {
    ...PAYMENT_INDEX.options,
    name: PAYMENT_INDEX.name,
  });
  await collection.createIndex(ORDER_INDEX.keys, { name: ORDER_INDEX.name });
  if (plan.steps.includes(`dropIndex ${OLD_INDEX}`)) {
    await collection.dropIndex(OLD_INDEX);
  }
  return plan;
}

/**
 * The database a connection string names in its path, or null when it names
 * none. Without one the driver falls back to `test` without a word, and this
 * migration would build indexes on an empty database and report success.
 */
export function databaseNameOf(uri: string): string | null {
  const match = /^[a-z][a-z0-9+.-]*:\/\/[^/?]*\/([^?]+)/i.exec(uri);
  return match?.[1] ? decodeURIComponent(match[1]) : null;
}

async function run(): Promise<void> {
  const uri = process.env['DATABASE_URL'];
  if (!uri) {
    throw new Error('DATABASE_URL is not set. Configure .env before running this migration.');
  }
  const database = databaseNameOf(uri);
  if (!database) {
    throw new Error(
      'DATABASE_URL names no database. Put it in the path (.../toofreshtowaste) so the target is explicit.',
    );
  }
  const execute = process.argv.includes('--execute');
  const client = new MongoClient(uri);
  try {
    await client.connect();
    // Printed before anything is read or written, without credentials, so the
    // operator can stop if this is not the database they meant.
    const host = client.options.srvHost || client.options.hosts.map(h => h.toString()).join(',');
    console.log(`Target: ${host} / ${database}`);
    const db = client.db(database);
    const plan = execute ? await applyRefundIndexScope(db) : await planRefundIndexScope(db);
    console.log(`${execute ? 'EXECUTED' : 'DRY RUN - would perform'}:`);
    for (const step of plan.steps.length > 0 ? plan.steps : ['nothing (already scoped)']) {
      console.log(`  ${step}`);
    }
    if (plan.duplicates.length > 0) {
      console.log(`BLOCKED: ${plan.duplicates.length} provider reference(s) with duplicate cases.`);
      process.exitCode = 1;
    }
  } finally {
    await client.close();
  }
}

if (require.main === module) {
  run().catch((err: unknown) => {
    console.error('Migration failed:', err instanceof Error ? err.message : String(err));
    process.exitCode = 1;
  });
}
