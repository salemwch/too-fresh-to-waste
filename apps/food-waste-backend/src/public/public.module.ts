import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Geozone, GeozoneSchema } from '../admin/schemas/geozone.schema';
import { CommonModule } from '../common/common.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { Review, ReviewSchema } from '../reviews/schemas/review.schema';
import { SustainabilityModule } from '../sustainability/sustainability.module';
import { User, UserSchema } from '../users/schemas/user.schema';
import { VotingCycle, VotingCycleSchema } from '../voting/schemas/voting-cycle.schema';
import { WaitlistModule } from '../waitlist/waitlist.module';

import { PublicMerchantController } from './public-merchant.controller';
import { PublicMerchantService } from './public-merchant.service';
import { PublicController } from './public.controller';
import { PublicService } from './public.service';

/**
 * Aggregate-only endpoints for the marketing site. Read models are registered
 * here rather than importing the owning modules, so nothing in this module can
 * reach a service that performs writes on them. The one exception is the
 * store page (`PublicMerchantService`), which reuses the merchant's own
 * calculations (sustainability, fund ledger) rather than copying them,
 * and calls only their reads.
 */
@Module({
  imports: [
    CommonModule,
    WaitlistModule,
    SustainabilityModule,
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Review.name, schema: ReviewSchema },
      { name: User.name, schema: UserSchema },
      { name: Geozone.name, schema: GeozoneSchema },
      { name: VotingCycle.name, schema: VotingCycleSchema },
    ]),
  ],
  controllers: [PublicController, PublicMerchantController],
  providers: [PublicService, PublicMerchantService],
  exports: [PublicService],
})
export class PublicModule {}
