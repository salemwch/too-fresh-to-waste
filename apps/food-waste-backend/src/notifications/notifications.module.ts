import { BullModule } from '@nestjs/bull';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { MongooseModule } from '@nestjs/mongoose';

import { CommonModule } from '../common/common.module';
import { Establishment, EstablishmentSchema } from '../establishments/schemas/establishment.schema';
import { Favorite, FavoriteSchema } from '../favorites/schemas/favorite.schema';
import { Offer, OfferSchema } from '../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../orders/schemas/order.schema';
import { User, UserSchema } from '../users/schemas/user.schema';

import { EngineSettingsService } from './engine/settings/engine-settings.service';
import { ComebackEpisodes } from './engine/messages/favorite-back/episodes/comeback-episodes';
import { FavoriteBackComebackTask } from './engine/messages/favorite-back/episodes/favorite-back-comeback.task';
import { WavePlanner } from './engine/messages/favorite-back/episodes/wave-planner';
import { FavoriteBackFactsLoader } from './engine/messages/favorite-back/favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from './engine/messages/favorite-back/favorite-back-recipient.check';
import { EngineMessageHandlers } from './engine/messages/engine-message-handlers';
import { PriceReducedFactsLoader } from './engine/messages/price-reduced/price-reduced-facts.loader';
import { PriceReducedNoticeService } from './engine/messages/price-reduced/price-reduced-notice.service';
import { PriceReducedRecipientCheck } from './engine/messages/price-reduced/price-reduced-recipient.check';
import { NotificationEngineSweepTask } from './engine/notification-engine-sweep.task';
import { NotificationEngineProcessor } from './engine/notification-engine.processor';
import { NotificationEngine } from './engine/notification-engine.service';
import { PromotionalCapService } from './engine/promotional-cap.service';

import { NOTIFICATION_JOB_OPTIONS, NOTIFICATION_QUEUE } from './notifications.constants';
import { NotificationStatsService } from './outcomes/notification-stats.service';
import { OutcomeRecorder } from './outcomes/outcome-recorder';
import { OutcomeListener } from './outcomes/outcome.listener';
import { PaidCompletionCheck } from './outcomes/paid-completion.check';
import { NotificationProcessor } from './processors/notification.processor';

import { NotificationEngineAdminController } from './controllers/notification-engine-admin.controller';
import { NotificationConsentController } from './controllers/notification-consent.controller';
import { NotificationOpenController } from './controllers/notification-open.controller';
import { NotificationsController } from './controllers/notifications.controller';
import { AdminUserEventsListener } from './listeners/admin-user-events.listener';
import { TrialExpiryListener } from './listeners/trial-expiry.listener';
import {
  NotificationEngineSettings,
  NotificationEngineSettingsSchema,
} from './schemas/notification-engine-settings.schema';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
} from './schemas/notification-preference.schema';
import {
  NotificationEngineState,
  NotificationEngineStateSchema,
} from './schemas/notification-engine-state.schema';
import { NotificationSend, NotificationSendSchema } from './schemas/notification-send.schema';
import { NotificationStat, NotificationStatSchema } from './schemas/notification-stat.schema';
import { ComebackEpisode, ComebackEpisodeSchema } from './schemas/offer-comeback.schema';
import {
  NotificationTemplate,
  NotificationTemplateSchema,
} from './schemas/notification-template.schema';
import { Notification, NotificationSchema } from './schemas/notification.schema';
import { OptOutAudit, OptOutAuditSchema } from './schemas/opt-out-audit.schema';
import { OptOutRecord, OptOutRecordSchema } from './schemas/opt-out-record.schema';
import { EmailNotificationService } from './services/email-notification.service';
import { NotificationConsentService } from './services/notification-consent.service';
import { NotificationAnalyticsService } from './services/notification-analytics.service';
import { NotificationPreferencesService } from './services/notification-preferences.service';
import { NotificationService } from './services/notification.service';
import { OptOutManagerService } from './services/opt-out-manager.service';
import { PhoneValidatorService } from './services/phone-validator.service';
import { PushNotificationService } from './services/push-notification.service';
import { SmsNotificationService } from './services/sms-notification.service';
import { TemplateService } from './services/template.service';

