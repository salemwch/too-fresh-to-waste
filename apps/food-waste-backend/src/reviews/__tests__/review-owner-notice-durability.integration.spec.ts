/**
 * The merchant's new-review email is owed until it is sent, against a real
 * MongoDB and a real Bull queue on Redis.
 *
 * It used to be at most once: the review was claimed (`ownerNotifiedAt`), then
 * one notification job per recipient was queued. A failed enqueue (Redis down)
 * or a crash between the claim and the enqueue lost it for good, with nothing
 * in MongoDB saying it was never sent. Now the claim also writes the owed
 * state (`ownerNoticePending`), one job per review with a deterministic id
 * delivers it and marks it sent, and a sweep re-queues an owed notice whose
 * job was lost. Deadlines live in MongoDB; the queue only makes them punctual.
 *
 * Real: ReviewOwnerNotifier, its processor, NotificationService,
 * EmailNotificationService, Bull (jobs are added to, deduplicated by and
 * processed from Redis under a prefix of this run's own). Stubbed: the Resend
 * HTTP client, push and SMS providers.
 *
 *   MONGO_TEST_URI="..." REDIS_PASSWORD="..." pnpm --filter @foodwaste/backend test:db
 */
import { ConfigService } from '@nestjs/config';
import { EventEmitter2 } from '@nestjs/event-emitter';
import Bull from 'bull';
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
import { NOTIFICATION_QUEUE } from '../../notifications/notifications.constants';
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
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import {
  ReviewOwnerNoticeProcessor,
  type ReviewOwnerNoticeJob,
} from '../processors/review-owner-notice.processor';
import {
  NEW_REVIEW_NOTICE_WINDOW_MS,
  REVIEW_OWNER_NOTICE_GRACE_MS,
  REVIEW_OWNER_NOTICE_JOB,
  ReviewOwnerNotifier,
} from '../review-owner-notifier.service';
import { ReviewSchema, ReviewStatus, type ReviewDocument } from '../schemas/review.schema';

