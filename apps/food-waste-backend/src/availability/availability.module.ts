import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { EstablishmentsModule } from '../establishments/establishments.module';
import { OffersModule } from '../offers/offers.module';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { BagListingsController } from './bag-listings.controller';
import { BagListingsService } from './bag-listings.service';
import { DailyBagsController } from './daily-bags.controller';
import { DailyBagsService } from './daily-bags.service';
import { BagListing, BagListingSchema } from './schemas/bag-listing.schema';
import { DailyAvailability, DailyAvailabilitySchema } from './schemas/daily-availability.schema';
import { ShopPauseController } from './shop-pause.controller';
import { ShopPauseService } from './shop-pause.service';

/**
 * What a shop puts on sale and when (`.claude/work/merchant-daily-availability.md`):
 * the shop's own pause, its Surprise Bag listings and each bag's day. Its own module because
 * it moves the shop and its offers together, and the offers module already
 * depends on the establishments module.
 */
@Module({
  imports: [
    CommonModule,
    EstablishmentsModule,
    OffersModule,
    MongooseModule.forFeature([
      { name: BagListing.name, schema: BagListingSchema },
      { name: DailyAvailability.name, schema: DailyAvailabilitySchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
  ],
  controllers: [ShopPauseController, BagListingsController, DailyBagsController],
  providers: [ShopPauseService, BagListingsService, DailyBagsService],
})
export class AvailabilityModule {}
