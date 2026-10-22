/**
 * Issue reports in account deletion and in the data export, on a real replica
 * set (`.claude/work/order-issue-reports.md`, Decisions 2026-10-21 backend
 * review).
 *
 * Real code: OrderIssuesPrivacyService, the `admin.user.deleted` listener,
 * PrivacyComplianceService.processDataDeletion / exportUserData, and
 * SupabaseStorageService's private-bucket delete. Stubbed at the boundary only:
 * the Supabase client (an in-memory bucket that can be told to refuse).
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import { OrderIssueReason, OrderIssueStatus, OrderStatus, UserStatus } from '@foodwaste/shared';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { SupabaseStorageService } from '../../common/services/supabase-storage.service';
import { NotificationSchema } from '../../notifications/schemas/notification.schema';
import { OrderSchema } from '../../orders/schemas/order.schema';
import { UserSchema } from '../../users/schemas/user.schema';
import { PrivacyComplianceService } from '../../users/services/privacy-compliance.service';
import { UsersService } from '../../users/user.service';
import { OrderIssuesAdminUserEventsListener } from '../listeners/admin-user-events.listener';
import {
  OrderIssuesPrivacyService,
  PRIVATE_UPLOAD_INTENT_STALE_MS,
} from '../order-issues-privacy.service';
import { OrderIssueSchema, type OrderIssue } from '../schemas/order-issue.schema';
import {
  PrivateUploadIntentSchema,
  type PrivateUploadIntent,
} from '../schemas/private-upload-intent.schema';

const MONGO_URI = requireMongoTestUri();
const BUCKET = 'private-uploads';

describe('Issue reports in deletion and export - against a real MongoDB replica set', () => {
  let connection: Connection;
  let issueModel: Model<OrderIssue>;
  let privacy: OrderIssuesPrivacyService;
  let compliance: PrivacyComplianceService;
  let userModel: Model<Record<string, unknown>>;
  let intentModel: Model<PrivateUploadIntent>;
  const captureMessage = jest.fn<string, unknown[]>(() => '');

  /** The private bucket, in memory. Paths in `refuse` fail to delete. */
  const bucket = new Set<string>();
  const refuse = new Set<string>();
  const supabaseClient = {
    storage: {
      from: (name: string) => ({
        remove: async (paths: string[]) => {
          const blocked = paths.find(p => refuse.has(p));
          if (blocked) {
            const failed = await Promise.resolve({ error: { message: `refused ${blocked}` } });
            return failed;
          }
          for (const path of paths) {
            bucket.delete(`${name}/${path}`);
          }
          const ok = await Promise.resolve({ error: null });
          return ok;
        },
      }),
    },
  };

  const establishmentId = new Types.ObjectId();

  /** A consumer with an order and a report on it (photo optional). */
  const reportOf = async (
    consumerId: Types.ObjectId,
    opts: { photo?: boolean; description?: string | null } = {},
  ): Promise<{ orderId: Types.ObjectId; issueId: Types.ObjectId; photoPath: string | null }> => {
    const orderId = new Types.ObjectId();
    await connection.collection('orders').insertOne({
      _id: orderId,
      orderNumber: `ORD-${orderId.toString().slice(-8)}`,
      customerId: consumerId,
      establishmentId,
      status: OrderStatus.PICKED_UP,
      pickupDetails: { qrCode: `QR-${orderId.toString()}` },
    });
    const photoPath = opts.photo ? `order-issues/${orderId.toString()}/p.webp` : null;
    if (photoPath) {
      bucket.add(`${BUCKET}/${photoPath}`);
    }
    const doc = await issueModel.create({
      orderId,
      consumerId,
      establishmentId,
      reason: OrderIssueReason.FOOD_SAFETY,
      description: opts.description === undefined ? 'Mould on the bread' : opts.description,
      photoPath,
    });
    return { orderId, issueId: doc._id as Types.ObjectId, photoPath };
  };

  const user = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await connection.collection('users').insertOne({
      _id: id,
      firstName: 'Amel',
      lastName: 'Ben Salah',
      email: `u-${id.toString()}@test.local`,
      status: 'active',
      createdAt: new Date(),
    });
    return id;
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `order_issues_privacy_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    issueModel = connection.model('OrderIssue', OrderIssueSchema) as unknown as Model<OrderIssue>;
    const orderModel = connection.model('Order', OrderSchema);
    userModel = connection.model('User', UserSchema) as unknown as Model<Record<string, unknown>>;
    const notificationModel = connection.model('Notification', NotificationSchema);
    intentModel = connection.model(
      'PrivateUploadIntent',
      PrivateUploadIntentSchema,
    ) as unknown as Model<PrivateUploadIntent>;
    for (const m of [issueModel, orderModel, userModel, intentModel] as unknown as Model<never>[]) {
      await m.createCollection();
      await m.syncIndexes();
    }

    const config = { get: (_key: string, fallback?: unknown) => fallback };
    const storage = new SupabaseStorageService(config as never);
    Object.assign(storage, { supabase: supabaseClient, initialized: true });

    privacy = new OrderIssuesPrivacyService(
      issueModel as never,
      orderModel as never,
      userModel as never,
      intentModel as never,
      storage,
      { captureMessage } as never,
    );
    compliance = new PrivacyComplianceService(
      userModel as never,
      connection,
      notificationModel as never,
      config as never,
      privacy,
      // The real close and erasure writes; only the event bus is a stub (the
      // listeners are covered by their own specs).
      new UsersService(
        userModel as never,
        {} as never,
        {} as never,
        {} as never,
        {} as never,
        { emit: jest.fn() } as never,
        {} as never,
      ),
    );
  }, 60_000);

  beforeEach(() => {
    refuse.clear();
    captureMessage.mockClear();
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  describe('erasure', () => {
    it("deletes the consumer's photos and text, keeps the rows, and touches no one else's", async () => {
      const consumer = await user();
      const other = await user();
      const a = await reportOf(consumer, { photo: true });
      const b = await reportOf(consumer, { photo: false });
      const theirs = await reportOf(other, { photo: true });

      const result = await privacy.eraseForConsumer(consumer.toString());

      expect(result).toEqual({ reports: 2, photosDeleted: 1, photosKept: 0 });
      expect(bucket.has(`${BUCKET}/${String(a.photoPath)}`)).toBe(false);
      for (const id of [a.issueId, b.issueId]) {
        const doc = await issueModel.findById(id).lean();
        expect(doc).toMatchObject({
          consumerId: consumer,
          description: null,
          photoPath: null,
          reason: OrderIssueReason.FOOD_SAFETY,
          status: OrderIssueStatus.OPEN,
        });
        expect(doc?.consumerDataErasedAt).toBeInstanceOf(Date);
      }
      // Someone else's report is untouched, photo included.
      expect(await issueModel.findById(theirs.issueId).lean()).toMatchObject({
        description: 'Mould on the bread',
        photoPath: theirs.photoPath,
        consumerDataErasedAt: null,
      });
      expect(bucket.has(`${BUCKET}/${String(theirs.photoPath)}`)).toBe(true);
    });

    it('a photo the bucket refuses keeps its path, and a re-run finishes it', async () => {
      const consumer = await user();
      const kept = await reportOf(consumer, { photo: true });
      const gone = await reportOf(consumer, { photo: true });
      refuse.add(String(kept.photoPath));

      expect(await privacy.eraseForConsumer(consumer.toString())).toEqual({
        reports: 2,
        photosDeleted: 1,
        photosKept: 1,
      });
      expect((await issueModel.findById(kept.issueId).lean())?.photoPath).toBe(kept.photoPath);
      expect((await issueModel.findById(kept.issueId).lean())?.description).toBeNull();
      expect((await issueModel.findById(gone.issueId).lean())?.photoPath).toBeNull();

      refuse.clear();
      // Both reports were cleared by the first run; only the photo is left.
      expect(await privacy.eraseForConsumer(consumer.toString())).toEqual({
        reports: 0,
        photosDeleted: 1,
        photosKept: 0,
      });
      expect((await issueModel.findById(kept.issueId).lean())?.photoPath).toBeNull();
      expect(bucket.has(`${BUCKET}/${String(kept.photoPath)}`)).toBe(false);
    });

    it('a malformed id erases nothing', async () => {
      await expect(privacy.eraseForConsumer('not-an-id')).resolves.toEqual({
        reports: 0,
        photosDeleted: 0,
        photosKept: 0,
      });
    });

    it('account deletion (admin.user.deleted, soft or hard) erases through the listener', async () => {
      const consumer = await user();
      const r = await reportOf(consumer, { photo: true });
      const listener = new OrderIssuesAdminUserEventsListener(privacy);

      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(consumer.toString(), 'system', 'system', false, 'self-service'),
      );

      expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
        description: null,
        photoPath: null,
      });
      expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
    });

    it('the RabbitMQ transport erases too', async () => {
      const consumer = await user();
      const r = await reportOf(consumer, { photo: false });
      const listener = new OrderIssuesAdminUserEventsListener(privacy);

      await expect(
        listener.handleUserDeletedRabbitMQ({
          userId: consumer.toString(),
          adminId: 'a',
          adminEmail: 'a@test.local',
          hardDelete: true,
          deletionReason: 'admin',
        }),
      ).resolves.toBeUndefined();

      expect((await issueModel.findById(r.issueId).lean())?.description).toBeNull();
    });

    it.each(['anonymization', 'soft_delete', 'complete_deletion'] as const)(
      'the privacy route (%s) erases the reports and keeps the account row',
      async deletionType => {
        const consumer = await user();
        const r = await reportOf(consumer, { photo: true });

        await compliance.processDataDeletion(
          consumer.toString(),
          { deletionType, reason: 'Please forget me' } as never,
          '127.0.0.1',
          'jest',
        );

        expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
          consumerId: consumer,
          description: null,
          photoPath: null,
        });
        expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
        // Never removed (orders point at it): closed, or anonymised now.
        expect(await userModel.findById(consumer).lean()).toMatchObject(
          deletionType === 'soft_delete'
            ? { status: UserStatus.DELETED, email: `u-${consumer.toString()}@test.local` }
            : {
                status: UserStatus.ANONYMIZED,
                email: `deleted-${consumer.toString()}@deleted.invalid`,
              },
        );
      },
    );

    it.each([
      [true, true],
      [false, false],
      [undefined, false],
    ])(
      'soft_delete with retainLegalData %s records deletionRequested %s on the account',
      async (retainLegalData, recorded) => {
        const consumer = await user();

        await compliance.processDataDeletion(
          consumer.toString(),
          {
            deletionType: 'soft_delete',
            reason: 'Please forget me',
            ...(retainLegalData === undefined ? {} : { retainLegalData }),
          } as never,
          '127.0.0.1',
          'jest',
        );

        const doc = await connection.collection('users').findOne({ _id: consumer });
        const rights = (
          doc?.['privacySettings'] as { dataSubjectRights?: { deletionRequested?: boolean } }
        )?.dataSubjectRights;
        expect(rights?.deletionRequested ?? false).toBe(recorded);
        expect(doc).toMatchObject({ status: UserStatus.DELETED });
      },
    );

    it('a refused deletion type erases nothing', async () => {
      const consumer = await user();
      const r = await reportOf(consumer, { photo: true });

      await expect(
        compliance.processDataDeletion(
          consumer.toString(),
          { deletionType: 'nonsense', reason: 'x' } as never,
          '127.0.0.1',
          'jest',
        ),
      ).rejects.toThrow();

      expect((await issueModel.findById(r.issueId).lean())?.photoPath).toBe(r.photoPath);
    });
  });

  describe('an erasure that fails during the deletion request', () => {
    /** Makes the next erasure throw at its "clear the text" write. */
    const breakNextErasure = () => {
      const original = issueModel.updateMany.bind(issueModel);
      return jest.spyOn(issueModel, 'updateMany').mockImplementationOnce(((...args: unknown[]) => {
        void original;
        void args;
        throw new Error('primary stepped down');
      }) as never);
    };

    it.each(['soft_delete'] as const)(
      '%s: the account is closed, the request succeeds, and the sweep finishes the erasure',
      async deletionType => {
        const consumer = await user();
        const r = await reportOf(consumer, { photo: false });
        const spy = breakNextErasure();
        try {
          await expect(
            compliance.processDataDeletion(
              consumer.toString(),
              { deletionType, reason: 'Please forget me' } as never,
              '127.0.0.1',
              'jest',
            ),
          ).resolves.toBeDefined();
        } finally {
          spy.mockRestore();
        }
        const account = await userModel.findById(consumer).lean();
        expect(account?.['status']).toBe(UserStatus.DELETED);
        expect((await issueModel.findById(r.issueId).lean())?.description).toBe(
          'Mould on the bread',
        );

        expect((await privacy.sweep()).erasuresCompleted).toBeGreaterThanOrEqual(1);
        expect((await issueModel.findById(r.issueId).lean())?.description).toBeNull();
      },
    );

    it.each(['complete_deletion', 'anonymization'] as const)(
      '%s: refused while the account is still open, so it can be retried',
      async deletionType => {
        const consumer = await user();
        const r = await reportOf(consumer, { photo: false });
        const spy = breakNextErasure();
        try {
          await expect(
            compliance.processDataDeletion(
              consumer.toString(),
              { deletionType, reason: 'x' } as never,
              '127.0.0.1',
              'jest',
            ),
          ).rejects.toThrow('primary stepped down');
        } finally {
          spy.mockRestore();
        }
        const account = await userModel.findById(consumer).lean();
        expect(account).toMatchObject({
          status: 'active',
          email: `u-${consumer.toString()}@test.local`,
        });
        expect((await issueModel.findById(r.issueId).lean())?.description).toBe(
          'Mould on the bread',
        );
      },
    );
  });

  describe('the hourly sweep', () => {
    const closedUser = async (
      status: 'deleted' | 'anonymized',
      closedAgoMs = 60 * 60 * 1000,
    ): Promise<Types.ObjectId> => {
      const id = await user();
      const at = new Date(Date.now() - closedAgoMs);
      await userModel.collection.updateOne(
        { _id: id },
        {
          $set:
            status === 'deleted'
              ? { status: UserStatus.DELETED, deletedAt: at }
              : { status: UserStatus.ANONYMIZED, isAnonymized: true, anonymizedAt: at },
        },
      );
      return id;
    };

    beforeEach(async () => {
      await intentModel.deleteMany({});
    });

    it.each(['deleted', 'anonymized'] as const)(
      'erases a report an account %s still has (stored while it was being closed)',
      async status => {
        const consumer = await closedUser(status);
        const r = await reportOf(consumer, { photo: true });

        const result = await privacy.sweep();

        expect(result.failures).toBe(0);
        expect(result.erasuresCompleted).toBeGreaterThanOrEqual(1);
        expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
          description: null,
          photoPath: null,
        });
        expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
      },
    );

    it('retries a photo the bucket refused at erasure time, and alerts once per pass while it fails', async () => {
      const consumer = await closedUser('deleted');
      const r = await reportOf(consumer, { photo: true });
      refuse.add(String(r.photoPath));

      const first = await privacy.sweep();
      expect(first.failures).toBe(1);
      expect((await issueModel.findById(r.issueId).lean())?.photoPath).toBe(r.photoPath);
      expect(captureMessage).toHaveBeenCalledTimes(1);
      expect(captureMessage.mock.calls[0]?.[3]).toEqual(['private-upload-sweep-failures']);

      refuse.clear();
      captureMessage.mockClear();
      const second = await privacy.sweep();
      expect(second.failures).toBe(0);
      expect((await issueModel.findById(r.issueId).lean())?.photoPath).toBeNull();
      expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
      expect(captureMessage).not.toHaveBeenCalled();
    });

    it('an account closed long ago is erased too (no time limit)', async () => {
      const consumer = await closedUser('deleted', 90 * 24 * 60 * 60 * 1000);
      const r = await reportOf(consumer, { photo: true });
      await privacy.sweep();
      expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
        description: null,
        photoPath: null,
      });
    });

    it('an account row that is gone (complete deletion, hard delete, archive) is treated as closed', async () => {
      const consumer = await user();
      const r = await reportOf(consumer, { photo: true });
      await userModel.deleteOne({ _id: consumer });

      expect((await privacy.sweep()).failures).toBe(0);
      expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
        description: null,
        photoPath: null,
      });
      expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
    });

    it('a photo the bucket refused is still retried after the account row is gone', async () => {
      const consumer = await user();
      const r = await reportOf(consumer, { photo: true });
      refuse.add(String(r.photoPath));
      await privacy.eraseForConsumer(consumer.toString());
      await userModel.deleteOne({ _id: consumer });
      expect((await issueModel.findById(r.issueId).lean())?.photoPath).toBe(r.photoPath);

      refuse.clear();
      await privacy.sweep();
      expect((await issueModel.findById(r.issueId).lean())?.photoPath).toBeNull();
      expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(false);
    });

    it('more closed authors than one lookup holds are all found', async () => {
      // 501 missing authors cross the 500-id lookup chunk.
      const reports = [];
      for (let i = 0; i < 501; i++) {
        reports.push(reportOf(new Types.ObjectId(), { photo: false }));
      }
      const stored = await Promise.all(reports);
      const result = await privacy.sweep();
      expect(result.erasuresCompleted).toBeGreaterThanOrEqual(501);
      const left = await issueModel.countDocuments({
        _id: { $in: stored.map(r => r.issueId) },
        consumerDataErasedAt: null,
      });
      expect(left).toBe(0);
    });

    it('never touches an active account, including one restored after a deletion', async () => {
      const active = await user();
      const restored = await user();
      await userModel.collection.updateOne(
        { _id: restored },
        { $set: { status: 'active', deletedAt: new Date() } },
      );
      const a = await reportOf(active, { photo: true });
      const b = await reportOf(restored, { photo: true });

      await privacy.sweep();

      for (const r of [a, b]) {
        expect(await issueModel.findById(r.issueId).lean()).toMatchObject({
          description: 'Mould on the bread',
          photoPath: r.photoPath,
          consumerDataErasedAt: null,
        });
        expect(bucket.has(`${BUCKET}/${String(r.photoPath)}`)).toBe(true);
      }
    });

    it('an orphan the bucket refuses to delete keeps its intent for the next pass', async () => {
      const path = 'order-issues/x/orphan.webp';
      bucket.add(`${BUCKET}/${path}`);
      await privacy.recordUploadIntent(path);
      refuse.add(path);
      const later = new Date(Date.now() + PRIVATE_UPLOAD_INTENT_STALE_MS + 1000);

      expect(await privacy.sweep(later)).toMatchObject({ orphansDeleted: 0, failures: 1 });
      expect(await intentModel.countDocuments({ path })).toBe(1);

      refuse.clear();
      expect(await privacy.sweep(later)).toMatchObject({ orphansDeleted: 1, failures: 0 });
      expect(await intentModel.countDocuments({ path })).toBe(0);
      expect(bucket.has(`${BUCKET}/${path}`)).toBe(false);
    });

    it('one failing orphan does not stop the others', async () => {
      const paths = ['order-issues/y/a.webp', 'order-issues/y/b.webp', 'order-issues/y/c.webp'];
      for (const path of paths) {
        bucket.add(`${BUCKET}/${path}`);
        await privacy.recordUploadIntent(path);
      }
      refuse.add(paths[1] as string);
      const later = new Date(Date.now() + PRIVATE_UPLOAD_INTENT_STALE_MS + 1000);

      expect(await privacy.sweep(later)).toMatchObject({ orphansDeleted: 2, failures: 1 });
      expect(bucket.has(`${BUCKET}/${paths[0] as string}`)).toBe(false);
      expect(bucket.has(`${BUCKET}/${paths[2] as string}`)).toBe(false);
    });

    it('eraseIfConsumerClosed: active is left alone; closed or missing is erased', async () => {
      const active = await user();
      const closed = await closedUser('anonymized');
      const missing = new Types.ObjectId();
      const reports = await Promise.all([
        reportOf(active, { photo: false }),
        reportOf(closed, { photo: false }),
        reportOf(missing, { photo: false }),
      ]);

      expect(await privacy.eraseIfConsumerClosed(active)).toBe(false);
      expect(await privacy.eraseIfConsumerClosed(closed)).toBe(true);
      expect(await privacy.eraseIfConsumerClosed(missing)).toBe(true);

      const [a, c, m] = await Promise.all(reports.map(r => issueModel.findById(r.issueId).lean()));
      expect(a?.description).toBe('Mould on the bread');
      expect(c?.description).toBeNull();
      expect(m?.description).toBeNull();
    });

    it('its queries are served by indexes, never a collection scan', async () => {
      const plans = [
        await issueModel
          .find({ consumerDataErasedAt: null })
          .select('consumerId')
          .explain('queryPlanner'),
        await issueModel
          .find({ consumerDataErasedAt: { $ne: null }, photoPath: { $type: 'string' } })
          .select('consumerId')
          .explain('queryPlanner'),
        await userModel
          .find({ _id: { $in: [new Types.ObjectId()] } })
          .select('status')
          .explain('queryPlanner'),
        await intentModel
          .find({ createdAt: { $lte: new Date() } })
          .sort({ createdAt: 1 })
          .explain('queryPlanner'),
        await issueModel
          .find({ consumerId: { $in: [new Types.ObjectId()] } })
          .explain('queryPlanner'),
      ];
      for (const plan of plans) {
        expect(JSON.stringify(plan)).not.toContain('COLLSCAN');
      }
    });
  });

  describe('export', () => {
    it("lists the consumer's reports with order number, reason, status, text and whether a photo was attached; no path, no link", async () => {
      const consumer = await user();
      const other = await user();
      const withPhoto = await reportOf(consumer, { photo: true, description: 'Spoiled milk' });
      const noText = await reportOf(consumer, { photo: false, description: null });
      await reportOf(other, { photo: true });

      const rows = await privacy.exportForConsumer(consumer.toString());

      expect(rows).toHaveLength(2);
      expect(rows).toEqual(
        expect.arrayContaining([
          {
            orderNumber: `ORD-${withPhoto.orderId.toString().slice(-8)}`,
            reason: OrderIssueReason.FOOD_SAFETY,
            status: OrderIssueStatus.OPEN,
            description: 'Spoiled milk',
            hadPhoto: true,
            reportedAt: expect.any(Date),
          },
          {
            orderNumber: `ORD-${noText.orderId.toString().slice(-8)}`,
            reason: OrderIssueReason.FOOD_SAFETY,
            status: OrderIssueStatus.OPEN,
            description: null,
            hadPhoto: false,
            reportedAt: expect.any(Date),
          },
        ]),
      );
      expect(JSON.stringify(rows)).not.toContain('order-issues/');
    });

    it('is part of the data export when application data is requested, and absent otherwise', async () => {
      const consumer = await user();
      await reportOf(consumer, { photo: false, description: 'Wrong bag' });

      const full = await compliance.exportUserData(
        consumer.toString(),
        { format: 'json', includeApplicationData: true } as never,
        '127.0.0.1',
        'jest',
      );
      const bare = await compliance.exportUserData(
        consumer.toString(),
        { format: 'json', includeApplicationData: false } as never,
        '127.0.0.1',
        'jest',
      );

      expect(full.applicationData.orderIssues).toEqual([
        expect.objectContaining({ description: 'Wrong bag', reason: OrderIssueReason.FOOD_SAFETY }),
      ]);
      expect(bare.applicationData.orderIssues).toEqual([]);
    });

    it('a malformed id exports nothing', async () => {
      await expect(privacy.exportForConsumer('nope')).resolves.toEqual([]);
    });
  });
});