import type { AxiosInstance } from 'axios';
import type { Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();
const REDIS = {
  host: process.env['REDIS_HOST'] ?? 'localhost',
  port: Number(process.env['REDIS_PORT'] ?? '6379'),
  ...(process.env['REDIS_PASSWORD'] ? { password: process.env['REDIS_PASSWORD'] } : {}),
};
/** Bull keys of this run only, so the dev Redis's own queue is never touched. */
const PREFIX = `test-review-owner-notice-${process.pid}-${Date.now()}`;
const MINUTE_MS = 60 * 1000;
const CONFIG: Record<string, string> = {
  RESEND_API_KEY: 're_test_key',
  EMAIL_FROM_ADDRESS: 'noreply@toofreshtowaste.com',
  WEB_FRONTEND_URL: 'https://toofreshtowaste.com',
};

interface Mail {
  to: string[];
}

async function until(check: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) {
      throw new Error(`Condition not met within ${timeoutMs} ms`);
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
}

describe('ReviewOwnerNotifier - the new-review email is owed until it is sent (real MongoDB, real Bull)', () => {
  let connection: Connection;
  let reviewModel: Model<ReviewDocument>;
  let establishmentModel: Model<EstablishmentDocument>;
  let userModel: Model<UserDocument>;
  let preferencesModel: Model<NotificationPreference>;
  let notifications: NotificationService;
  let config: ConfigService;
  /** The producer side every notifier instance shares, as the app's workers share Redis. */
  const queues: Queue[] = [];
  let queue: Queue;
  let notifier: ReviewOwnerNotifier;
  /** Assigned, not spied: restoreMocks would put the real axios post back. */
  const resendPost = jest.fn();

  const newQueue = (): Queue => {
    const created = new Bull(NOTIFICATION_QUEUE, { redis: REDIS, prefix: PREFIX });
    queues.push(created);
    return created;
  };

  const newNotifier = (on: Queue): ReviewOwnerNotifier =>
    new ReviewOwnerNotifier(
      reviewModel,
      establishmentModel,
      userModel,
      notifications,
      config,
      on as Queue<ReviewOwnerNoticeJob>,
    );

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_owner_notice_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    userModel = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<ReviewDocument>;
    establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    const notificationModel = connection.model(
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
      // The per-recipient queue is not used by the review notice.
      { add: jest.fn() } as unknown as Queue,
    );
    queue = newQueue();
    notifier = newNotifier(queue);
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await Promise.all(
      queues.map(async q => {
        await q.close();
      }),
    );
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    resendPost.mockReset();
    resendPost.mockResolvedValue({ data: { id: 'msg_test' } });
    await queue.empty();
    await Promise.all([
      userModel.collection.deleteMany({}),
      reviewModel.collection.deleteMany({}),
      establishmentModel.collection.deleteMany({}),
      connection.collection('notifications').deleteMany({}),
      preferencesModel.deleteMany({}),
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

  async function shop(ownerId: Types.ObjectId): Promise<Types.ObjectId> {
    const doc = await establishmentModel.create({
      name: 'Boulangerie Lac',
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

  /** A public review as stored, written without validation or timestamps. */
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
      tags: ['food'],
      status: ReviewStatus.APPROVED,
      isDeleted: false,
      createdAt: now,
      updatedAt: now,
      ...fields,
    });
    return insertedId.toString();
  }

  /** The state a claim leaves when the process dies before the job is queued. */
  const claimedAndOwed = (claimedAgoMs = 10 * MINUTE_MS): Record<string, unknown> => ({
    ownerNotifiedAt: new Date(Date.now() - claimedAgoMs),
    ownerNoticePending: true,
  });

  const stored = async (id: string): Promise<Record<string, unknown> | null> => {
    const doc = await reviewModel.collection.findOne({ _id: new Types.ObjectId(id) });
    return doc;
  };

  const queuedJobs = async (): Promise<number> => {
    const counts = await queue.getJobCounts();
    return counts.waiting + counts.active + counts.delayed;
  };

  /** Processes every queued job with the real processor, on a worker of its own. */
  async function runQueuedJobs(): Promise<void> {
    // Closing a worker whose process() is still starting never resolves.
    if ((await queuedJobs()) === 0) {
      return;
    }
    const worker = newQueue();
    const processor = new ReviewOwnerNoticeProcessor(newNotifier(worker));
    void worker.process(REVIEW_OWNER_NOTICE_JOB, 1, async job => {
      await processor.handle(job as Bull.Job<ReviewOwnerNoticeJob>);
    });
    try {
      await until(async () => (await queuedJobs()) === 0);
    } finally {
      await worker.close();
    }
  }

  const mailedTo = (): string[] =>
    resendPost.mock.calls.map(([, body]) => (body as Mail).to[0] ?? '').sort();
  const idempotencyKeys = (): string[] =>
    resendPost.mock.calls.map(
      ([, , options]) =>
        (options as { headers: Record<string, string> }).headers['Idempotency-Key'] ?? '',
    );

  /** A sweep that runs once the grace a fresh claim is left to its own job has passed. */
  const afterGrace = (): Date => new Date(Date.now() + REVIEW_OWNER_NOTICE_GRACE_MS + 1000);

  it('a notice whose enqueue failed (Redis down) stays owed, and the sweep delivers it once', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const id = await review(establishmentId);
    jest.spyOn(queue, 'add').mockRejectedValueOnce(new Error('connect ECONNREFUSED 6379'));

    await expect(notifier.notifyIfPublic(id)).resolves.toBe(true);
    expect(await queuedJobs()).toBe(0);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: true });

    // Inside the grace a fresh claim is left to its own job.
    await expect(notifier.sendOwed()).resolves.toBe(0);
    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(1);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['owner@lac.tn']);
    const after = await stored(id);
    expect(after?.['ownerNoticePending']).toBe(false);
    expect(after?.['ownerNoticeSentAt']).toBeInstanceOf(Date);

    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
    await runQueuedJobs();
    expect(mailedTo()).toEqual(['owner@lac.tn']);
  });

  it('a crash between the claim and the enqueue is delivered by the sweep', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const id = await review(establishmentId, claimedAndOwed());

    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['owner@lac.tn']);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: false });
  });

  it('the punctual path: a claim queues one job that emails the owner and the manager', async () => {
    const owner = await user({ email: 'owner@lac.tn' });
    const establishmentId = await shop(owner);
    await user({
      email: 'manager@lac.tn',
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: establishmentId,
    });
    const id = await review(establishmentId);

    await notifier.notifyIfPublic(id);
    expect(await queuedJobs()).toBe(1);
    // A fresh claim is left to its job.
    await expect(notifier.sendOwed()).resolves.toBe(0);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['manager@lac.tn', 'owner@lac.tn']);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: false });
  });

  it('two workers sweeping at once, twice, queue one job per review and send once', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    await review(establishmentId, claimedAndOwed());
    const otherWorker = newNotifier(newQueue());

    await Promise.all([
      notifier.sendOwed(),
      otherWorker.sendOwed(),
      notifier.sendOwed(),
      otherWorker.sendOwed(),
    ]);
    expect(await queuedJobs()).toBe(1);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['owner@lac.tn']);
  });

  it('a sent notice is never sent again: not by a sweep, a re-run job or a redelivered event', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const id = await review(establishmentId, claimedAndOwed());
    await notifier.sendOwed();
    await runQueuedJobs();
    expect(mailedTo()).toEqual(['owner@lac.tn']);

    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
    await expect(notifier.deliver(id)).resolves.toBe(false);
    await expect(notifier.notifyIfPublic(id)).resolves.toBe(false);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['owner@lac.tn']);
  });

  it('a recipient whose email failed is retried alone; the one already sent is not mailed again', async () => {
    const owner = await user({ email: 'owner@lac.tn' });
    const establishmentId = await shop(owner);
    await user({
      email: 'manager@lac.tn',
      role: UserRole.LOCATION_MANAGER,
      assignedEstablishmentId: establishmentId,
    });
    const id = await review(establishmentId, claimedAndOwed());
    let failedOnce = false;
    resendPost.mockImplementation(async (_url: string, body: Mail) => {
      await Promise.resolve();
      if (body.to[0] === 'manager@lac.tn' && !failedOnce) {
        failedOnce = true;
        throw new Error('Resend 503');
      }
      return { data: { id: 'msg_test' } };
    });

    // The job's first attempt fails for the manager; Bull retries it.
    await notifier.sendOwed();
    await runQueuedJobs();

    // Three calls: owner, manager (failed), manager (retry). The owner once.
    expect(mailedTo()).toEqual(['manager@lac.tn', 'manager@lac.tn', 'owner@lac.tn']);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: false });
  });

  it('every attempt carries the same provider idempotency key, so a send whose mark was lost is not mailed twice', async () => {
    const owner = await user({ email: 'owner@lac.tn' });
    const establishmentId = await shop(owner);
    const id = await review(establishmentId, claimedAndOwed());
    await notifier.sendOwed();
    await runQueuedJobs();

    // The email went out, then the marks were lost (the process died first).
    await reviewModel.collection.updateOne(
      { _id: new Types.ObjectId(id) },
      {
        $set: { ownerNoticePending: true, ownerNoticeSentTo: [] },
        $unset: { ownerNoticeSentAt: '' },
      },
    );
    // A notice the sweep queued waits before it is taken again (L1-16).
    await notifier.sendOwed(afterGrace());
    await runQueuedJobs();

    // Resend answers the second from its idempotency record instead of mailing.
    const keys = idempotencyKeys();
    expect(keys).toEqual([`review-owner-${id}-${owner.toHexString()}`, keys[0]]);
  });

  it('never for a review older than 30 days: the owed notice is dropped, not sent late', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const tooOld = await review(establishmentId, {
      ...claimedAndOwed(),
      createdAt: new Date(Date.now() - NEW_REVIEW_NOTICE_WINDOW_MS - MINUTE_MS),
    });
    const justInside = await review(establishmentId, {
      ...claimedAndOwed(),
      createdAt: new Date(Date.now() - NEW_REVIEW_NOTICE_WINDOW_MS + 60 * MINUTE_MS),
    });

    // A job that runs before any sweep dropped it does not send it either.
    await expect(notifier.deliver(tooOld)).resolves.toBe(false);
    expect(mailedTo()).toEqual([]);

    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();
    await expect(notifier.deliver(tooOld)).resolves.toBe(false);

    expect(mailedTo()).toEqual(['owner@lac.tn']);
    expect(await stored(justInside)).toMatchObject({ ownerNoticePending: false });
    const dropped = await stored(tooOld);
    expect(dropped?.['ownerNoticePending']).toBe(false);
    expect(dropped?.['ownerNoticeSentAt'] ?? null).toBeNull();
  });

  it('an owed notice waits while its review is not public, and goes out once it is again', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    const id = await review(establishmentId, {
      ...claimedAndOwed(),
      status: ReviewStatus.HIDDEN,
    });

    await expect(notifier.sendOwed()).resolves.toBe(0);
    await expect(notifier.deliver(id)).resolves.toBe(false);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: true });

    await reviewModel.collection.updateOne(
      { _id: new Types.ObjectId(id) },
      { $set: { status: ReviewStatus.APPROVED } },
    );
    await expect(notifier.sendOwed()).resolves.toBe(1);
    await runQueuedJobs();

    expect(mailedTo()).toEqual(['owner@lac.tn']);
  });

  it('a review announced before the owed state existed is never mailed again', async () => {
    const establishmentId = await shop(await user({ email: 'owner@lac.tn' }));
    // The previous version's claim: a date, no owed flag.
    await review(establishmentId, { ownerNotifiedAt: new Date(Date.now() - 10 * MINUTE_MS) });

    await expect(notifier.sendOwed(afterGrace())).resolves.toBe(0);
    expect(await queuedJobs()).toBe(0);
  });

  it('a recipient who cannot be mailed (email turned off) settles the notice instead of retrying it', async () => {
    const quiet = await user({ email: 'quiet@lac.tn' });
    await preferencesModel.create({ userId: quiet, globalEmailEnabled: false });
    const id = await review(await shop(quiet), claimedAndOwed());

    await notifier.sendOwed();
    await runQueuedJobs();

    expect(mailedTo()).toEqual([]);
    expect(await stored(id)).toMatchObject({ ownerNoticePending: false });
  });
});
