import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { EstablishmentsModule } from '../establishments/establishments.module';
import { OffersModule } from '../offers/offers.module';
import { BagListingsController } from './bag-listings.controller';
import { BagListingsService } from './bag-listings.service';
import { BagListing, BagListingSchema } from './schemas/bag-listing.schema';
import { ShopPauseController } from './shop-pause.controller';
import { ShopPauseService } from './shop-pause.service';

/**
 * What a shop puts on sale and when (`.claude/work/merchant-daily-availability.md`):
 * the shop's own pause, and its Surprise Bag listings. Its own module because
 * it moves the shop and its offers together, and the offers module already
 * depends on the establishments module.
 */
@Module({
  imports: [
    CommonModule,
    EstablishmentsModule,
    OffersModule,
    MongooseModule.forFeature([{ name: BagListing.name, schema: BagListingSchema }]),
  ],
  controllers: [ShopPauseController, BagListingsController],
  providers: [ShopPauseService, BagListingsService],
})
export class AvailabilityModule {}
