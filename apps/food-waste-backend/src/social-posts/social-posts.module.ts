import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { LoyaltyModule } from '../loyalty/loyalty.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { SocialPostsAdminUserEventsListener } from './listeners/admin-user-events.listener';
import { SocialPostClaim, SocialPostClaimSchema } from './schemas/social-post-claim.schema';
import { SocialPostsController, SocialPostsModerationController } from './social-posts.controller';
import { SocialPostsService } from './social-posts.service';

/** Points for posting about a saved bag; see `.claude/work/social-post-points.md`. */
@Module({
  imports: [
    MongooseModule.forFeature([
      { name: SocialPostClaim.name, schema: SocialPostClaimSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: User.name, schema: UserSchema },
    ]),
    LoyaltyModule,
    NotificationsModule,
  ],
  controllers: [SocialPostsController, SocialPostsModerationController],
  providers: [SocialPostsService, SocialPostsAdminUserEventsListener],
  exports: [SocialPostsService],
})
export class SocialPostsModule {}
