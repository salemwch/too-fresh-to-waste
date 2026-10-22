import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { EmailModule } from '../email/email.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { RefundRequest, RefundRequestSchema } from '../payments/schemas/refund-request.schema';
import { User, UserSchema } from '../users/schemas/user.schema';

import { OrderIssuesAdminUserEventsListener } from './listeners/admin-user-events.listener';
import { OrderIssuesController } from './order-issues.controller';
import { OrderIssuesPrivacyService } from './order-issues-privacy.service';
import { OrderIssuesService } from './order-issues.service';
import { PrivateUploadSweepTask } from './private-upload-sweep.task';
import { OrderIssue, OrderIssueSchema } from './schemas/order-issue.schema';
import {
  PrivateUploadIntent,
  PrivateUploadIntentSchema,
} from './schemas/private-upload-intent.schema';
import { SupportCaseMailerService } from './support-case-mailer.service';
import { SupportEmailSweepTask } from './support-email-sweep.task';

/**
 * Consumer issue reports and the support outbox (`README.md`). Reads orders,
 * stores, users and refund cases through their models only, so it imports no
 * feature module and OrdersModule can reach it by event without a cycle.
 */
@Module({
  imports: [
    CommonModule,
    EmailModule,
    MongooseModule.forFeature([
      { name: OrderIssue.name, schema: OrderIssueSchema },
      { name: Order.name, schema: OrderSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: User.name, schema: UserSchema },
      { name: RefundRequest.name, schema: RefundRequestSchema },
      { name: PrivateUploadIntent.name, schema: PrivateUploadIntentSchema },
    ]),
  ],
  controllers: [OrderIssuesController],
  providers: [
    OrderIssuesService,
    OrderIssuesPrivacyService,
    OrderIssuesAdminUserEventsListener,
    SupportCaseMailerService,
    SupportEmailSweepTask,
    PrivateUploadSweepTask,
  ],
  exports: [OrderIssuesService, OrderIssuesPrivacyService, SupportCaseMailerService],
})
export class OrderIssuesModule {}
