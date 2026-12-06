import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { EstablishmentsModule } from '../establishments/establishments.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { OffersModule } from '../offers/offers.module';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { BagListingsController } from './bag-listings.controller';
import { BagListingsService } from './bag-listings.service';
import { BagSuggestionsController } from './bag-suggestions.controller';
import { BagSuggestionsService } from './bag-suggestions.service';
import { DailyBagAlertsService } from './daily-bag-alerts.service';
import { DailyBagsController } from './daily-bags.controller';
import { DailyBagsService } from './daily-bags.service';
import { DailyBagsSweepService } from './daily-bags-sweep.service';
import { DailyBagsSweepTask } from './daily-bags-sweep.task';
import { DynamicPricingService } from './dynamic-pricing.service';
import { DynamicPricingSweepTask } from './dynamic-pricing-sweep.task';
import { BagListing, BagListingSchema } from './schemas/bag-listing.schema';
import {
  BagSuggestionDismissal,
  BagSuggestionDismissalSchema,
} from './schemas/bag-suggestion-dismissal.schema';
import { OwnerHoldListener } from './owner-hold.listener';
import { OwnerHoldService } from './owner-hold.service';
import { OwnerHoldSweepTask } from './owner-hold-sweep.task';
import { DailyAvailability, DailyAvailabilitySchema } from './schemas/daily-availability.schema';
import { ShopPauseController } from './shop-pause.controller';
import { ShopPauseService } from './shop-pause.service';

/**
 * What a shop puts on sale and when (`.claude/work/merchant-daily-availability.md`):
 * the shop's own pause, its hold while its owner's account is not ACTIVE,
 * its Surprise Bag listings, each bag's day and the
 * sweep that alerts and publishes them. Its own module because
 * it moves the shop and its offers together, and the offers module already
 * depends on the establishments module.
 */
@Module({
  imports: [
    CommonModule,
    EstablishmentsModule,
    OffersModule,
    NotificationsModule,
    MongooseModule.forFeature([
      { name: BagListing.name, schema: BagListingSchema },
      { name: DailyAvailability.name, schema: DailyAvailabilitySchema },
      { name: BagSuggestionDismissal.name, schema: BagSuggestionDismissalSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: User.name, schema: UserSchema },
    ]),
  ],
  controllers: [
    ShopPauseController,
    BagListingsController,
    DailyBagsController,
    BagSuggestionsController,
  ],
  providers: [
    ShopPauseService,
    BagListingsService,
    DailyBagsService,
    BagSuggestionsService,
    DailyBagAlertsService,
    DailyBagsSweepService,
    DailyBagsSweepTask,
    DynamicPricingService,
    DynamicPricingSweepTask,
    OwnerHoldService,
    OwnerHoldListener,
    OwnerHoldSweepTask,
  ],
})
export class AvailabilityModule {}
