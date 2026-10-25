import { Module, forwardRef } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';

// Note: ScheduleModule.forRoot() and EventEmitterModule.forRoot() are already called in AppModule

import { OrdersModule } from 'src/orders/order.module';

import { CommonModule } from '../common/common.module';
import { ProSubscriptionGuard } from '../common/guards/pro-subscription.guard';
import { LoggingInterceptor } from '../common/interceptors/loggin.interceptor';
import { RateLimitGuard } from '../common/validators/RateLimitGuard';
import { EmailModule } from '../email/email.module';
import { EstablishmentsModule } from '../establishments/establishments.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { ReviewEventListener } from '../listeners/review-event.listener';
import { AdminUserEventsListener } from './listeners/admin-user-events.listener';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { OffersModule } from '../offers/offers.module';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { User, UserSchema } from '../users/schemas/user.schema';

import { ReviewOwnerNoticeProcessor } from './processors/review-owner-notice.processor';
import { ReviewOwnerNotifier } from './review-owner-notifier.service';
import { ReviewsController } from './reviews.controller';
import { ReviewsService } from './reviews.service';
import { Review, ReviewSchema } from './schemas/review.schema';
import { ReviewOwnerNoticeSweepTask } from './tasks/review-owner-notice-sweep.task';

@Module({
  imports: [
    CommonModule,
    ConfigModule,
    // ScheduleModule and EventEmitterModule are initialized in AppModule
    MongooseModule.forFeature([
      { name: Review.name, schema: ReviewSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: User.name, schema: UserSchema },
      { name: Offer.name, schema: OfferSchema },
    ]),
    forwardRef(() => EstablishmentsModule),
    forwardRef(() => OrdersModule),
    forwardRef(() => OffersModule),
    forwardRef(() => EmailModule),
    forwardRef(() => LoyaltyModule),
    NotificationsModule,
  ],
  controllers: [ReviewsController],
  providers: [
    ReviewsService,
    ReviewEventListener,
    ReviewOwnerNotifier,
    ReviewOwnerNoticeProcessor,
    ReviewOwnerNoticeSweepTask,
    AdminUserEventsListener,
    // Guards and interceptors
    ProSubscriptionGuard,
    RateLimitGuard,
    LoggingInterceptor,
  ],

  exports: [ReviewsService, MongooseModule],
})
export class ReviewsModule {}
