import type { mongo } from 'mongoose';

import type { Migration } from './migration';

const GIFTS = 'userdonations';
const CONTRIBUTORS = 'poolcontributors';
const POOLS = 'donationpools';
const BATCH = 500;

interface GiftRow {
  userId: mongo.ObjectId;
  donationPoolId?: mongo.ObjectId | null;
  allocations?: Array<{ poolId: mongo.ObjectId }> | null;
}

/** Every pool a gift reached: its parts, or the one pool of a gift allocated before the choice. */
function poolsOf(gift: GiftRow): mongo.ObjectId[] {
  const parts = (gift.allocations ?? []).map(part => part.poolId);
  if (parts.length > 0) {
    return parts;
  }
  return gift.donationPoolId ? [gift.donationPoolId] : [];
}

/**
 * The contributor rows become the contributors' one record (2026-12-12):
 * `GET /donations/stats` counts the contributors of all time from them alone,
 * through an index, instead of a union with every gift ever given.
 *
 * 1. Every gift allocated and not refunded (a closed account's too: the gift
 *    was given) counts its giver among the contributors of each pool it
 *    reached: an upsert per (pool, customer), in batches. Before the choice of
 *    goal a badge job wrote these rows after the gift, and a failed job left
 *    none (production: 0 contributors with money in the pool). A gift still
 *    waiting has no pool yet.
 * 2. Each pool's `contributorCount` is set to its rows: the job's count could
 *    lag its row, and a points gift was never counted at all.
 *
 * Idempotent: upserts and a count set from the rows; a second run changes
 * nothing. The version still serving during the deploy never reads the rows
 * for this figure, so the extra rows change nothing for it.
 */
export const poolContributorsFromGifts: Migration = {
  id: '20261212-01-pool-contributors-from-gifts',
  description:
    'Write the contributor row of every allocated gift and set each pool contributorCount to its rows',
  async up({ db, log }) {
    const gifts = db.collection<GiftRow>(GIFTS);
    const contributors = db.collection(CONTRIBUTORS);
    const pools = db.collection(POOLS);

    let pending: mongo.AnyBulkWriteOperation[] = [];
    let written = 0;
    const flush = async (): Promise<void> => {
      if (pending.length === 0) {
        return;
      }
      const result = await contributors.bulkWrite(pending, { ordered: false });
      written += result.upsertedCount;
      pending = [];
    };

    const cursor = gifts
      .find(
        {
          reversedAt: null,
          $or: [{ donationPoolId: { $ne: null } }, { 'allocations.0': { $exists: true } }],
        },
        { projection: { _id: 0, userId: 1, donationPoolId: 1, 'allocations.poolId': 1 } },
      )
      .batchSize(BATCH);
    for await (const gift of cursor) {
      for (const poolId of poolsOf(gift)) {
        pending.push({
          updateOne: {
            filter: { poolId, userId: gift.userId },
            update: { $setOnInsert: { poolId, userId: gift.userId } },
            upsert: true,
          },
        });
      }
      if (pending.length >= BATCH) {
        await flush();
      }
    }
    await flush();

    const counted = await contributors
      .aggregate<{ _id: mongo.ObjectId; count: number }>([
        { $group: { _id: '$poolId', count: { $sum: 1 } } },
      ])
      .toArray();
    const rowsByPool = new Map(counted.map(row => [row._id.toHexString(), row.count]));

    let changed = 0;
    let updates: mongo.AnyBulkWriteOperation[] = [];
    const poolCursor = pools.find({}, { projection: { contributorCount: 1 } }).batchSize(BATCH);
    for await (const pool of poolCursor) {
      const rows = rowsByPool.get(pool._id.toHexString()) ?? 0;
      if (pool['contributorCount'] !== rows) {
        updates.push({
          updateOne: { filter: { _id: pool._id }, update: { $set: { contributorCount: rows } } },
        });
      }
      if (updates.length >= BATCH) {
        changed += (await pools.bulkWrite(updates, { ordered: false })).modifiedCount;
        updates = [];
      }
    }
    if (updates.length > 0) {
      changed += (await pools.bulkWrite(updates, { ordered: false })).modifiedCount;
    }

    log(`${written} contributor row(s) written; ${changed} pool count(s) set to their rows`);
  },
};
