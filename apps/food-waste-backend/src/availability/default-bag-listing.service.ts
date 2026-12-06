import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types, type mongo } from 'mongoose';

import { FeatureFlag, isFeatureEnabled } from '../app-config/feature-flags';
import { isDuplicateKeyError } from '../common/utils/mongo.utils';
import { Offer, type OfferDocument } from '../offers/schemas/offer.schema';
import { BagListing, type BagListingDocument } from './schemas/bag-listing.schema';
import {
  defaultBagFrom,
  mostUsedHandMadeOfferPipeline,
  type HandMadeOffer,
} from './utils/default-bag-listing.util';

/** What `ensureDefaultBag` found: it created the bag, or the shop already had one. */
export type DefaultBagOutcome = 'created' | 'exists';

/** The two collections the default bag is read from and written to (native driver). */
export interface DefaultBagCollections {
  bagListings: mongo.Collection;
  offers: mongo.Collection;
}

/**
 * Gives the shop its default Surprise Bag unless it has one: `setup_needed`,
 * filled from its most-used offer made by hand when it has one
 * (`defaultBagFrom`), never with a value promise. Race-safe: the partial
 * unique index `bag_listings_one_default_per_shop` decides between two
 * writers, and the loser's E11000 is its normal path ('exists').
 *
 * One implementation for the activation paths (`DefaultBagListingService`)
 * and the release step `default-bag-listings`, so both write the same bag.
 * Written through the driver, so every field Mongoose would default is
 * written here.
 */
export async function ensureDefaultBag(
  collections: DefaultBagCollections,
  establishmentId: mongo.ObjectId,
  now: Date = new Date(),
): Promise<DefaultBagOutcome> {
  // A shortcut, not the guard: without it the insert below still answers
  // 'exists' through the index, after reading the shop's offers for nothing.
  const existing = await collections.bagListings.findOne(
    { establishmentId, isDefault: true },
    { projection: { _id: 1 } },
  );
  if (existing) {
    return 'exists';
  }
  const [offer] = await collections.offers
    .aggregate<HandMadeOffer>(mostUsedHandMadeOfferPipeline(establishmentId))
    .toArray();
  try {
    await collections.bagListings.insertOne({
      establishmentId,
      ...defaultBagFrom(offer),
      autoPublish: false,
      status: 'setup_needed',
      isDefault: true,
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });
  } catch (error) {
    if (isDuplicateKeyError(error)) {
      return 'exists';
    }
    throw error;
  }
  return 'created';
}

/**
 * The default bag at each write that makes a shop ACTIVE (the six listed in
 * `activation-paths.spec.ts`), while `FEATURE_DAILY_AVAILABILITY` is on.
 * Shops activated while it was off get theirs from the release step
 * `default-bag-listings` once it is on.
 */
@Injectable()
export class DefaultBagListingService {
  private readonly logger = new Logger(DefaultBagListingService.name);

  constructor(
    @InjectModel(BagListing.name)
    private readonly bagListingModel: Model<BagListingDocument>,
    @InjectModel(Offer.name)
    private readonly offerModel: Model<OfferDocument>,
    private readonly configService: ConfigService,
  ) {}

  /**
   * The shop's default bag, created unless it has one; null while the
   * feature is off (nothing is read or written).
   */
  async ensureDefaultBagListing(
    establishmentId: string | Types.ObjectId,
  ): Promise<DefaultBagOutcome | null> {
    if (!isFeatureEnabled(this.configService, FeatureFlag.DAILY_AVAILABILITY)) {
      return null;
    }
    const outcome = await ensureDefaultBag(
      { bagListings: this.bagListingModel.collection, offers: this.offerModel.collection },
      new Types.ObjectId(establishmentId),
    );
    return outcome;
  }

  /**
   * `ensureDefaultBagListing` after an activation already saved: a failure
   * is logged, never thrown, so it cannot fail or undo the activation; the
   * release step `default-bag-listings` creates the bag on the next deploy.
   */
  async ensureDefaultBagListingSafely(establishmentId: string | Types.ObjectId): Promise<void> {
    try {
      await this.ensureDefaultBagListing(establishmentId);
    } catch (error) {
      this.logger.error(
        `Default Surprise Bag not created for establishment ${String(establishmentId)}; the next release step creates it`,
        error,
      );
    }
  }
}
