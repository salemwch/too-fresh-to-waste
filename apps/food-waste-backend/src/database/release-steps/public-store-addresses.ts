import type { mongo } from 'mongoose';

import { APPROVED_STORE_FILTER } from '../../establishments/utils/public-identity.util';
import {
  PUBLIC_SLUG_INDEX,
  claimPublicSlug,
  slugClaimWith,
} from '../../establishments/utils/public-slug.util';

import type { ReleaseStep } from './release-step';

const COLLECTION = 'establishments';

interface StoreRow {
  _id: mongo.ObjectId;
  name?: string;
  type?: string;
  address?: { city?: string };
}

/**
 * Every approved store (`APPROVED_STORE_FILTER`) has its public page address
 * (`publicSlug`). Approval claims it (`claimPublicIdentity`); this step gives
 * one to the stores approved before that existed, and to any store whose claim
 * failed after its approval was saved, on the next deploy.
 *
 * Builds the unique address index first: release steps run before the schema
 * indexes are synced, and the claim relies on the index to refuse a second
 * store the same address. Same name and options as the schema, so the sync
 * finds it present. An address already set is never changed. One store at a
 * time: each claim may retry against the index.
 */
export const publicStoreAddresses: ReleaseStep = {
  name: 'public-store-addresses',
  description: 'Give every approved store without one its public page address (publicSlug)',
  async run({ db, log, dryRun }) {
    const establishments = db.collection<StoreRow>(COLLECTION);
    const filter = { ...APPROVED_STORE_FILTER, publicSlug: null };
    if (dryRun) {
      const missing = await establishments.countDocuments(filter);
      log(`${COLLECTION}: ${missing} approved store(s) would get a public address`);
      return;
    }

    await establishments.createIndex(PUBLIC_SLUG_INDEX.key, PUBLIC_SLUG_INDEX.options);
    const cursor = establishments
      .find(filter)
      .project<StoreRow>({ name: 1, type: 1, 'address.city': 1 });
    let claimed = 0;
    for await (const row of cursor) {
      const slug = await claimPublicSlug(
        row,
        row._id,
        slugClaimWith(async (f, update) => {
          const result = await establishments.updateOne(f, update);
          return result;
        }, row._id),
      );
      if (slug) {
        claimed += 1;
      }
    }
    log(`${COLLECTION}: ${claimed} public address(es) claimed`);
  },
};