@Module({
  imports: [
    ConfigModule,
    EventEmitterModule,
    CommonModule,
    BullModule.registerQueue({
      name: NOTIFICATION_QUEUE,
      defaultJobOptions: NOTIFICATION_JOB_OPTIONS,
    }),
    MongooseModule.forFeature([
      { name: Notification.name, schema: NotificationSchema },
      { name: NotificationPreference.name, schema: NotificationPreferenceSchema },
      { name: NotificationTemplate.name, schema: NotificationTemplateSchema },
      { name: NotificationEngineSettings.name, schema: NotificationEngineSettingsSchema },
      { name: NotificationSend.name, schema: NotificationSendSchema },
      { name: ComebackEpisode.name, schema: ComebackEpisodeSchema },
      { name: NotificationEngineState.name, schema: NotificationEngineStateSchema },
      { name: NotificationStat.name, schema: NotificationStatSchema },
      { name: OptOutRecord.name, schema: OptOutRecordSchema },
      { name: OptOutAudit.name, schema: OptOutAuditSchema },
      { name: User.name, schema: UserSchema },
      { name: Offer.name, schema: OfferSchema },
      { name: Establishment.name, schema: EstablishmentSchema },
      { name: Favorite.name, schema: FavoriteSchema },
      { name: Order.name, schema: OrderSchema },
    ]),
  ],
  controllers: [
    NotificationsController,
    NotificationConsentController,
    NotificationEngineAdminController,
    NotificationOpenController,
  ],
  providers: [
    NotificationService,
    NotificationPreferencesService,
    NotificationConsentService,
    PushNotificationService,
    EmailNotificationService,
    SmsNotificationService,
    TemplateService,
    NotificationAnalyticsService,
    PhoneValidatorService,
    OptOutManagerService,
    TrialExpiryListener,
    AdminUserEventsListener,
    NotificationProcessor,
    // The engine and its parts. The admin controller reads the facts loader and the
    // settings; EngineSettingsService and NotificationEngine are exported (plan 1C).
    FavoriteBackFactsLoader,
    FavoriteBackRecipientCheck,
    // Price reduced (dynamic pricing): its checks, and the planner the pricing sweep calls.
    PriceReducedFactsLoader,
    PriceReducedRecipientCheck,
    PriceReducedNoticeService,
    // One handler per message type, picked by the engine from each row's type.
    EngineMessageHandlers,
    EngineSettingsService,
    PromotionalCapService,
    NotificationEngine,
    NotificationEngineProcessor,
    NotificationEngineSweepTask,
    // Plan 1C: comeback stamps become episodes, and due episodes plan their waves.
    ComebackEpisodes,
    WavePlanner,
    FavoriteBackComebackTask,
    // Plan 1C: what each sent push led to, and the daily counters.
    OutcomeRecorder,
    OutcomeListener,
    PaidCompletionCheck,
    NotificationStatsService,
  ],
  exports: [
    NotificationService,
    NotificationPreferencesService,
    NotificationConsentService,
    PushNotificationService,
    EmailNotificationService,
    SmsNotificationService,
    TemplateService,
    NotificationAnalyticsService,
    PhoneValidatorService,
    OptOutManagerService,
    // The wave planner (plan 1C) reads the engine settings through it.
    EngineSettingsService,
    // The wave planner (plan 1C) plans sends through it.
    NotificationEngine,
    // The dynamic-pricing sweep plans the "price reduced" notice through it.
    PriceReducedNoticeService,
    MongooseModule,
    // The notifications queue, for the jobs other modules queue on it (the
    // owed new-review email, the season winner push): one queue, one set of
    // Redis connections, not a second registration per module.
    BullModule,
  ],
})
export class NotificationsModule {}
