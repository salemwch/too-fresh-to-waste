/**
 * One preference check decides every send, against a real MongoDB
 * (`.claude/work/notification-preference-gate.md`).
 *
 * The legacy path (`NotificationService.sendNotification`, which the queue
 * processor and the admin routes reach) and the notification engine
 * (`preferenceBlockOf`, read over the same stored row the engine projects) are
 * driven from one table of stored switches, so they cannot drift. Stubbed: the
 * push, email and SMS providers, the template renderer and the Bull queue.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { EventEmitter2 } from '@nestjs/event-emitter';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import {
  preferenceBlockOf,
  PUSH_PREFERENCE_FIELDS,
  type PushPreferences,
} from '../engine/messages/favorite-back/favorite-back-recipient.check';
import { NotificationFailure } from '../notifications.constants';
import { NotificationSchema, type Notification } from '../schemas/notification.schema';
import {
  NotificationPreferenceSchema,
  type NotificationPreference,
} from '../schemas/notification-preference.schema';
import {
  NotificationTemplateSchema,
  type NotificationTemplate,
} from '../schemas/notification-template.schema';
import type { EmailNotificationService } from '../services/email-notification.service';
import { NotificationService } from '../services/notification.service';
import type { PushNotificationService } from '../services/push-notification.service';
import type { SmsNotificationService } from '../services/sms-notification.service';
import type { TemplateService } from '../services/template.service';
import {
  NotificationChannel,
  NotificationTrigger,
  NotificationType,
} from '../types/notification.types';

import type { Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();

const GRANTED = { favoriteBack: { status: 'granted', source: 'settings', textVersion: 'v1' } };

/**
 * Stored switches, and whether a favourite-back push may go. The engine row
 * adds the consent its own first check asks for; everything after consent is
 * the shared check, so both paths must give the same answer.
 */
const SWITCH_ROWS: ReadonlyArray<{
  name: string;
  stored: Record<string, unknown>;
  sends: boolean;
  engineBlock: 'push_disabled' | 'category_off' | null;
}> = [
  {
    name: 'master on, offers on',
    stored: { globalPushEnabled: true, channels: { offers: { push: true } } },
    sends: true,
    engineBlock: null,
  },
  {
    name: 'master on, offers never set',
    stored: { globalPushEnabled: true },
    sends: true,
    engineBlock: null,
  },
  {
    name: 'master off',
    stored: { globalPushEnabled: false, channels: { offers: { push: true } } },
    sends: false,
    engineBlock: 'push_disabled',
  },
  {
    name: 'master missing on a stored row',
    stored: { channels: { offers: { push: true } } },
    sends: false,
    engineBlock: 'push_disabled',
  },
  {
    name: 'master on, offers off',
    stored: { globalPushEnabled: true, channels: { offers: { push: false } } },
    sends: false,
    engineBlock: 'category_off',
  },
  {
    name: 'master on, offers malformed',
    stored: { globalPushEnabled: true, channels: { offers: { push: 'no' } } },
    sends: true,
    engineBlock: null,
  },
];

