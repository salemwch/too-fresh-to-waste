import type { mongo } from 'mongoose';

import { FOUNDING_PARTNER_CUTOFF } from '../../establishments/utils/founding-partner.util';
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
 * (`publicSlug`) and, when approved before the cutoff, its Founding Partner
 * date. Approval claims both (`claimPublicIdentity`); this step gives them to
 * the stores approved before that existed, to any store whose claim failed
 * after its approval was saved, and to a store the previous version approved
 * while this one deployed, on the next deploy. The Founding Partner date it
 * sets is the approval (`verifiedAt`) only: the sign-up date fallback is
 * migration 20261123-02's, for stores approved before `verifiedAt` was kept.
 * A store every candidate address is taken for is counted in the log.
 *
 * Builds the unique address index first: release steps run before the schema
 * indexes are synced, and the claim relies on the index to refuse a second
 * store the same address. Same name and options as the schema, so the sync
 * finds it present. An address already set is never changed. One store at a
 * time: each claim may retry against the index.
 */
export const publicStoreIdentity: ReleaseStep = {
  name: 'public-store-identity',
  description:
    'Give every approved store its public page address (publicSlug) and, approved before the cutoff, its Founding Partner date',
  async run({ db, log, dryRun }) {
    const establishments = db.collection<StoreRow>(COLLECTION);
    const filter = { ...APPROVED_STORE_FILTER, publicSlug: null };
    const partnerFilter = {
      ...APPROVED_STORE_FILTER,
      foundingPartnerAt: null,
      verifiedAt: { $lt: FOUNDING_PARTNER_CUTOFF },
    };
    if (dryRun) {
      const [missing, partners] = await Promise.all([
        establishments.countDocuments(filter),
        establishments.countDocuments(partnerFilter),
      ]);
      log(
        `${COLLECTION}: ${missing} approved store(s) would get a public address, ${partners} a Founding Partner date`,
      );
      return;
    }

    await establishments.createIndex(PUBLIC_SLUG_INDEX.key, PUBLIC_SLUG_INDEX.options);
    const cursor = establishments
      .find(filter)
      .project<StoreRow>({ name: 1, type: 1, 'address.city': 1 });
    let claimed = 0;
    let unclaimed = 0;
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
      } else {
        unclaimed += 1;
      }
    }
    log(`${COLLECTION}: ${claimed} public address(es) claimed, ${unclaimed} left without one`);

    // Compare-and-set on the missing date: a date already set never moves.
    const partners = await establishments.updateMany(partnerFilter, [
      { $set: { foundingPartnerAt: '$verifiedAt' } },
    ]);
    log(`${COLLECTION}: ${partners.modifiedCount} Founding Partner date(s) from approval`);
  },
};
