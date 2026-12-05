/**
 * Notification emails reach the real recipient, against a real MongoDB.
 *
 * EmailNotificationService used to address every email to
 * `user_<id>@example.com`; several triggers were not NotificationTrigger
 * values, so their record failed the schema enum and nothing was sent; the
 * establishment owner was never populated; and broadcasts selected users on a
 * field the schema does not have. These cases drive the real
 * NotificationService, EmailNotificationService, NotificationProcessor and
 * TrialExpiryListener over real models. Stubbed: the Resend HTTP client, the
 * push and SMS providers, the template service, the Bull queue (jobs are
 * captured and run through the real processor), and the admin services' audit,
 * event bus and unrelated collaborators.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { UserRole, UserStatus } from '@foodwaste/shared';

import { defaultBagListingStub } from '../../../test/helpers/default-bag-listing-stub';
import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { storePageRevalidationStub } from '../../../test/helpers/store-page-revalidation-stub';
import type { AdminAuditService } from '../../admin/services/admin-audit.service';
import type {
  ApproveEstablishmentDto,
  ExtendTrialDto,
  UpdateEstablishmentStatusDto,
} from '../../admin/dto/establishment-management.dto';
import type { UpdateUserStatusDto } from '../../admin/dto/user-management.dto';
import { EstablishmentManagementService } from '../../admin/services/establishment-management.service';
import { NotificationManagementService } from '../../admin/services/notification-management.service';
import { UserManagementService } from '../../admin/services/user-management.service';
import type { CacheService } from '../../common/services/cache.service';
import type { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import type { RegexSecurityUtil } from '../../common/utils/regex-security.util';
import {
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { OfferSchema, type OfferDocument } from '../../offers/schemas/offer.schema';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { UsersService } from '../../users/user.service';
import { UserSchema, type User, type UserDocument } from '../../users/schemas/user.schema';
import { NotificationSchema, type Notification } from '../schemas/notification.schema';
import {
  NotificationPreferenceSchema,
  type NotificationPreference,
} from '../schemas/notification-preference.schema';
import {
  NotificationTemplateSchema,
  type NotificationTemplate,
} from '../schemas/notification-template.schema';
import {
  EstablishmentSubscriptionExpiredEvent,
  EstablishmentTrialExpiredEvent,
  EstablishmentTrialExpiringSoonEvent,
  type EstablishmentTrialExtendedEvent,
  STORE_PLAN_EVENTS,
} from '../../common/events/admin-establishment.events';
import { formatNoticeDate } from '../i18n/notification-copy';
import { TrialExpiryListener } from '../listeners/trial-expiry.listener';
import { NotificationFailure } from '../notifications.constants';
import { NotificationProcessor } from '../processors/notification.processor';
import { EmailNotificationService } from '../services/email-notification.service';
import { NotificationService } from '../services/notification.service';
import type { PushNotificationService } from '../services/push-notification.service';
import type { SmsNotificationService } from '../services/sms-notification.service';
import type { TemplateService } from '../services/template.service';
import { NotificationTrigger } from '../types/notification.types';

import type { AxiosInstance } from 'axios';
import type { Job, Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();
const DAY = 24 * 60 * 60 * 1000;
const ADMIN_ID = new Types.ObjectId().toString();
const ADMIN_EMAIL = 'ops@toofreshtowaste.com';

const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
};

describe('notification emails reach the real recipient (real MongoDB)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let notificationModel: Model<Notification>;
  let establishmentModel: Model<EstablishmentDocument>;
  let notifications: NotificationService;
  let establishments: EstablishmentManagementService;
  let users: UserManagementService;
  let broadcasts: NotificationManagementService;
  let email: EmailNotificationService;
  let processor: NotificationProcessor;
  let trialExpiry: TrialExpiryListener;
  let preferencesModel: Model<NotificationPreference>;
  /** Jobs the real code queued; run through the real processor in the test. */
  const queueAdd = jest.fn();
  /**
   * Stands in for the Resend HTTP client. Assigned, not spied: the shared Jest
   * config has restoreMocks, which would put the real axios post back before
   * each test and send real requests.
   */
  const resendPost = jest.fn();
  const pushSend = jest.fn();
  /** What the admin services published; the trial extension's event is handed to its listener. */
  const eventBusEmit = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `email_recipient_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<Notification>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    preferencesModel = connection.model(
      'NotificationPreference',
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreference>;
    const templateModel = connection.model(
      'NotificationTemplate',
      NotificationTemplateSchema,
    ) as unknown as Model<NotificationTemplate>;
    const orderModel = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const offerModel = connection.model('Offer', OfferSchema) as unknown as Model<OfferDocument>;

    const config = {
      get: (key: string, fallback?: unknown) => CONFIG[key] ?? fallback,
    } as unknown as ConfigService;

    email = new EmailNotificationService(preferencesModel, config, userModel);
    (email as unknown as { resendClient: Pick<AxiosInstance, 'post'> }).resendClient = {
      post: resendPost,
    } as unknown as AxiosInstance;

    notifications = new NotificationService(
      notificationModel,
      preferencesModel,
      templateModel,
      { send: pushSend } as unknown as PushNotificationService,
      email,
      {} as SmsNotificationService,
      {} as TemplateService,
      new EventEmitter2(),
      new SanitizationUtil(),
      { add: queueAdd } as unknown as Queue,
    );
    processor = new NotificationProcessor(notifications);
    trialExpiry = new TrialExpiryListener(notifications, userModel);

    const audit = { logEstablishmentAction: jest.fn(), logUserAction: jest.fn() };
    const eventBus = { emit: eventBusEmit } as unknown as EventBusService;

    establishments = new EstablishmentManagementService(
      establishmentModel,
      orderModel,
      offerModel,
      audit as unknown as AdminAuditService,
      eventBus,
      config,
      {} as RegexSecurityUtil,
      { del: jest.fn().mockResolvedValue(undefined) } as unknown as CacheService,
      {
        settleSafely: jest
          .fn()
          .mockResolvedValue({ offersWithdrawn: 0, cancelled: [], failed: [] }),
      } as never,
      storePageRevalidationStub(),
      defaultBagListingStub(),
      notifications,
    );
    users = new UserManagementService(
      userModel,
      orderModel,
      audit as unknown as AdminAuditService,
      eventBus,
      {} as UsersService,
      config,
      {} as RegexSecurityUtil,
      notifications,
    );
    broadcasts = new NotificationManagementService(
      notificationModel,
      userModel as unknown as Model<User>,
      notifications,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    resendPost.mockReset();
    resendPost.mockResolvedValue({ data: { id: 'msg_test' } });
    pushSend.mockReset();
    pushSend.mockResolvedValue({ success: true });
    queueAdd.mockReset();
    queueAdd.mockResolvedValue(undefined);
    await preferencesModel.deleteMany({});
    await Promise.all([
      userModel.deleteMany({}),
      notificationModel.deleteMany({}),
      establishmentModel.deleteMany({}),
    ]);
  });

  let seq = 0;
  /** A user written as stored documents are, without validation. */
  async function user(fields: Record<string, unknown> = {}): Promise<Types.ObjectId> {
    seq += 1;
    const { insertedId } = await connection.collection('users').insertOne({
      email: `user${seq}@lac.tn`,
      firstName: 'Amel',
      lastName: 'Ben Ali',
      role: UserRole.CONSUMER,
      status: UserStatus.ACTIVE,
      ...fields,
    });
    return insertedId;
  }

  async function establishment(
    status: EstablishmentStatus,
    ownerId: Types.ObjectId,
  ): Promise<string> {
    const doc = await establishmentModel.create({
      name: 'Boulangerie Lac',
      description: 'Bread and pastries',
      ownerId,
      type: EstablishmentType.BAKERY,
      status,
      isActive: status === EstablishmentStatus.ACTIVE,
      address: {
        street: '1 Rue du Lac',
        city: 'Tunis',
        postalCode: '1053',
        country: 'TN',
        coordinates: { type: 'Point', coordinates: [10.23, 36.84] },
      },
      phoneNumber: '+21622123456',
      email: 'lac@example.tn',
    });
    return doc._id.toString();
  }

  /** Every address Resend was asked to mail, in order. */
  const mailedTo = (): string[] =>
    resendPost.mock.calls.flatMap(([, body]) => (body as { to: string[] }).to);

  const sendEmail = async (target: { userId?: string; email?: string }) => {
    const result = await notifications.sendNotification({
      type: 'email',
      trigger: NotificationTrigger.SECURITY_ALERT,
      target,
      payload: { title: 'Account notice', body: 'Something changed on your account.' },
    });
    return result;
  };

  describe('the recipient', () => {
    it.each([UserStatus.ACTIVE, UserStatus.PENDING, UserStatus.SUSPENDED, UserStatus.BLOCKED])(
      'is the address on the account for a %s user',
      async status => {
        const id = await user({ email: 'amel@lac.tn', status });

        const result = await sendEmail({ userId: id.toString() });

        expect(result.success).toBe(true);
        expect(mailedTo()).toEqual(['amel@lac.tn']);
      },
    );

    it.each([UserStatus.DELETED, UserStatus.ANONYMIZED])(
      'is nobody for a %s account',
      async status => {
        const id = await user({ email: 'gone@lac.tn', status });

        const result = await sendEmail({ userId: id.toString() });

        expect(result.success).toBe(false);
        expect(resendPost).not.toHaveBeenCalled();
      },
    );

    it.each([
      ['an unknown user', () => new Types.ObjectId().toString()],
      ['a malformed user id', () => 'not-an-id'],
      ['a user with no email', async () => (await user({ email: undefined })).toString()],
      ['a user with an invalid email', async () => (await user({ email: 'nope' })).toString()],
    ])('is nobody for %s', async (_label, makeId) => {
      const result = await sendEmail({ userId: await makeId() });

      expect(result.success).toBe(false);
      expect(resendPost).not.toHaveBeenCalled();
    });

    it('never falls back to the placeholder address', async () => {
      const id = await user({ email: 'amel@lac.tn' });

      await sendEmail({ userId: id.toString() });

      expect(mailedTo().some(to => to.endsWith('@example.com'))).toBe(false);
    });

    it('is a literal address when one is given, and nobody when it is invalid', async () => {
      await sendEmail({ email: 'staff@toofreshtowaste.com' });
      await sendEmail({ email: 'not an address' });

      expect(mailedTo()).toEqual(['staff@toofreshtowaste.com']);
    });
  });

  describe('establishment owner emails', () => {
    it('emails the owner when an admin approves', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      const id = await establishment(EstablishmentStatus.PENDING, ownerId);

      await establishments.approveEstablishment(
        id,
        { approved: true, sendNotification: true } as ApproveEstablishmentDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('emails the owner when an admin rejects', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      const id = await establishment(EstablishmentStatus.PENDING, ownerId);

      await establishments.approveEstablishment(
        id,
        {
          approved: false,
          reason: 'Missing licence',
          sendNotification: true,
        } as ApproveEstablishmentDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('emails the owner on a status change, and records it as sent', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      const id = await establishment(EstablishmentStatus.ACTIVE, ownerId);

      await establishments.updateEstablishmentStatus(
        id,
        {
          status: EstablishmentStatus.SUSPENDED,
          reason: 'Hygiene inspection',
          sendNotification: true,
        } as UpdateEstablishmentStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(mailedTo()).toEqual(['owner@lac.tn']);
      // The record used to fail the trigger enum before anything was sent.
      const record = await notificationModel
        .findOne({ trigger: NotificationTrigger.ESTABLISHMENT_STATUS_CHANGED })
        .lean();
      expect(record?.status).toBe('sent');
    });

    it('emails the owner when a scheduled suspension ends', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      const id = await establishment(EstablishmentStatus.ACTIVE, ownerId);
      const until = new Date(Date.now() + DAY);
      await establishments.updateEstablishmentStatus(
        id,
        {
          status: EstablishmentStatus.SUSPENDED,
          reason: 'Hygiene inspection',
          sendNotification: false,
          reactivationDate: until,
        } as UpdateEstablishmentStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(await establishments.reactivateDueEstablishments(new Date(until.getTime() + 1))).toBe(
        1,
      );
      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('skips the email, and still applies the change, when the owner is gone', async () => {
      const id = await establishment(EstablishmentStatus.ACTIVE, new Types.ObjectId());

      await establishments.updateEstablishmentStatus(
        id,
        {
          status: EstablishmentStatus.SUSPENDED,
          reason: 'Hygiene inspection',
          sendNotification: true,
        } as UpdateEstablishmentStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(resendPost).not.toHaveBeenCalled();
      expect((await establishmentModel.findById(id).lean())?.status).toBe(
        EstablishmentStatus.SUSPENDED,
      );
    });

    /** The HTML of the one email Resend was asked to send. */
    const mailedHtml = (): string => {
      expect(resendPost).toHaveBeenCalledTimes(1);
      return (resendPost.mock.calls[0]?.[1] as { html: string }).html;
    };

    const ownerEmailActions: Array<
      [string, EstablishmentStatus, (id: string) => Promise<unknown>]
    > = [
      [
        'approval',
        EstablishmentStatus.PENDING,
        async id => {
          const result = await establishments.approveEstablishment(
            id,
            { approved: true, sendNotification: true } as ApproveEstablishmentDto,
            ADMIN_ID,
            ADMIN_EMAIL,
            '127.0.0.1',
            'jest',
          );
          return result;
        },
      ],
      [
        'rejection',
        EstablishmentStatus.PENDING,
        async id => {
          const result = await establishments.approveEstablishment(
            id,
            {
              approved: false,
              reason: 'Missing licence',
              sendNotification: true,
            } as ApproveEstablishmentDto,
            ADMIN_ID,
            ADMIN_EMAIL,
            '127.0.0.1',
            'jest',
          );
          return result;
        },
      ],
      [
        'status change',
        EstablishmentStatus.ACTIVE,
        async id => {
          const result = await establishments.updateEstablishmentStatus(
            id,
            {
              status: EstablishmentStatus.SUSPENDED,
              reason: 'Hygiene inspection',
              sendNotification: true,
            } as UpdateEstablishmentStatusDto,
            ADMIN_ID,
            ADMIN_EMAIL,
            '127.0.0.1',
            'jest',
          );
          return result;
        },
      ],
    ];

    it.each(ownerEmailActions)(
      'links the %s email to the web merchant dashboard',
      async (_label, status, act) => {
        // A trailing slash in the setting must not produce "//merchant".
        CONFIG['WEB_FRONTEND_URL'] = 'https://toofreshtowaste.com/';
        try {
          const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
          await act(await establishment(status, ownerId));

          // The web route is /[locale]/merchant/dashboard, in the owner's
          // language (English when none is stored); the old link went to
          // /establishment/dashboard on a domain we do not own, and never
          // reached the email at all.
          expect(mailedHtml()).toContain(
            'href="https://toofreshtowaste.com/en/merchant/dashboard"',
          );
        } finally {
          delete CONFIG['WEB_FRONTEND_URL'];
        }
      },
    );

    it.each(ownerEmailActions)(
      "links the %s email to the dashboard in the owner's language",
      async (_label, status, act) => {
        CONFIG['WEB_FRONTEND_URL'] = 'https://toofreshtowaste.com';
        try {
          const ownerId = await user({
            email: 'owner@lac.tn',
            role: UserRole.MERCHANT,
            preferences: { language: 'ar' },
          });
          await act(await establishment(status, ownerId));

          expect(mailedHtml()).toContain(
            'href="https://toofreshtowaste.com/ar/merchant/dashboard"',
          );
        } finally {
          delete CONFIG['WEB_FRONTEND_URL'];
        }
      },
    );

    it.each(ownerEmailActions)(
      'sends the %s email without a button when the web URL is not configured',
      async (_label, status, act) => {
        const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
        await act(await establishment(status, ownerId));

        // Never a localhost link in a real merchant's inbox.
        const html = mailedHtml();
        expect(html).not.toContain('class="button"');
        expect(html).not.toContain('localhost');
      },
    );
  });

  describe('user status emails', () => {
    it.each([
      [UserStatus.SUSPENDED, NotificationTrigger.USER_STATUS_SUSPENDED],
      [UserStatus.BLOCKED, NotificationTrigger.USER_STATUS_BLOCKED],
      [UserStatus.ACTIVE, NotificationTrigger.USER_STATUS_ACTIVE],
      [UserStatus.PENDING, NotificationTrigger.USER_STATUS_PENDING],
    ])('emails the user when an admin sets %s', async (status, trigger) => {
      const from = status === UserStatus.SUSPENDED ? UserStatus.ACTIVE : UserStatus.SUSPENDED;
      const id = await user({ email: 'amel@lac.tn', status: from });

      await users.updateUserStatus(
        id.toString(),
        { status, reason: 'Review', sendNotification: true } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(mailedTo()).toEqual(['amel@lac.tn']);
      expect(await notificationModel.countDocuments({ trigger, status: 'sent' })).toBe(1);
    });

    it.each([
      [UserStatus.SUSPENDED, NotificationTrigger.USER_STATUS_SUSPENDED_CRITICAL],
      [UserStatus.BLOCKED, NotificationTrigger.USER_STATUS_BLOCKED_CRITICAL],
    ])('also pushes the critical notice for %s', async (status, trigger) => {
      const id = await user({ email: 'amel@lac.tn' });

      await users.updateUserStatus(
        id.toString(),
        { status, reason: 'Review', sendNotification: true } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(pushSend).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ userId: id.toString() }),
      );
      expect(await notificationModel.countDocuments({ trigger, status: 'sent' })).toBe(1);
    });

    it('keeps internal admin notes out of the email and the stored notification', async () => {
      const id = await user({ email: 'amel@lac.tn' });

      await users.updateUserStatus(
        id.toString(),
        {
          status: UserStatus.SUSPENDED,
          reason: 'Review',
          adminNotes: 'INTERNAL: repeat offender, watch',
          sendNotification: true,
        } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(JSON.stringify(resendPost.mock.calls)).not.toContain('repeat offender');
      const stored = await notificationModel.find({}).lean();
      expect(JSON.stringify(stored)).not.toContain('repeat offender');
    });
  });

  describe('admin broadcast', () => {
    it('reaches active users of the segment, and no one else', async () => {
      const active = await user({ status: UserStatus.ACTIVE });
      await user({ status: UserStatus.SUSPENDED });
      await user({ status: UserStatus.ACTIVE, role: UserRole.MERCHANT });

      const result = await broadcasts.sendBroadcast({
        title: 'Ramadan hours',
        body: 'Partners close later this month.',
        targetSegment: 'consumers',
        channel: 'push',
      });

      expect(result).toEqual({ totalProcessed: 1, successCount: 1, failureCount: 0 });
      expect(pushSend).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ userId: active.toString() }),
      );
    });
  });

  describe('broadcast in-app', () => {
    it('stores an in-app notice for each active user of the segment', async () => {
      await user({ status: UserStatus.ACTIVE });
      await user({ status: UserStatus.SUSPENDED });

      const result = await broadcasts.sendBroadcast({
        title: 'Ramadan hours',
        body: 'Partners close later this month.',
        targetSegment: 'consumers',
        channel: 'in_app',
      });

      expect(result.successCount).toBe(1);
      expect(
        await notificationModel.countDocuments({
          type: 'in_app',
          trigger: NotificationTrigger.ADMIN_BROADCAST,
        }),
      ).toBe(1);
    });
  });

  describe('the email sender directly', () => {
    const payload = { title: 'Notice', body: 'Body' };

    it('mails nobody for a malformed user id, before any lookup', async () => {
      const result = await email.send(payload, { userId: 'not-an-id' });

      expect(result.error).toBe(NotificationFailure.NO_EMAIL_RECIPIENT);
      expect(resendPost).not.toHaveBeenCalled();
    });

    it('mails a configured staff address through sendTemplateEmail', async () => {
      await email.sendTemplateEmail(
        { subject: 'Prize claim', htmlBody: '<p>x</p>' },
        { email: 'staff@toofreshtowaste.com' },
      );

      expect(mailedTo()).toEqual(['staff@toofreshtowaste.com']);
    });

    it('uses the account, not a literal address, when both are given', async () => {
      const id = await user({ email: 'amel@lac.tn' });
      const deleted = await user({ email: 'gone@lac.tn', status: UserStatus.DELETED });

      await email.send(payload, { userId: id.toString(), email: 'other@lac.tn' });
      await email.send(payload, { userId: deleted.toString(), email: 'other@lac.tn' });

      expect(mailedTo()).toEqual(['amel@lac.tn']);
    });

    it('trims a stored address with surrounding spaces', async () => {
      const id = await user({ email: '  amel@lac.tn ' });

      await email.send(payload, { userId: id.toString() });

      expect(mailedTo()).toEqual(['amel@lac.tn']);
    });

    it('escapes typed text and drops non-http links in the HTML body', async () => {
      const id = await user({ email: 'amel@lac.tn' });

      await email.send(
        {
          title: 'Lac <b>& Co</b>',
          body: '<a href="https://evil.example">claim</a>',
          clickAction: 'javascript:alert(1)',
        },
        { userId: id.toString() },
      );

      const html = (resendPost.mock.calls[0]?.[1] as { html: string }).html;
      expect(html).toContain('Lac &lt;b&gt;&amp; Co&lt;/b&gt;');
      expect(html).not.toContain('<a href="https://evil.example">');
      expect(html).not.toContain('javascript:');
    });
  });

  describe('queued delivery', () => {
    /** The job the real code queued, as Bull hands it to the processor. */
    const queuedJob = (id: number): Job<never> => {
      const data = queueAdd.mock.calls[0]?.[1] as never;
      return { id, data, attemptsMade: 0, opts: {} } as unknown as Job<never>;
    };

    const trialEndingFor = async (ownerId: Types.ObjectId): Promise<void> => {
      await trialExpiry.handleTrialExpiringSoonLegacy(
        new EstablishmentTrialExpiringSoonEvent(
          new Types.ObjectId().toString(),
          'Boulangerie Lac',
          ownerId.toString(),
          new Date(Date.now() + 2 * DAY),
          2,
        ),
      );
    };

    it('emails the owner when a trial is about to end, via the queue', async () => {
      await trialEndingFor(await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT }));

      await processor.handleSend(queuedJob(42));

      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('sends a stable idempotency key, so a retried job is not mailed twice', async () => {
      await trialEndingFor(await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT }));

      await processor.handleSend(queuedJob(42));
      await processor.handleSend(queuedJob(42)); // Bull's retry of the same job

      const keys = resendPost.mock.calls.map(
        ([, , config]) =>
          (config as { headers: Record<string, string> }).headers['Idempotency-Key'],
      );
      expect(keys).toEqual(['notification-job/42', 'notification-job/42']);
    });

    it('sends no idempotency key for an inline send, which is never retried', async () => {
      const id = await user({ email: 'amel@lac.tn' });

      await sendEmail({ userId: id.toString() });

      expect(resendPost.mock.calls[0]?.[2]).toBeUndefined();
    });

    it.each([
      ['a deleted owner', { status: UserStatus.DELETED }],
      ['an owner with no email', { email: undefined }],
    ])('completes, without retrying, a job for %s', async (_label, fields) => {
      await trialEndingFor(await user({ role: UserRole.MERCHANT, ...fields }));

      // Throwing is what makes Bull retry; resolving completes the job.
      await expect(processor.handleSend(queuedJob(7))).resolves.toBeUndefined();
      expect(resendPost).not.toHaveBeenCalled();
    });

    // Every channel, push included: the push service on its own reads a
    // malformed id as "no device" (a permanent `no_device`), so this entry
    // check is what keeps it `INVALID_TARGET`. 'twelve-chars' is the case
    // `Types.ObjectId.isValid` accepts.
    it.each([
      ['email', 'not-an-id'],
      ['push', 'not-an-id'],
      ['push', 'twelve-chars'],
    ] as const)(
      'refuses a malformed user id on %s (%s) before saving anything',
      async (type, userId) => {
        const result = await notifications.sendNotification({
          type,
          trigger: NotificationTrigger.SECURITY_ALERT,
          target: { userId },
          payload: { title: 'Account notice', body: 'Something changed on your account.' },
        });

        expect(result.error).toBe(NotificationFailure.INVALID_TARGET);
        expect(await notificationModel.countDocuments({})).toBe(0);
      },
    );
  });

  describe('preferences', () => {
    const optOut = async (userId: Types.ObjectId): Promise<void> => {
      await preferencesModel.collection.insertOne({
        userId,
        globalEmailEnabled: false,
        globalPushEnabled: true,
        globalSmsEnabled: false,
      });
    };

    it('still delivers an account notice to a user who turned email off', async () => {
      const id = await user({ email: 'amel@lac.tn' });
      await optOut(id);

      await users.updateUserStatus(
        id.toString(),
        {
          status: UserStatus.SUSPENDED,
          reason: 'Review',
          sendNotification: true,
        } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(mailedTo()).toEqual(['amel@lac.tn']);
    });

    it('still tells an owner who turned email off that the paid period ended', async () => {
      const id = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      await optOut(id);

      const result = await notifications.sendNotification({
        type: 'email',
        trigger: NotificationTrigger.ESTABLISHMENT_SUBSCRIPTION_EXPIRED,
        target: { userId: id.toString() },
        payload: { title: 'Subscription ended', body: 'Your paid period has ended.' },
      });

      expect(result.success).toBe(true);
      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('still tells an owner who turned email off that their trial was extended', async () => {
      const id = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });
      await optOut(id);

      const result = await notifications.sendNotification({
        type: 'email',
        trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED,
        target: { userId: id.toString() },
        payload: { title: 'Trial extended', body: 'Your free trial now ends later.' },
      });

      expect(result.success).toBe(true);
      expect(mailedTo()).toEqual(['owner@lac.tn']);
    });

    it('still tells a driver who turned email off that an accepted delivery was cancelled', async () => {
      const id = await user({ email: 'driver@lac.tn', role: UserRole.DRIVER });
      await optOut(id);

      const result = await notifications.sendNotification({
        type: 'email',
        trigger: NotificationTrigger.DRIVER_ORDER_CANCELLED,
        target: { userId: id.toString() },
        payload: { title: 'Delivery cancelled', body: 'Do not go to collect it.' },
      });

      expect(result.success).toBe(true);
      expect(mailedTo()).toEqual(['driver@lac.tn']);
    });

    it('keeps a marketing email from a user who turned email off', async () => {
      const id = await user({ email: 'amel@lac.tn' });
      await optOut(id);

      const result = await notifications.sendNotification({
        type: 'email',
        trigger: NotificationTrigger.PERSONALIZED_PROMOTION,
        target: { userId: id.toString() },
        payload: { title: 'Deals', body: 'Bags near you.' },
      });

      expect(result.error).toBe(NotificationFailure.BLOCKED_BY_PREFERENCES);
      expect(resendPost).not.toHaveBeenCalled();
    });
  });

  describe('in the recipient language', () => {
    const lastMail = () => resendPost.mock.calls.at(-1)?.[1] as { subject: string; html: string };

    /**
     * An admin extends the trial through the real service; the event it
     * published goes to the real listener (the parity spec proves `@OnEvent`
     * wires the two), and the job the listener queued through the real processor.
     */
    async function extendTrial(
      ownerId: Types.ObjectId,
      dto: Partial<ExtendTrialDto>,
    ): Promise<{ id: string; trialEndsAt: Date | undefined }> {
      const id = await establishment(EstablishmentStatus.ACTIVE, ownerId);
      eventBusEmit.mockClear();
      queueAdd.mockClear();
      await establishments.extendTrial(
        id,
        dto as ExtendTrialDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );
      const published = eventBusEmit.mock.calls.filter(
        ([name]) => name === STORE_PLAN_EVENTS.trialExtended,
      );
      expect(published).toHaveLength(1);
      await trialExpiry.handleTrialExtended(published[0]?.[1] as EstablishmentTrialExtendedEvent);
      for (const [index, [, data]] of queueAdd.mock.calls.entries()) {
        await processor.handleSend({ id: 40 + index, data, attemptsMade: 0, opts: {} } as never);
      }
      const stored = await establishmentModel.findById(id).select('trialEndsAt').lean();
      return { id, trialEndsAt: stored?.trialEndsAt };
    }

    it('tells the owner, in their language, the new end of the trial an admin extended', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });

      const { id, trialEndsAt } = await extendTrial(ownerId, {
        extendByDays: 30,
        sendNotification: true,
      });

      expect(trialEndsAt).toBeInstanceOf(Date);
      expect(mailedTo()).toEqual(['owner@lac.tn']);
      expect(lastMail().subject).toBe("📅 L'essai gratuit de « Boulangerie Lac » est prolongé");
      expect(lastMail().html).toContain('lang="fr"');
      // The day the trial banner prints, in Tunis.
      expect(lastMail().html).toContain(
        `se termine désormais le ${formatNoticeDate(trialEndsAt as Date, 'fr')}`,
      );
      const record = await notificationModel
        .findOne({ trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED })
        .lean();
      expect(record).toMatchObject({ userId: ownerId, establishmentId: new Types.ObjectId(id) });
    });

    it('tells the owner when the admin left the choice at its default', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });

      await extendTrial(ownerId, { extendByDays: 14 });

      expect(mailedTo()).toEqual(['owner@lac.tn']);
      expect(lastMail().subject).toBe('📅 Your free trial for "Boulangerie Lac" has been extended');
    });

    it('sends nothing when the admin chose not to notify, and the trial is still extended', async () => {
      const ownerId = await user({ email: 'owner@lac.tn', role: UserRole.MERCHANT });

      const { trialEndsAt } = await extendTrial(ownerId, {
        extendByDays: 30,
        sendNotification: false,
      });

      expect(trialEndsAt).toBeInstanceOf(Date);
      expect(queueAdd).not.toHaveBeenCalled();
      expect(resendPost).not.toHaveBeenCalled();
      expect(
        await notificationModel.countDocuments({
          trigger: NotificationTrigger.ESTABLISHMENT_TRIAL_EXTENDED,
        }),
      ).toBe(0);
    });

    it('writes an account notice in Arabic, right to left', async () => {
      const id = await user({ email: 'amel@lac.tn', preferences: { language: 'ar' } });

      await users.updateUserStatus(
        id.toString(),
        {
          status: UserStatus.SUSPENDED,
          reason: 'Review',
          sendNotification: true,
        } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      const mail = lastMail();
      expect(mail.subject).toBe('تمّ إيقاف الحساب');
      expect(mail.html).toContain('lang="ar" dir="rtl"');
      expect(mail.html).toContain('Review');
    });

    it('writes an establishment notice in French to a French owner', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });
      const id = await establishment(EstablishmentStatus.ACTIVE, ownerId);

      await establishments.updateEstablishmentStatus(
        id,
        {
          status: EstablishmentStatus.SUSPENDED,
          reason: 'Contrôle sanitaire',
          sendNotification: true,
        } as UpdateEstablishmentStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      const mail = lastMail();
      expect(mail.subject).toBe('⚠️ Votre établissement « Boulangerie Lac » a été suspendu');
      expect(mail.html).toContain('lang="fr" dir="ltr"');
      expect(mail.html).toContain('Contrôle sanitaire');
    });

    it('writes the queued trial warning in the owner language', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'ar' },
      });
      await trialExpiry.handleTrialExpiringSoonLegacy(
        new EstablishmentTrialExpiringSoonEvent(
          new Types.ObjectId().toString(),
          'Boulangerie Lac',
          ownerId.toString(),
          new Date(Date.now() + 2 * DAY),
          2,
        ),
      );
      const job = { id: 9, data: queueAdd.mock.calls[0]?.[1], attemptsMade: 0, opts: {} };

      await processor.handleSend(job as never);

      expect(lastMail().subject).toContain('يومين');
      expect(lastMail().html).toContain('dir="rtl"');
    });

    it('writes the approval in French to a French owner', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });
      const id = await establishment(EstablishmentStatus.PENDING, ownerId);

      await establishments.approveEstablishment(
        id,
        { approved: true, sendNotification: true } as ApproveEstablishmentDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(lastMail().subject).toBe(
        '🎉 Votre établissement « Boulangerie Lac » a été approuvé !',
      );
      expect(lastMail().html).toContain('lang="fr"');
    });

    it('writes the rejection in Arabic, with the reason the admin gave', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'ar' },
      });
      const id = await establishment(EstablishmentStatus.PENDING, ownerId);

      await establishments.approveEstablishment(
        id,
        {
          approved: false,
          reason: 'رخصة ناقصة',
          sendNotification: true,
        } as ApproveEstablishmentDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(lastMail().subject).toBe('❌ لم تتمّ الموافقة على طلب مؤسستك «Boulangerie Lac»');
      expect(lastMail().html).toContain('رخصة ناقصة');
      expect(lastMail().html).toContain('dir="rtl"');
    });

    it('writes the queued trial-ended notice in the owner language', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });
      await trialExpiry.handleTrialExpiredLegacy(
        new EstablishmentTrialExpiredEvent(
          new Types.ObjectId().toString(),
          'Boulangerie Lac',
          ownerId.toString(),
          new Date(),
          true,
        ),
      );
      const job = { id: 11, data: queueAdd.mock.calls.at(-1)?.[1], attemptsMade: 0, opts: {} };

      await processor.handleSend(job as never);

      expect(lastMail().subject).toBe("🛑 L'essai gratuit de « Boulangerie Lac » est terminé");
      expect(lastMail().html).toContain('les commandes en cours sont annulées');
    });

    it('tells the owner, by email and push in their language, when the paid period ends', async () => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });
      queueAdd.mockClear();
      await trialExpiry.handleSubscriptionExpired(
        new EstablishmentSubscriptionExpiredEvent(
          new Types.ObjectId().toString(),
          'Boulangerie Lac',
          ownerId.toString(),
          new Date(),
          false,
        ),
      );
      const jobs = queueAdd.mock.calls.map(([, data]) => data as { type: string });
      expect(jobs.map(job => job.type).sort()).toEqual(['email', 'push']);

      for (const [index, data] of jobs.entries()) {
        await processor.handleSend({ id: 20 + index, data, attemptsMade: 0, opts: {} } as never);
      }

      expect(lastMail().subject).toBe("🛑 L'abonnement de « Boulangerie Lac » est terminé");
      expect(lastMail().html).toContain('Renouvelez votre formule');
      // An admin's stop in force kept the open orders: the owner is not told they were cancelled.
      expect(lastMail().html).toContain('vos commandes en cours restent ouvertes');
      expect(lastMail().html).not.toContain('annulées');
      const [pushPayload] = pushSend.mock.calls.at(-1) as [{ title: string }];
      expect(pushPayload.title).toBe("🛑 L'abonnement de « Boulangerie Lac » est terminé");
    });

    // The other half of each: what the stop in force does with the open orders
    // reaches the owner for either event, whichever way it went.
    it.each([
      [
        'the trial ended under a stop that keeps the orders',
        async (ownerId: string) => {
          await trialExpiry.handleTrialExpiredLegacy(
            new EstablishmentTrialExpiredEvent(
              new Types.ObjectId().toString(),
              'Boulangerie Lac',
              ownerId,
              new Date(),
              false,
            ),
          );
        },
        'vos commandes en cours restent ouvertes',
        'annulées',
      ],
      [
        'the paid period ended under a stop that cancels them',
        async (ownerId: string) => {
          await trialExpiry.handleSubscriptionExpired(
            new EstablishmentSubscriptionExpiredEvent(
              new Types.ObjectId().toString(),
              'Boulangerie Lac',
              ownerId,
              new Date(),
              true,
            ),
          );
        },
        'les commandes en cours sont annulées',
        'restent ouvertes',
      ],
    ])('says so when %s', async (_l, emitEvent, said, notSaid) => {
      const ownerId = await user({
        email: 'owner@lac.tn',
        role: UserRole.MERCHANT,
        preferences: { language: 'fr' },
      });
      queueAdd.mockClear();
      await emitEvent(ownerId.toString());
      const email = queueAdd.mock.calls
        .map(([, data]) => data as { type: string })
        .find(data => data.type === 'email');

      await processor.handleSend({ id: 30, data: email, attemptsMade: 0, opts: {} } as never);

      expect(lastMail().html).toContain(said);
      expect(lastMail().html).not.toContain(notSaid);
    });

    it('pushes the critical suspension notice in Arabic too', async () => {
      const id = await user({ email: 'amel@lac.tn', preferences: { language: 'ar' } });

      await users.updateUserStatus(
        id.toString(),
        {
          status: UserStatus.SUSPENDED,
          reason: 'Review',
          sendNotification: true,
        } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      const [pushPayload] = pushSend.mock.calls.at(-1) as [{ title: string; body: string }];
      expect(pushPayload.title).toBe('تحديث مهمّ لحسابك');
      expect(pushPayload.body).toContain('Review');
    });

    it('falls back to English for an account with no stored language', async () => {
      const id = await user({ email: 'amel@lac.tn' });

      await users.updateUserStatus(
        id.toString(),
        {
          status: UserStatus.BLOCKED,
          sendNotification: true,
        } as UpdateUserStatusDto,
        ADMIN_ID,
        ADMIN_EMAIL,
        '127.0.0.1',
        'jest',
      );

      expect(lastMail().subject).toBe('Account Blocked');
      expect(lastMail().html).toContain('lang="en" dir="ltr"');
    });
  });

  describe('remembering the app language', () => {
    // rememberLanguage only touches the model; the other collaborators are unused.
    const rememberingService = () =>
      new UsersService(
        userModel,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
      );

    const storedLanguage = async (id: Types.ObjectId) => {
      const doc = await userModel.findById(id).select('preferences.language').lean();
      return doc?.preferences?.language;
    };

    it('stores a new language and leaves the same one untouched', async () => {
      const usersService = rememberingService();
      const id = await user({ preferences: { language: 'en' } });

      await usersService.rememberLanguage(id.toString(), 'ar');
      expect(await storedLanguage(id)).toBe('ar');

      await usersService.rememberLanguage(id.toString(), 'ar');
      expect(await storedLanguage(id)).toBe('ar');
    });

    it('ignores a malformed user id', async () => {
      const usersService = rememberingService();

      await expect(usersService.rememberLanguage('not-an-id', 'fr')).resolves.toBeUndefined();
    });
  });
});
