import { EstablishmentStatus } from '@foodwaste/shared';
import type { mongo } from 'mongoose';

import { FeatureFlag, isFeatureOn } from '../../app-config/feature-flags';
import { ensureDefaultBag } from '../../availability/default-bag-listing.service';
import { ONE_DEFAULT_BAG_PER_SHOP_INDEX } from '../../availability/schemas/bag-listing.schema';

import type { ReleaseStep } from './release-step';

/** Shops read per batch (one aggregation and at most one insert each). */
const BATCH_SIZE = 200;

/**
 * Every ACTIVE shop without a default bag: read through a `$lookup`, so a shop
 * that has one is never read again.
 */
function shopsWithoutDefaultBag(after: mongo.ObjectId | null): Array<Record<string, unknown>> {
  return [
    {
      $match: {
        status: EstablishmentStatus.ACTIVE,
        isDeleted: { $ne: true },
        ...(after ? { _id: { $gt: after } } : {}),
      },
    },
    { $sort: { _id: 1 } },
    {
      $lookup: {
        from: 'bag_listings',
        let: { shop: '$_id' },
        pipeline: [
          { $match: { $expr: { $eq: ['$establishmentId', '$$shop'] }, isDefault: true } },
          { $project: { _id: 1 } },
          { $limit: 1 },
        ],
        as: 'defaultBag',
      },
    },
    { $match: { defaultBag: { $size: 0 } } },
    { $limit: BATCH_SIZE },
    { $project: { _id: 1 } },
  ];
}

/**
 * Every ACTIVE shop has its default Surprise Bag, while
 * `FEATURE_DAILY_AVAILABILITY` is on. Each write that makes a shop ACTIVE
 * creates it (`DefaultBagListingService`); this step gives it to the shops
 * activated before that existed or while the feature was off, and to any
 * whose creation failed after its activation was saved. Each bag is the one
 * those writes create (`ensureDefaultBag`): filled from the shop's most-used
 * offer made by hand, `setup_needed` until the merchant finishes it.
 *
 * Builds the one-default-per-shop index first (release steps run before the
 * schema indexes sync): the index is what makes a second writer, this step or
 * an activation in the serving version, lose with E11000 instead of writing a
 * second default bag. Batched by `_id`; a shop given its bag meanwhile is
 * found with one and left alone.
 */
export const defaultBagListings: ReleaseStep = {
  name: 'default-bag-listings',
  description:
    'Give every ACTIVE shop its default Surprise Bag (FEATURE_DAILY_AVAILABILITY), filled from its most-used offer',
  async run({ db, log, dryRun }) {
    if (!isFeatureOn(process.env[FeatureFlag.DAILY_AVAILABILITY])) {
      log('bag_listings: FEATURE_DAILY_AVAILABILITY is off: no default bag created');
      return;
    }
    const establishments = db.collection('establishments');
    const collections = {
      bagListings: db.collection('bag_listings'),
      offers: db.collection('offers'),
    };
    if (!dryRun) {
      await collections.bagListings.createIndex(
        ONE_DEFAULT_BAG_PER_SHOP_INDEX.key,
        ONE_DEFAULT_BAG_PER_SHOP_INDEX.options,
      );
    }

    let after: mongo.ObjectId | null = null;
    let created = 0;
    let found = 0;
    for (;;) {
      const batch = await establishments
        .aggregate<{ _id: mongo.ObjectId }>(shopsWithoutDefaultBag(after))
        .toArray();
      const last = batch.at(-1);
      if (!last) {
        break;
      }
      after = last._id;
      if (dryRun) {
        found += batch.length;
        continue;
      }
      for (const shop of batch) {
        if ((await ensureDefaultBag(collections, shop._id)) === 'created') {
          created += 1;
        }
      }
    }
    log(
      dryRun
        ? `bag_listings: ${found} active shop(s) would get a default bag`
        : `bag_listings: ${created} default bag(s) created`,
    );
  },
};
