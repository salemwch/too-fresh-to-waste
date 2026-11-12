import { BullModule } from '@nestjs/bull';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { MongooseModule } from '@nestjs/mongoose';
import { CommonModule } from '../common/common.module';

import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { NotificationsModule } from '../notifications/notifications.module';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { PaymentModule } from '../payments/payments.module';
import { Payment, PaymentSchema } from '../payments/schemas/payment.schema';
import { User, UserSchema } from '../users/schemas/user.schema';
import { DriverCashAdminController } from './driver-cash-admin.controller';
import { DriverReportsAdminController } from './driver-reports-admin.controller';
import { DriversController } from './drivers.controller';
import { DriversService } from './drivers.service';
import { DeliveryOrderListener } from './listeners/delivery-order.listener';
import { DELIVERY_TIMEOUT_QUEUE } from './processors/delivery-timeout.constants';
import { DeliveryTimeoutProcessor } from './processors/delivery-timeout.processor';
import { DeliveryTimeoutSweepTask } from './tasks/delivery-timeout-sweep.task';
import {
  DriverCashHandover,
  DriverCashHandoverSchema,
} from './schemas/driver-cash-handover.schema';
import {
  DriverDeliveryCash,
  DriverDeliveryCashSchema,
} from './schemas/driver-delivery-cash.schema';
import {
  DriverFloatMovement,
  DriverFloatMovementSchema,
} from './schemas/driver-float-movement.schema';
import { DriverProfile, DriverProfileSchema } from './schemas/driver-profile.schema';
import { DriverReport, DriverReportSchema } from './schemas/driver-report.schema';
import { DriverTrailPoint, DriverTrailPointSchema } from './schemas/driver-trail-point.schema';
import { DriverCashService } from './services/driver-cash.service';
import { DriverNotificationsService } from './services/driver-notifications.service';
import { DriverReportsService } from './services/driver-reports.service';
import { DriverTrailService } from './services/driver-trail.service';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: DriverProfile.name, schema: DriverProfileSchema },
      { name: DriverDeliveryCash.name, schema: DriverDeliveryCashSchema },
      { name: DriverCashHandover.name, schema: DriverCashHandoverSchema },
      { name: DriverFloatMovement.name, schema: DriverFloatMovementSchema },
      { name: Payment.name, schema: PaymentSchema },
      { name: DriverReport.name, schema: DriverReportSchema },
      { name: DriverTrailPoint.name, schema: DriverTrailPointSchema },
      // Read only: names and phones on the admin report view.
      { name: User.name, schema: UserSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
    ]),
    // CommissionService: the delivery commission is decided at merchant pickup,
    // and estimated read-only for the driver before he accepts.
    PaymentModule,
    // EventBusService: a delivered order emits order.completed.
    CommonModule,
    BullModule.registerQueue({
      name: DELIVERY_TIMEOUT_QUEUE,
      /*
       * Bounded for the same reason as pickup-reminders: Bull keeps completed
       * jobs forever by default, and this queue gets a job per delivery.
       * Only already-run jobs are trimmed — a pending timeout still fires.
       *
       * `attempts: 3` matters here: this job unassigns a stale driver and
       * writes the audit entry that distinguishes an automatic unassignment
       * from a manual one. Losing it to a transient DB blip would leave an
       * order assigned to a driver who has gone quiet.
       */
      defaultJobOptions: {
        removeOnComplete: 100,
        removeOnFail: 50,
        attempts: 3,
        backoff: { type: 'exponential', delay: 2000 },
      },
    }),
    NotificationsModule,
    ConfigModule,
  ],
  controllers: [DriversController, DriverCashAdminController, DriverReportsAdminController],
  providers: [
    DriversService,
    DriverCashService,
    DriverNotificationsService,
    DriverReportsService,
    DriverTrailService,
    DeliveryOrderListener,
    DeliveryTimeoutProcessor,
    DeliveryTimeoutSweepTask,
  ],
  // DriversService is exported so the admin fleet dashboard can reuse the
  // earnings roll-up rather than re-deriving it and risking a different number
  // from the one the driver sees in their own app.
  exports: [MongooseModule, DriversService, DriverCashService],
})
export class DriversModule {}
