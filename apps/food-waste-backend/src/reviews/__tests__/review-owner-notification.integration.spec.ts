/**
 * Merchants hear about a new review once it is public, against a real MongoDB.
 *
 * Before this spec no merchant was ever told: the review processor emitted
 * `notification.new_review`, which nothing listened to. These cases drive the
 * real ReviewOwnerNotifier, ReviewEventListener (a review written, a
 * moderator's decision), ReviewOwnerNoticeProcessor, NotificationService and
 * EmailNotificationService over real models. Stubbed: the Resend HTTP client,
 * push and SMS providers, and the Bull queue (the notice jobs are captured and
 * run through the real processor). Its durability (a lost job, the sweep, real
 * Bull) is review-owner-notice-durability.integration.spec.ts.
 *
 * A review is stars plus highlights (owner, 2026-10-24): public the moment it
 * is written, and the email quotes the sentence the apps show, written from
 * the rating and the highlights in the recipient's language. A review from
 * before then with a stored comment and no highlight is quoted by that comment
 * (the rule the apps use), as an excerpt: the apps show it whole.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { UserRole, UserStatus } from '@foodwaste/shared';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { SanitizationUtil } from '../../common/utils/sanitization.util';
import {
  EstablishmentSchema,
  EstablishmentStatus,
  EstablishmentType,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { ReviewEventListener } from '../../listeners/review-event.listener';
import {
  NotificationSchema,
  type Notification,
} from '../../notifications/schemas/notification.schema';
import {
  NotificationPreferenceSchema,
  type NotificationPreference,
} from '../../notifications/schemas/notification-preference.schema';
import {
  NotificationTemplateSchema,
  type NotificationTemplate,
} from '../../notifications/schemas/notification-template.schema';
import { EmailNotificationService } from '../../notifications/services/email-notification.service';
import { NotificationService } from '../../notifications/services/notification.service';
import type { PushNotificationService } from '../../notifications/services/push-notification.service';
import type { SmsNotificationService } from '../../notifications/services/sms-notification.service';
import type { TemplateService } from '../../notifications/services/template.service';
import type { ISendNotificationRequest } from '../../notifications/interfaces/notification.interfaces';
import { NotificationTrigger } from '../../notifications/types/notification.types';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import {
  ReviewOwnerNoticeProcessor,
  type ReviewOwnerNoticeJob,
} from '../processors/review-owner-notice.processor';
import { NEW_REVIEW_NOTICE_WINDOW_MS, ReviewOwnerNotifier } from '../review-owner-notifier.service';
import { ReviewSchema, ReviewStatus, type ReviewDocument } from '../schemas/review.schema';

import type { AxiosInstance } from 'axios';
import type { Job, Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();
const WEB = 'https://toofreshtowaste.com';
const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
  WEB_FRONTEND_URL: `${WEB}/`,
};
/** A comment an old app version stored; the email never quotes it. */
const COMMENT = 'Great bread, the croissants were still warm and the staff were lovely.';

interface Mail {
  to: string[];
  subject: string;
  html: string;
}

