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
import { SCHEDULE_CRON_OPTIONS } from '@nestjs/schedule/dist/schedule.constants';

import { CronSchedule } from '../../common/constants/cron-schedule.constant';
import { NotificationConsentController } from '../controllers/notification-consent.controller';
import { NotificationEngineAdminController } from '../controllers/notification-engine-admin.controller';
import { ComebackEpisodes } from '../engine/messages/favorite-back/episodes/comeback-episodes';
import { WavePlanner } from '../engine/messages/favorite-back/episodes/wave-planner';
import { FavoriteBackFactsLoader } from '../engine/messages/favorite-back/favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from '../engine/messages/favorite-back/favorite-back-recipient.check';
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
import { NotificationConsentService } from '../services/notification-consent.service';

import type { Job } from 'bull';

const metadata = (key: string, target: object): unknown[] =>
  (Reflect.getMetadata(key, target) as unknown[] | undefined) ?? [];

describe('notification engine registration', () => {
  it.each([
    ['the consent service', NotificationConsentService],
    ['the facts loader', FavoriteBackFactsLoader],
    ['the recipient check', FavoriteBackRecipientCheck],
    ['the settings service', EngineSettingsService],
    ['the daily cap', PromotionalCapService],
    ['the engine', NotificationEngine],
    ['the send job processor', NotificationEngineProcessor],
    ['the catch-up sweep', NotificationEngineSweepTask],
    ['the comeback episodes (plan 1C)', ComebackEpisodes],
    ['the wave planner (plan 1C)', WavePlanner],
  ])('NotificationsModule provides %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.PROVIDERS, NotificationsModule)).toContain(provider);
  });

  it.each([
    ['the engine (plan 1C plans its waves through it)', NotificationEngine],
    ['the settings (plan 1C reads the wave settings)', EngineSettingsService],
    ['the consent service (plan 1C reads consent changes)', NotificationConsentService],
  ])('NotificationsModule exports %s', (_label, provider) => {
    expect(metadata(MODULE_METADATA.EXPORTS, NotificationsModule)).toContain(provider);
  });

  it('serves the consent routes and the admin engine routes', () => {
    expect(metadata(MODULE_METADATA.CONTROLLERS, NotificationsModule)).toEqual(
      expect.arrayContaining([NotificationConsentController, NotificationEngineAdminController]),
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
