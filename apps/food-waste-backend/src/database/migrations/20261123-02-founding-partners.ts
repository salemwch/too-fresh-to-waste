import type { mongo } from 'mongoose';

import { foundingPartnerDateFor } from '../../establishments/utils/founding-partner.util';
import { APPROVED_STORE_FILTER } from '../../establishments/utils/public-identity.util';

import type { Migration } from './migration';

const COLLECTION = 'establishments';
const BATCH = 500;

interface StoreRow {
  _id: mongo.ObjectId;
  verifiedAt?: Date | null;
  createdAt?: Date | null;
}

/**
 * Every store approved on or before 2026-12-31 (Tunis) becomes a Founding
 * Partner, dated `verifiedAt ?? createdAt` (owner, 2026-11-23). "Approved" is
 * `APPROVED_STORE_FILTER`: a suspended or closed store was approved once, and
 * Founding Partner is never revoked. Stores approved after this runs get it at
 * approval (`claimPublicIdentity`).
 *
 * A migration, run once, never a step run on every deploy: after the cutoff a
 * store approved by a status change has no `verifiedAt`, and its sign-up date
 * would wrongly qualify it.
 *
 * Idempotent: a date already set is never moved (each write matches a missing
 * value), so a rerun writes nothing. Expand/contract: the version still
 * serving ignores the field.
 */
export const foundingPartners: Migration = {
  id: '20261123-02-founding-partners',
  description:
    'Set foundingPartnerAt on every store approved on or before 2026-12-31 (verifiedAt ?? createdAt)',
  async up({ db, log }) {
    const establishments = db.collection<StoreRow>(COLLECTION);
    const cursor = establishments
      .find({ ...APPROVED_STORE_FILTER, foundingPartnerAt: null })
      .project<StoreRow>({ verifiedAt: 1, createdAt: 1 });

    let batch: mongo.AnyBulkWriteOperation<StoreRow>[] = [];
    let founders = 0;
    const flush = async (): Promise<void> => {
      if (batch.length === 0) {
        return;
      }
      const result = await establishments.bulkWrite(batch, { ordered: false });
      founders += result.modifiedCount;
      batch = [];
    };

    for await (const row of cursor) {
      const at = foundingPartnerDateFor(row);
      if (!at) {
        continue;
      }
      batch.push({
        updateOne: {
          filter: { _id: row._id, foundingPartnerAt: null },
          update: { $set: { foundingPartnerAt: at } },
        },
      });
      if (batch.length >= BATCH) {
        await flush();
      }
    }
    await flush();
    log(`${COLLECTION}: ${founders} Founding Partner date(s)`);
  },
};
