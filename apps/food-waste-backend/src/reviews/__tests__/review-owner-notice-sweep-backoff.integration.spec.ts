/**
 * The new-review email sweep cannot be blocked by notices that always fail
 * (L1-16), against a real MongoDB.
 *
 * The sweep queues at most 100 owed notices per run. It used to take the
 * oldest claims first, and a notice whose delivery keeps failing (one
 * recipient whose provider error persists) stays owed for its 30-day window.
 * So 100 such notices were queued again on every sweep, and every newer owed
 * notice waited behind them for up to 30 days. Now each notice the sweep
 * queues waits longer before the sweep takes it again (doubling from the
 * five-minute grace, at most six hours), and one never swept goes first.
 *
 * Real: ReviewOwnerNotifier's sweep and the review collection with its
 * indexes. Stubbed: the queue, at its boundary. Its `add` records the job
 * and nothing runs it, which is what a job that ran out of attempts leaves
 * (removed on fail, the notice still owed); the durable path with a real Bull
 * queue is review-owner-notice-durability.integration.spec.ts.
 */
import type { ConfigService } from '@nestjs/config';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { NotificationService } from '../../notifications/services/notification.service';
import { UserSchema, type UserDocument } from '../../users/schemas/user.schema';
import {
  REVIEW_OWNER_NOTICE_GRACE_MS,
  ReviewOwnerNotifier,
  type ReviewOwnerNoticeJob,
} from '../review-owner-notifier.service';
import { ReviewSchema, ReviewStatus, type ReviewDocument } from '../schemas/review.schema';

import type { Queue } from 'bull';

const MONGO_URI = requireMongoTestUri();
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;
/** A sweep's batch: one more than this many stuck notices used to block everything newer. */
const SWEEP_BATCH = 100;

describe('ReviewOwnerNotifier.sendOwed - stuck notices cannot block newer ones (real MongoDB)', () => {
  let connection: Connection;
  let reviewModel: Model<ReviewDocument>;
  let notifier: ReviewOwnerNotifier;
  /** Review ids queued, per sweep. */
  let added: string[] = [];
  const NOW = new Date('2026-10-20T12:00:00.000Z');
  const at = (ms: number): Date => new Date(NOW.getTime() + ms);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_owner_sweep_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<ReviewDocument>;
    await reviewModel.init();
    const queue = {
      add: async (_name: string, job: ReviewOwnerNoticeJob) => {
        added.push(job.reviewId);
        await Promise.resolve();
      },
    } as unknown as Queue<ReviewOwnerNoticeJob>;
    notifier = new ReviewOwnerNotifier(
      reviewModel,
      connection.model(
        'Establishment',
        EstablishmentSchema,
      ) as unknown as Model<EstablishmentDocument>,
      connection.model('User', UserSchema) as unknown as Model<UserDocument>,
      {} as NotificationService,
      {} as ConfigService,
      queue,
    );
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    added = [];
    await reviewModel.collection.deleteMany({});
  });

  /** An owed notice, claimed `claimedAgoMs` before NOW. */
  async function owed(claimedAgoMs: number, fields: Record<string, unknown> = {}): Promise<string> {
    const { insertedId } = await reviewModel.collection.insertOne({
      reviewerId: new Types.ObjectId(),
      establishmentId: new Types.ObjectId(),
      orderId: new Types.ObjectId(),
      overallRating: 4,
      status: ReviewStatus.APPROVED,
      isDeleted: false,
      createdAt: at(-claimedAgoMs - MINUTE_MS),
      updatedAt: at(-claimedAgoMs - MINUTE_MS),
      ownerNotifiedAt: at(-claimedAgoMs),
      ownerNoticePending: true,
      ...fields,
    });
    return insertedId.toString();
  }

  async function sweep(when: Date): Promise<string[]> {
    added = [];
    await notifier.sendOwed(when);
    return added;
  }

  it(`${SWEEP_BATCH} notices that always fail do not keep a newer owed notice waiting`, async () => {
    const stuck = new Set<string>();
    for (let i = 0; i < SWEEP_BATCH; i += 1) {
      stuck.add(await owed(2 * HOUR_MS + i * 1000));
    }
    const newer = await owed(10 * MINUTE_MS);

    const first = await sweep(NOW);
    expect(first.every(id => stuck.has(id))).toBe(true);
    expect(first).toHaveLength(SWEEP_BATCH);

    // The stuck ones' jobs ran out of attempts; the next sweep comes by.
    const second = await sweep(at(MINUTE_MS));

    expect(second).toEqual([newer]);
  });

  it('a notice the sweep queued waits longer each time before it is queued again, and is never dropped by it', async () => {
    const id = await owed(10 * MINUTE_MS);
    const swept: number[] = [];
    // A sweep every five minutes for two days.
    for (let t = 0; t <= 48 * HOUR_MS; t += 5 * MINUTE_MS) {
      if ((await sweep(at(t))).includes(id)) {
        swept.push(t / MINUTE_MS);
      }
    }

    // 0, then +5, +10, +20, +40, +80, +160, +320 minutes, then every 6 hours.
    expect(swept.slice(0, 8)).toEqual([0, 5, 15, 35, 75, 155, 315, 635]);
    const gaps = swept.slice(8).map((m, i) => m - (swept[i + 7] ?? 0));
    expect(new Set(gaps)).toEqual(new Set([360]));
    const stored = await reviewModel.collection.findOne({ _id: new Types.ObjectId(id) });
    expect(stored?.['ownerNoticePending']).toBe(true);
  });

  it('a notice never swept goes before one swept already, whatever their claims', async () => {
    const sweptOnce = await owed(3 * HOUR_MS, {
      ownerNoticeSweptCount: 1,
      ownerNoticeNextSweepAt: at(-MINUTE_MS),
    });
    const fresh = await owed(10 * MINUTE_MS);

    expect(await sweep(NOW)).toEqual([fresh, sweptOnce]);
  });

  it('a fresh claim is still left to its own job for the grace', async () => {
    await owed(REVIEW_OWNER_NOTICE_GRACE_MS - MINUTE_MS);

    expect(await sweep(NOW)).toEqual([]);
  });
});