describe('ReviewOwnerNotifier - the merchant hears about a public review once (real MongoDB)', () => {
  let connection: Connection;
  let userModel: Model<UserDocument>;
  let reviewModel: Model<ReviewDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let preferencesModel: Model<NotificationPreference>;
  let notificationModel: Model<Notification>;
  let notifier: ReviewOwnerNotifier;
  let notifications: NotificationService;
  let listener: ReviewEventListener;
  let config: ConfigService;
  /** The owed-notice jobs the claims queue (one per review, as Bull's job id makes it). */
  const noticeQueueAdd = jest.fn();
  /** Assigned, not spied: restoreMocks would put the real axios post back. */
  const resendPost = jest.fn();

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_owner_notification_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<ReviewDocument>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    notificationModel = connection.model(
      'Notification',
      NotificationSchema,
    ) as unknown as Model<Notification>;
    preferencesModel = connection.model(
      'NotificationPreference',
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreference>;
    const templateModel = connection.model(
      'NotificationTemplate',
      NotificationTemplateSchema,
    ) as unknown as Model<NotificationTemplate>;
    await reviewModel.init();

    config = {
      get: (key: string, fallback?: unknown) => CONFIG[key] ?? fallback,
    } as unknown as ConfigService;
    const email = new EmailNotificationService(preferencesModel, config, userModel);
    (email as unknown as { resendClient: Pick<AxiosInstance, 'post'> }).resendClient = {
      post: resendPost,
    } as unknown as AxiosInstance;
    notifications = new NotificationService(
      notificationModel,
      preferencesModel,
      templateModel,
      { send: jest.fn() } as unknown as PushNotificationService,
      email,
      {} as SmsNotificationService,
      {} as TemplateService,
      new EventEmitter2(),
      new SanitizationUtil(),
      // The per-recipient queue: the review notice is sent by its own job.
      { add: jest.fn() } as unknown as Queue,
    );
    notifier = new ReviewOwnerNotifier(
      reviewModel,
      establishmentModel,
      userModel,
      notifications,
      config,
      { add: noticeQueueAdd } as unknown as Queue<ReviewOwnerNoticeJob>,
    );
    listener = new ReviewEventListener(notifier);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    noticeQueueAdd.mockReset();
    noticeQueueAdd.mockResolvedValue(undefined);
    // Here, not in beforeAll: the shared Jest config restores spies before every test.
    jest.spyOn(notifications, 'sendNotification');
    resendPost.mockReset();
    resendPost.mockResolvedValue({ data: { id: 'msg_test' } });
    await Promise.all([
      userModel.deleteMany({}),
      reviewModel.collection.deleteMany({}),
      establishmentModel.deleteMany({}),
      preferencesModel.deleteMany({}),
      notificationModel.deleteMany({}),
    ]);
  });

  let seq = 0;
  async function user(fields: Record<string, unknown> = {}): Promise<Types.ObjectId> {
    seq += 1;
    const { insertedId } = await connection.collection('users').insertOne({
      email: `user${seq}@lac.tn`,
      firstName: 'Amel',
      lastName: 'Ben Ali',
      role: UserRole.MERCHANT,
      status: UserStatus.ACTIVE,
      ...fields,
    });
    return insertedId;
  }

  async function shop(ownerId: Types.ObjectId, name = 'Boulangerie Lac'): Promise<Types.ObjectId> {
    const doc = await establishmentModel.create({
      name,
      description: 'Bread and pastries',
      ownerId,
      type: EstablishmentType.BAKERY,
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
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
    return doc._id;
  }

  /** A review as stored, written without validation or timestamps. */
  async function review(
    establishmentId: Types.ObjectId,
    fields: Record<string, unknown> = {},
  ): Promise<string> {
    const now = new Date();
    const { insertedId } = await reviewModel.collection.insertOne({
      reviewerId: await user({ role: UserRole.CONSUMER }),
      establishmentId,
      type: 'establishment',
      overallRating: 4,
      tags: ['food', 'pickup'],
      comment: COMMENT,
      status: ReviewStatus.APPROVED,
      isDeleted: false,
      moderationInfo: { isModerated: false, manualModerationRequired: false },
      metrics: { helpfulCount: 0, notHelpfulCount: 0, reportCount: 0, viewCount: 0, shareCount: 0 },
      createdAt: now,
      updatedAt: now,
      ...fields,
    });
    return insertedId.toString();
  }

  /** The reviews whose notice job was queued so far. */
  const jobs = (): string[] =>
    noticeQueueAdd.mock.calls.map(([, data]) => (data as ReviewOwnerNoticeJob).reviewId);

  /** Runs every notice job queued so far through the real processor. */
  async function deliver(): Promise<Mail[]> {
    const processor = new ReviewOwnerNoticeProcessor(notifier);
    for (const reviewId of jobs()) {
      await processor.handle({ data: { reviewId } } as Job<ReviewOwnerNoticeJob>);
    }
    return resendPost.mock.calls.map(([, body]) => body as Mail);
  }

  /** The notifications the delivered jobs sent, one per recipient. */
  const queued = (): ISendNotificationRequest[] =>
    (notifications.sendNotification as jest.Mock).mock.calls.map(
      ([request]) => request as ISendNotificationRequest,
    );

  const marker = async (id: string): Promise<Date | null | undefined> => {
    const doc = await reviewModel.collection.findOne({ _id: new Types.ObjectId(id) });
    return doc?.['ownerNotifiedAt'] as Date | null | undefined;
  };

  it('emails the owner and the assigned manager, each in their language, with the review sentence and a link', async () => {
    const owner = await user({ email: 'owner@lac.tn', preferences: { language: 'ar' } });
    const establishmentId = await shop(owner);
    await user({
      email: 'manager@lac.tn',
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: establishmentId,
      preferences: { language: 'fr' },
    });
    // Neither of these works at this shop.
    const elsewhere = await shop(await user({ email: 'other-owner@lac.tn' }), 'Patisserie Marsa');
    await user({
      email: 'other-manager@lac.tn',
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: elsewhere,
    });
    const id = await review(establishmentId);
    const before = await reviewModel.collection.findOne({ _id: new Types.ObjectId(id) });

    await expect(notifier.notifyIfPublic(id)).resolves.toBe(true);
    const mails = await deliver();

    expect(mails.map(m => m.to[0]).sort()).toEqual(['manager@lac.tn', 'owner@lac.tn']);
    const toOwner = mails.find(m => m.to[0] === 'owner@lac.tn');
    const toManager = mails.find(m => m.to[0] === 'manager@lac.tn');
    expect(toOwner?.subject).toBe('تقييم جديد 4/5 لـ «Boulangerie Lac»');
    expect(toManager?.subject).toBe('Nouvel avis 4/5 pour « Boulangerie Lac »');
    expect(toOwner?.html).toContain('طعام لذيذ واستلام سريع! أعجبتني هذه السلة المفاجئة كثيرًا.');
    expect(toManager?.html).toContain(
      'Nourriture délicieuse et Retrait rapide ! J’ai vraiment apprécié ce panier surprise.',
    );
    // A stored comment is never quoted: the apps no longer show it either.
    expect(mails.some(m => m.html.includes('the croissants were still warm'))).toBe(false);
    // Each in the reader's language, as the copy is.
    expect(toOwner?.html).toContain(`href="${WEB}/ar/merchant/reviews"`);
    expect(toManager?.html).toContain(`href="${WEB}/fr/merchant/reviews"`);
    expect(queued().every(r => r.trigger === NotificationTrigger.NEW_REVIEW)).toBe(true);
    expect(queued().every(r => r.priority === 'medium')).toBe(true);

    const after = await reviewModel.collection.findOne({ _id: new Types.ObjectId(id) });
    expect(after?.['ownerNotifiedAt']).toBeInstanceOf(Date);
    // Bookkeeping does not count as an edit of the review.
    expect(after?.['updatedAt']).toEqual(before?.['updatedAt']);
  });

  it('a low rating reaches the merchant as high priority', async () => {
    const establishmentId = await shop(await user());
    await notifier.notifyIfPublic(await review(establishmentId, { overallRating: 2 }));
    await deliver();

    expect(queued().map(r => r.priority)).toEqual(['high']);
  });

  it('announces a review once, however many paths and workers race for it', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const id = await review(establishmentId);

    const claim = async (): Promise<boolean> => {
      const claimed = await notifier.notifyIfPublic(id);
      return claimed;
    };
    const claims = await Promise.all(Array.from({ length: 6 }, claim));
    await notifier.notifyIfPublic(id);
    const mails = await deliver();

    expect(claims.filter(Boolean)).toHaveLength(1);
    expect(mails.map(m => m.to[0])).toEqual(['owner@lac.tn']);
  });

  it.each([
    ReviewStatus.PENDING,
    ReviewStatus.REJECTED,
    ReviewStatus.FLAGGED,
    ReviewStatus.SPAM,
    ReviewStatus.HIDDEN,
  ])('a %s review is not announced and stays unclaimed', async status => {
    const establishmentId = await shop(await user());
    const id = await review(establishmentId, { status });

    await expect(notifier.notifyIfPublic(id)).resolves.toBe(false);
    expect(jobs()).toEqual([]);
    expect(await marker(id)).toBeUndefined();
  });

  it('a deleted review is not announced', async () => {
    const establishmentId = await shop(await user());
    const id = await review(establishmentId, { isDeleted: true, deletedAt: new Date() });

    await expect(notifier.notifyIfPublic(id)).resolves.toBe(false);
    expect(jobs()).toEqual([]);
  });

  it('a review older than the window is not news; one just inside it is', async () => {
    const now = new Date('2026-10-24T10:00:00.000Z');
    const establishmentId = await shop(await user());
    const old = await review(establishmentId, {
      createdAt: new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS - 1000),
    });
    const recent = await review(establishmentId, {
      createdAt: new Date(now.getTime() - NEW_REVIEW_NOTICE_WINDOW_MS + 60_000),
    });

    await expect(notifier.notifyIfPublic(old, now)).resolves.toBe(false);
    await expect(notifier.notifyIfPublic(recent, now)).resolves.toBe(true);
    expect(await marker(old)).toBeUndefined();
  });

  it('skips a suspended owner and honours an owner who turned email off', async () => {
    const suspended = await user({ email: 'suspended@lac.tn', status: UserStatus.SUSPENDED });
    const suspendedShop = await shop(suspended);
    await user({
      email: 'manager@lac.tn',
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: suspendedShop,
    });
    const quiet = await user({ email: 'quiet@lac.tn' });
    await preferencesModel.create({ userId: quiet, globalEmailEnabled: false });
    const quietShop = await shop(quiet, 'Patisserie Marsa');

    await notifier.notifyIfPublic(await review(suspendedShop));
    await notifier.notifyIfPublic(await review(quietShop));
    const mails = await deliver();

    expect(mails.map(m => m.to[0])).toEqual(['manager@lac.tn']);
  });

  it('an unknown or malformed id does nothing', async () => {
    await expect(notifier.notifyIfPublic(new Types.ObjectId().toString())).resolves.toBe(false);
    await expect(notifier.notifyIfPublic('not-an-id')).resolves.toBe(false);
    expect(jobs()).toEqual([]);
  });

  describe('the paths that make a review public', () => {
    const created = (reviewId: string, establishmentId: Types.ObjectId) => ({
      review: { _id: new Types.ObjectId(reviewId) } as unknown as ReviewDocument,
      establishmentId: establishmentId.toHexString(),
      reviewerId: new Types.ObjectId().toHexString(),
    });

    it('a review is announced when it is written, once, however often the event arrives', async () => {
      const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
      const id = await review(establishmentId);

      await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
      // Delivered again: still once.
      await expect(
        listener.handleReviewCreatedEventLegacy(created(id, establishmentId)),
      ).resolves.toBeUndefined();
      const mails = await deliver();

      expect(mails.map(m => m.to[0])).toEqual(['owner@lac.tn']);
    });

    it('a review with no highlight and no text is announced with the plain sentence for its rating', async () => {
      const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
      const id = await review(establishmentId, { tags: [], comment: '', overallRating: 2 });

      await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
      const [mail] = await deliver();

      expect(mail?.html).toContain(
        'Disappointing experience. The bag did not meet my expectations.',
      );
    });

    describe('a review from before structured reviews, with a stored comment and no highlight', () => {
      it('quotes the stored comment, by the rule the apps use, through the same sanitising and escaping as every notice', async () => {
        const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
        const id = await review(establishmentId, {
          tags: ['delicious'],
          comment: '  Pain <b>chaud</b> &   "frais"\n  merci ',
        });

        await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
        const [mail] = await deliver();

        // NotificationService strips the markup, the email escapes what is left.
        expect(mail?.html).toContain('Pain chaud &amp; &quot;frais&quot; merci');
        expect(mail?.html).not.toContain('<b>chaud</b>');
        expect(mail?.html).not.toContain('Great experience!');
      });

      it('cuts a long comment at a word boundary', async () => {
        const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
        const words = Array.from({ length: 60 }, (_, i) => `mot${i}`).join(' ');
        const id = await review(establishmentId, { tags: [], comment: words });

        await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
        await deliver();
        const [request] = queued();

        expect(request?.payload.body).toContain('mot0 mot1');
        expect(request?.payload.body).not.toContain('mot59');
        expect(request?.payload.body).toContain('…');
      });

      it('a blank stored comment is not a review: the sentence for the rating is quoted', async () => {
        const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
        const id = await review(establishmentId, { tags: [], comment: '   ', overallRating: 2 });

        await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
        const [mail] = await deliver();

        expect(mail?.html).toContain(
          'Disappointing experience. The bag did not meet my expectations.',
        );
      });
    });

    it('a malformed created event is ignored and announces nothing', async () => {
      await expect(listener.handleReviewCreatedEventLegacy({} as never)).resolves.toBeUndefined();
      await expect(listener.handleReviewCreatedEventLegacy(null as never)).resolves.toBeUndefined();
      expect(jobs()).toEqual([]);
    });

    it('a pending review is announced when a moderator approves it, not before', async () => {
      const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
      const id = await review(establishmentId, { status: ReviewStatus.PENDING });

      await listener.handleReviewCreatedEventLegacy(created(id, establishmentId));
      expect(jobs()).toEqual([]);

      await reviewModel.collection.updateOne(
        { _id: new Types.ObjectId(id) },
        { $set: { status: ReviewStatus.APPROVED } },
      );
      await listener.handleReviewModeratedEventLegacy({
        reviewId: id,
        previousStatus: ReviewStatus.PENDING,
        newStatus: ReviewStatus.APPROVED,
      });
      // Delivered again: still once.
      await listener.handleReviewModeratedEventLegacy({ reviewId: id } as never);
      const mails = await deliver();

      expect(mails.map(m => m.to[0])).toEqual(['owner@lac.tn']);
    });

    it('the stored status decides, not what the event claims', async () => {
      const establishmentId = await shop(await user());
      const id = await review(establishmentId, { status: ReviewStatus.REJECTED });

      await listener.handleReviewModeratedEventLegacy({
        reviewId: id,
        newStatus: ReviewStatus.APPROVED,
      });

      expect(jobs()).toEqual([]);
    });

    it('a malformed moderation event is acknowledged and ignored', async () => {
      await expect(listener.handleReviewModeratedEventLegacy({} as never)).resolves.toBeUndefined();
      await expect(
        listener.handleReviewModeratedEventLegacy(null as never),
      ).resolves.toBeUndefined();
      expect(jobs()).toEqual([]);
    });
  });
});