describe('one preference check for every send (real MongoDB)', () => {
  let connection: Connection;
  let preferencesModel: Model<NotificationPreference>;
  let notificationModel: Model<Notification>;
  let templateModel: Model<NotificationTemplate>;
  let notifications: NotificationService;
  const pushSend = jest.fn();
  const emailSend = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `send_preference_gate_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    preferencesModel = connection.model(
      'NotificationPreference',
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreference>;
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<Notification>;
    templateModel = connection.model(
      'NotificationTemplate',
      NotificationTemplateSchema,
    ) as unknown as Model<NotificationTemplate>;

    notifications = new NotificationService(
      notificationModel,
      preferencesModel,
      templateModel,
      { send: pushSend } as unknown as PushNotificationService,
      { send: emailSend } as unknown as EmailNotificationService,
      {} as SmsNotificationService,
      {
        render: (template: NotificationTemplate) => ({
          subject: template.subject,
          body: template.body,
        }),
      } as unknown as TemplateService,
      new EventEmitter2(),
      new SanitizationUtil(),
      { add: jest.fn() } as unknown as Queue,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    pushSend.mockReset().mockResolvedValue({ success: true });
    emailSend.mockReset().mockResolvedValue({ success: true });
    await Promise.all([
      preferencesModel.deleteMany({}),
      notificationModel.deleteMany({}),
      templateModel.deleteMany({}),
    ]);
  });

  /** A preference row written as stored documents are, without validation or defaults. */
  async function storedPreferences(fields: Record<string, unknown>): Promise<string> {
    const userId = new Types.ObjectId();
    await connection.collection('notification_preferences').insertOne({ userId, ...fields });
    return userId.toHexString();
  }

  const send = async (
    userId: string,
    trigger: NotificationTrigger,
    type: 'push' | 'email' = 'push',
  ) => {
    const result = await notifications.sendNotification({
      type,
      trigger,
      target: { userId },
      payload: { title: 'Title', body: 'Body' },
    });
    return result;
  };

  describe.each(SWITCH_ROWS)('$name', ({ stored, sends, engineBlock }) => {
    it(`the legacy path ${sends ? 'sends' : 'blocks'} the push`, async () => {
      const userId = await storedPreferences(stored);

      const result = await send(userId, NotificationTrigger.FAVORITE_BACK);

      if (sends) {
        expect(result.success).toBe(true);
        expect(pushSend).toHaveBeenCalledTimes(1);
      } else {
        // The same kind of refusal on both paths: master off vs category off.
        expect(result.error).toBe(
          engineBlock === 'category_off'
            ? NotificationFailure.BLOCKED_BY_CATEGORY
            : NotificationFailure.BLOCKED_BY_PREFERENCES,
        );
        expect(pushSend).not.toHaveBeenCalled();
        expect(await notificationModel.countDocuments({})).toBe(0);
      }
    });

    it(`the engine ${engineBlock === null ? 'sends' : `stops at ${engineBlock}`}`, async () => {
      const userId = await storedPreferences({ ...stored, consents: GRANTED });
      const prefs = await preferencesModel
        .findOne({ userId: new Types.ObjectId(userId) })
        .select(PUSH_PREFERENCE_FIELDS)
        .lean<PushPreferences>()
        .exec();

      expect(preferenceBlockOf(prefs)).toBe(engineBlock);
      expect(engineBlock === null).toBe(sends);
    });
  });

  describe('driver jobs', () => {
    it('a driver who turned offers off still gets a job alert, filed under driver jobs', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: true,
        channels: { offers: { push: false, email: false, sms: false } },
      });

      const result = await send(userId, NotificationTrigger.DRIVER_NEW_ORDER_NEARBY);

      expect(result.success).toBe(true);
      expect(pushSend).toHaveBeenCalledTimes(1);
      const record = await notificationModel.findOne({}).lean().exec();
      expect(record?.channel).toBe(NotificationChannel.DRIVER_JOBS);
    });

    it('a driver who turned job alerts off gets none', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: true,
        channels: { driver_jobs: { push: false, email: false, sms: false } },
      });

      const result = await send(userId, NotificationTrigger.DRIVER_NEW_ORDER_NEARBY);

      expect(result.error).toBe(NotificationFailure.BLOCKED_BY_CATEGORY);
      expect(pushSend).not.toHaveBeenCalled();
    });
  });

  describe('account notices', () => {
    it('master push off: no push for a suspension, and its email still goes', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: false,
        globalEmailEnabled: false,
      });

      const push = await send(userId, NotificationTrigger.USER_STATUS_SUSPENDED);
      const email = await send(userId, NotificationTrigger.USER_STATUS_SUSPENDED, 'email');

      expect(push.error).toBe(NotificationFailure.BLOCKED_BY_PREFERENCES);
      expect(pushSend).not.toHaveBeenCalled();
      expect(email.success).toBe(true);
      expect(emailSend).toHaveBeenCalledTimes(1);
    });

    it('master push on: a security alert is pushed though its category is off', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: true,
        channels: { security: { push: false, email: false, sms: false } },
      });

      const result = await send(userId, NotificationTrigger.SECURITY_ALERT);

      expect(result.success).toBe(true);
      expect(pushSend).toHaveBeenCalledTimes(1);
    });
  });

  describe('category switches apply to email too', () => {
    it('an order email is kept from a user who turned order emails off', async () => {
      const userId = await storedPreferences({
        globalEmailEnabled: true,
        channels: { order_updates: { push: true, email: false, sms: false } },
      });

      const result = await send(userId, NotificationTrigger.ORDER_CONFIRMED, 'email');

      expect(result.error).toBe(NotificationFailure.BLOCKED_BY_CATEGORY);
      expect(emailSend).not.toHaveBeenCalled();
    });
  });

  describe('a person with no preference row', () => {
    it('reads the defaults, sends, and writes no row', async () => {
      const userId = new Types.ObjectId().toHexString();

      const result = await send(userId, NotificationTrigger.ORDER_CONFIRMED);

      expect(result.success).toBe(true);
      expect(await preferencesModel.countDocuments({})).toBe(0);
    });
  });

  it('an unknown trigger is refused before anything is read or stored', async () => {
    const userId = await storedPreferences({ globalPushEnabled: true });

    const result = await send(userId, 'not_a_trigger' as NotificationTrigger);

    expect(result.error).toBe(NotificationFailure.UNKNOWN_TRIGGER);
    expect(pushSend).not.toHaveBeenCalled();
    expect(await notificationModel.countDocuments({})).toBe(0);
  });

  // Owner, 2026-11-22: a send reaches one person (through that person's
  // switches) or a literal staff address; anything else would check nobody.
  describe('a target that names no single person', () => {
    it.each([
      ['several ids not split first', { userIds: [new Types.ObjectId().toHexString()] }],
      ['an establishment alone', { establishmentId: new Types.ObjectId().toHexString() }],
      ['nothing', {}],
    ])('%s is refused (INVALID_TARGET), and nothing is sent or stored', async (_name, target) => {
      const result = await notifications.sendNotification({
        type: 'push',
        trigger: NotificationTrigger.ADMIN_BROADCAST,
        target,
        payload: { title: 'Title', body: 'Body' },
      });

      expect(result.error).toBe(NotificationFailure.INVALID_TARGET);
      expect(pushSend).not.toHaveBeenCalled();
      expect(await notificationModel.countDocuments({})).toBe(0);
    });
  });

  it.each(['push', 'in_app', 'sms'] as const)(
    'a %s send with only an address is refused (INVALID_TARGET): only email goes to a literal address',
    async type => {
      const result = await notifications.sendNotification({
        type,
        trigger: NotificationTrigger.ADMIN_BROADCAST,
        target: { email: 'staff@toofreshtowaste.com' },
        payload: { title: 'Title', body: 'Body' },
      });

      expect(result.error).toBe(NotificationFailure.INVALID_TARGET);
      expect(await notificationModel.countDocuments({})).toBe(0);
    },
  );

  describe('the admin trigger route (sendTriggeredNotification)', () => {
    beforeEach(async () => {
      await templateModel.create({
        name: 'leaderboard-dethroned-push',
        trigger: NotificationTrigger.LEADERBOARD_DETHRONED,
        type: NotificationType.PUSH,
        subject: 'Dethroned',
        body: 'Someone passed you.',
        version: '1',
      });
    });

    it('goes through the same check: master push off sends nothing', async () => {
      const userId = await storedPreferences({ globalPushEnabled: false });

      const results = await notifications.sendTriggeredNotification(
        NotificationTrigger.LEADERBOARD_DETHRONED,
        { userId },
      );

      expect(results).toEqual([
        { success: false, error: NotificationFailure.BLOCKED_BY_PREFERENCES },
      ]);
      expect(pushSend).not.toHaveBeenCalled();
    });

    it('goes through the same check: the leaderboard category off sends nothing', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: true,
        channels: { leaderboard: { push: false, email: true, sms: false } },
      });

      const results = await notifications.sendTriggeredNotification(
        NotificationTrigger.LEADERBOARD_DETHRONED,
        { userId },
      );

      expect(results[0]?.error).toBe(NotificationFailure.BLOCKED_BY_CATEGORY);
      expect(pushSend).not.toHaveBeenCalled();
    });

    it('an override naming several people sends to each through their own switches', async () => {
      const off = await storedPreferences({ globalPushEnabled: false });
      const on = await storedPreferences({ globalPushEnabled: true });

      const results = await notifications.sendTriggeredNotification(
        NotificationTrigger.LEADERBOARD_DETHRONED,
        {},
        { target: { userIds: [off, on] } },
      );

      expect(results.map(result => result.error ?? 'sent')).toEqual([
        NotificationFailure.BLOCKED_BY_PREFERENCES,
        'sent',
      ]);
      expect(pushSend).toHaveBeenCalledTimes(1);
    });

    it('sends when the switches allow it', async () => {
      const userId = await storedPreferences({ globalPushEnabled: true });

      const results = await notifications.sendTriggeredNotification(
        NotificationTrigger.LEADERBOARD_DETHRONED,
        { userId },
      );

      expect(results[0]?.success).toBe(true);
      expect(pushSend).toHaveBeenCalledTimes(1);
    });

    it('an override cannot file or check the templates under another trigger', async () => {
      const userId = await storedPreferences({
        globalPushEnabled: true,
        channels: { leaderboard: { push: false, email: true, sms: false } },
      });

      const results = await notifications.sendTriggeredNotification(
        NotificationTrigger.LEADERBOARD_DETHRONED,
        { userId },
        { trigger: NotificationTrigger.ORDER_CONFIRMED },
      );

      expect(results[0]?.error).toBe(NotificationFailure.BLOCKED_BY_CATEGORY);
      expect(pushSend).not.toHaveBeenCalled();
    });
  });
});
