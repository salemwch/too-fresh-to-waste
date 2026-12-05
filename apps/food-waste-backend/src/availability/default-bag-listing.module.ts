import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { DefaultBagListingService } from './default-bag-listing.service';
import { BagListing, BagListingSchema } from './schemas/bag-listing.schema';

/**
 * The default Surprise Bag a shop gets when it becomes ACTIVE. Apart from
 * `AvailabilityModule` because the modules that activate a shop
 * (establishments, admin) are imported by it: depending on nothing but its
 * two collections, this one can be imported by both without a cycle.
 */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: BagListing.name, schema: BagListingSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  providers: [DefaultBagListingService],
  exports: [DefaultBagListingService],
})
export class DefaultBagListingModule {}
