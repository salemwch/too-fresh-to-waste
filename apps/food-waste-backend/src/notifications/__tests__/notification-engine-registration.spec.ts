/**
 * The engine's registration chain (registration-chains.md): a processor, a
 * sweep or a service left out of NotificationsModule compiles and passes its
 * own specs, and then never runs: a planned push stays planned for ever, and
 * plan 1C's planner cannot inject what is not exported. Read from module and
 * decorator metadata. What each piece does is
 * send-state-machine.integration.spec.ts.
 */
import { BULL_MODULE_QUEUE, BULL_MODULE_QUEUE_PROCESS } from '@nestjs/bull/dist/bull.constants';
import { MODULE_METADATA } from '@nestjs/common/constants';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { FAVORITE_REMOVED_EVENT } from '../../common/events/favorite.events';
import {
  ORDER_COMPLETED_EVENT,
  ORDER_CREATED_EVENT,
  ORDER_REFUNDED_EVENT,
} from '../../common/events/order.events';
import { NotificationConsentController } from '../controllers/notification-consent.controller';
import { NotificationEngineAdminController } from '../controllers/notification-engine-admin.controller';
import { NotificationOpenController } from '../controllers/notification-open.controller';
import { ComebackEpisodes } from '../engine/messages/favorite-back/episodes/comeback-episodes';
import { FavoriteBackComebackTask } from '../engine/messages/favorite-back/episodes/favorite-back-comeback.task';
import { WavePlanner } from '../engine/messages/favorite-back/episodes/wave-planner';
import { FavoriteBackFactsLoader } from '../engine/messages/favorite-back/favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from '../engine/messages/favorite-back/favorite-back-recipient.check';
import { EngineMessageHandlers } from '../engine/messages/engine-message-handlers';
import { PriceReducedFactsLoader } from '../engine/messages/price-reduced/price-reduced-facts.loader';
import { PriceReducedNoticeService } from '../engine/messages/price-reduced/price-reduced-notice.service';
import { PriceReducedRecipientCheck } from '../engine/messages/price-reduced/price-reduced-recipient.check';
import { NotificationEngineSweepTask } from '../engine/notification-engine-sweep.task';
import { NotificationEngineProcessor } from '../engine/notification-engine.processor';
import { NotificationEngine } from '../engine/notification-engine.service';
import { PromotionalCapService } from '../engine/promotional-cap.service';
import { EngineSettingsService } from '../engine/settings/engine-settings.service';
import {
  ENGINE_SEND_JOB,
  type EngineSendJob,
  NOTIFICATION_QUEUE,
} from '../notifications.constants';
import { NotificationsModule } from '../notifications.module';
import { NotificationStatsService } from '../outcomes/notification-stats.service';
import {
  CONSENT_REVOKED_EVENT,
  OS_DENIED_EVENT,
  PUSH_DISABLED_EVENT,
} from '../outcomes/outcome-events';
import { OutcomeRecorder } from '../outcomes/outcome-recorder';
import { OutcomeListener } from '../outcomes/outcome.listener';
import { PaidCompletionCheck } from '../outcomes/paid-completion.check';
import { NotificationConsentService } from '../services/notification-consent.service';

