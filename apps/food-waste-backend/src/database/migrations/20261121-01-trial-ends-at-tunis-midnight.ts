import type { mongo } from 'mongoose';

import { trialEndAtTunisMidnight } from '../../establishments/utils/store-trading.util';

import type { Migration } from './migration';

const COLLECTION = 'establishments';
const BATCH = 500;

/**
 * Every running trial ends at the Tunis midnight after its last day (owner,
 * 2026-11-21), as new approvals and extensions now write it. A stored end at
 * 14:37 moves to the next 00:00 in Tunis, so each store keeps every hour it
 * had and gains at most the rest of that day; an end already at a Tunis
 * midnight is left as it is.
 *
 * Only `subscriptionStatus: 'trial'`: an ended trial (suspended, paid) is
 * history. Each write is compare-and-set on the value read, so a trial an
 * admin extended meanwhile keeps the admin's date. Idempotent: the rounding
 * of a rounded date is itself, so a rerun writes nothing.
 *
 * Expand/contract: the version still serving during the deploy reads
 * `trialEndsAt` as a date like before; a later end is all it sees.
 */
export const trialEndsAtTunisMidnight: Migration = {
  id: '20261121-01-trial-ends-at-tunis-midnight',
  description:
    'Round every running trial end (establishments.trialEndsAt) up to the next Tunis midnight',
  async up({ db, log }) {
    const establishments = db.collection(COLLECTION);
    const cursor = establishments
      .find({ subscriptionStatus: 'trial', trialEndsAt: { $type: 'date' } })
      .project<{ _id: mongo.ObjectId; trialEndsAt: Date }>({ trialEndsAt: 1 });

    let batch: mongo.AnyBulkWriteOperation[] = [];
    let moved = 0;
    const flush = async (): Promise<void> => {
      if (batch.length === 0) {
        return;
      }
      const result = await establishments.bulkWrite(batch, { ordered: false });
      moved += result.modifiedCount;
      batch = [];
    };

    for await (const doc of cursor) {
      const rounded = trialEndAtTunisMidnight(doc.trialEndsAt);
      if (rounded.getTime() === doc.trialEndsAt.getTime()) {
        continue;
      }
      batch.push({
        updateOne: {
          filter: { _id: doc._id, subscriptionStatus: 'trial', trialEndsAt: doc.trialEndsAt },
          update: { $set: { trialEndsAt: rounded } },
        },
      });
      if (batch.length >= BATCH) {
        await flush();
      }
    }
    await flush();
    log(`${COLLECTION}: ${moved} trial end(s) moved to the next Tunis midnight`);
  },
};