import type { Job } from 'bull';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('notification engine registration', () => {
  it.each([
    ['the consent service', NotificationConsentService],
    ['the facts loader', FavoriteBackFactsLoader],
    ['the recipient check', FavoriteBackRecipientCheck],
    ['the price-reduced facts loader', PriceReducedFactsLoader],
    ['the price-reduced recipient check', PriceReducedRecipientCheck],
    ['the price-reduced planner', PriceReducedNoticeService],
    ['the message handlers the engine picks by type', EngineMessageHandlers],
    ['the settings service', EngineSettingsService],
    ['the daily cap', PromotionalCapService],
    ['the engine', NotificationEngine],
    ['the send job processor', NotificationEngineProcessor],
    ['the catch-up sweep', NotificationEngineSweepTask],
    ['the comeback episodes (plan 1C)', ComebackEpisodes],
    ['the wave planner (plan 1C)', WavePlanner],
    ['the one-minute comeback task (plan 1C)', FavoriteBackComebackTask],
    ['the outcome recorder (plan 1C)', OutcomeRecorder],
    ['the outcome listener (plan 1C)', OutcomeListener],
    [
      'the completed-and-paid check of a successful purchase (owner ruling R2)',
      PaidCompletionCheck,
    ],
    ['the daily outcome stats (plan 1C)', NotificationStatsService],
  ])('NotificationsModule provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, NotificationsModule)).toContain(provider);
  });

  it.each([
    ['the engine (plan 1C plans its waves through it)', NotificationEngine],
    ['the settings (plan 1C reads the wave settings)', EngineSettingsService],
    ['the consent service (plan 1C reads consent changes)', NotificationConsentService],
    ['the price-reduced planner (the dynamic-pricing sweep calls it)', PriceReducedNoticeService],
  ])('NotificationsModule exports %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.EXPORTS, NotificationsModule)).toContain(provider);
  });

  it('serves the consent routes and the admin engine routes', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS, NotificationsModule)).toEqual(
      expect.arrayContaining([
        NotificationConsentController,
        NotificationEngineAdminController,
        NotificationOpenController,
      ]),
    );
  });

  it("takes the engine send job on the notifications queue, at Bull's default concurrency of 1", () => {
    expect(Reflect.getMetadata(BULL_MODULE_QUEUE, NotificationEngineProcessor)).toMatchObject({
      name: NOTIFICATION_QUEUE,
    });
    expect(
      Reflect.getMetadata(BULL_MODULE_QUEUE_PROCESS, NotificationEngineProcessor.prototype.handle),
    ).toEqual({ name: ENGINE_SEND_JOB });
  });

  it('runs the sweep on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, NotificationEngineSweepTask.prototype.handleSweep),
    ).toMatchObject({ cronTime: CronSchedule.NOTIFICATION_ENGINE_SWEEP });
  });

  it('runs the comeback task on its own cron slot', () => {
    expect(
      Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, FavoriteBackComebackTask.prototype.handleTick),
    ).toMatchObject({ cronTime: CronSchedule.FAVORITE_BACK_COMEBACKS });
  });

  it.each([
    [ORDER_CREATED_EVENT, 'onOrderCreated'],
    [ORDER_COMPLETED_EVENT, 'onOrderCompleted'],
    [ORDER_REFUNDED_EVENT, 'onOrderRefunded'],
    [FAVORITE_REMOVED_EVENT, 'onFavoriteRemoved'],
    [CONSENT_REVOKED_EVENT, 'onConsentRevoked'],
    [PUSH_DISABLED_EVENT, 'onPushDisabled'],
    [OS_DENIED_EVENT, 'onOsDenied'],
  ] as const)('the outcome listener hears %s', (event, method) => {
    expect(Reflect.getMetadata(EVENT_LISTENER_METADATA, OutcomeListener.prototype[method])).toEqual(
      [expect.objectContaining({ event })],
    );
  });
});

describe('NotificationEngineProcessor', () => {
  it('hands the send id of the job to the engine', async () => {
    const engine = { process: jest.fn().mockResolvedValue({ status: 'not_claimed' }) };
    const processor = new NotificationEngineProcessor(engine as unknown as NotificationEngine);

    await processor.handle({ data: { sendId: '64b7f0c2a1b2c3d4e5f60718' } } as Job<EngineSendJob>);

    expect(engine.process).toHaveBeenCalledWith('64b7f0c2a1b2c3d4e5f60718');
  });

  it('lets a failure reject the job: one attempt, and the row stays for the sweep', async () => {
    const engine = { process: jest.fn().mockRejectedValue(new Error('mongo unavailable')) };
    const processor = new NotificationEngineProcessor(engine as unknown as NotificationEngine);

    await expect(
      processor.handle({ data: { sendId: '64b7f0c2a1b2c3d4e5f60718' } } as Job<EngineSendJob>),
    ).rejects.toThrow('mongo unavailable');
  });
});
