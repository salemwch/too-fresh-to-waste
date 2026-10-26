/**
 * Restoring an account restores the reviews its deletion hid (L1-15), against
 * a real MongoDB replica set with the one-live-review-per-order index built.
 *
 * Before: one `updateMany` restored them all. When one review's order had
 * since got another live review (the restore had failed once, the customer
 * reviewed the order again, the account was deleted and restored again), the
 * index refused it with E11000 part way: the reviews after it stayed hidden,
 * the catch only logged, and the shops' figures were never recomputed.
 * Now a review whose order already has a live one stays deleted and is
 * logged; every other one comes back, and the shops are recomputed.
 *
 * Not over HTTP: the listener is reached by the in-process
 * `admin.user.restored` event, not by a route of its own. Real: the listener,
 * its models, the index, the shared stats recompute.
 */
import { Logger } from '@nestjs/common';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminUserRestoredEvent } from '../../common/events/admin-user.events';
import {
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import { AdminUserEventsListener } from '../listeners/admin-user-events.listener';
import {
  ONE_LIVE_REVIEW_PER_ORDER_INDEX,
  ReviewSchema,
  type ReviewDocument,
} from '../schemas/review.schema';

const MONGO_URI = requireMongoTestUri();
const CASCADE = 'user_account_deleted';
const FIRST = new Date('2026-09-01T09:00:00.000Z');

type Json = Record<string, unknown>;

describe('Restoring cascade-deleted reviews (real MongoDB, one-live-review-per-order index)', () => {
  let connection: Connection;
  let listener: AdminUserEventsListener;
  let reviewModel: Model<ReviewDocument>;
  let warn: jest.SpyInstance;
  let error: jest.SpyInstance;

  const reviews = () => connection.collection('reviews');
  const shops = () => connection.collection('establishments');

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `review_cascade_restore_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
      autoIndex: false,
    });
    await connection.asPromise();
    reviewModel = connection.model('Review', ReviewSchema) as unknown as Model<ReviewDocument>;
    const establishmentModel = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    await connection.createCollection('reviews');
    await reviews().createIndex(
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.fields,
      ONE_LIVE_REVIEW_PER_ORDER_INDEX.options,
    );
    listener = new AdminUserEventsListener(reviewModel, establishmentModel);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(async () => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    await reviews().deleteMany({});
    await shops().deleteMany({});
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  /** A shop whose stored figures are stale, so a recompute shows. */
  const shop = async (): Promise<Types.ObjectId> => {
    const id = new Types.ObjectId();
    await shops().insertOne({ _id: id, averageRating: 0, totalReviews: 0 });
    return id;
  };
  const figures = async (id: Types.ObjectId): Promise<Json> => {
    const doc = (await shops().findOne({ _id: id })) as Json;
    return { averageRating: doc['averageRating'], totalReviews: doc['totalReviews'] };
  };

  const review = (over: Json = {}): Json => ({
    _id: new Types.ObjectId(),
    reviewerId: new Types.ObjectId(),
    establishmentId: new Types.ObjectId(),
    orderId: new Types.ObjectId(),
    overallRating: 5,
    status: 'approved',
    isDeleted: false,
    createdAt: FIRST,
    updatedAt: FIRST,
    ...over,
  });
  const cascadeDeleted = (over: Json): Json =>
    review({
      isDeleted: true,
      deletedAt: FIRST,
      deletedBy: 'admin-1',
      deletionReason: CASCADE,
      ...over,
    });

  const state = async (id: unknown): Promise<Json> => {
    const doc = (await reviews().findOne({ _id: id as Types.ObjectId })) as Json;
    return { isDeleted: doc['isDeleted'], deletionReason: doc['deletionReason'] };
  };

  const restore = async (userId: Types.ObjectId): Promise<void> => {
    await listener.handleUserRestoredLegacy(
      new AdminUserRestoredEvent(userId.toHexString(), 'admin-1', 'admin@test.tn'),
    );
  };

  it('an order that already has a live review keeps it: that one review stays deleted, the rest come back, the shops are recomputed', async () => {
    const userId = new Types.ObjectId();
    const shopA = await shop();
    const shopB = await shop();
    const takenOrder = new Types.ObjectId();
    // Sorted ids: the conflicting review is restored first, so the old
    // updateMany stopped on it before reaching the others.
    const [idTaken, idA, idB] = [1, 2, 3].map(() => new Types.ObjectId());
    const taken = cascadeDeleted({
      _id: idTaken,
      reviewerId: userId,
      establishmentId: shopA,
      orderId: takenOrder,
      overallRating: 1,
    });
    const backA = cascadeDeleted({
      _id: idA,
      reviewerId: userId,
      establishmentId: shopA,
      overallRating: 4,
    });
    const backB = cascadeDeleted({
      _id: idB,
      reviewerId: userId,
      establishmentId: shopB,
      overallRating: 2,
    });
    // The order's review written while the first was hidden.
    const current = review({ reviewerId: userId, establishmentId: shopA, orderId: takenOrder });
    await reviews().insertMany([taken, backA, backB, current]);

    await restore(userId);

    expect(await state(taken['_id'])).toEqual({ isDeleted: true, deletionReason: CASCADE });
    expect(await state(backA['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    expect(await state(backB['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    expect(await state(current['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    expect(await figures(shopA)).toEqual({ averageRating: 4.5, totalReviews: 2 });
    expect(await figures(shopB)).toEqual({ averageRating: 2, totalReviews: 1 });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      `Kept 1 review(s) of user ${userId.toHexString()} deleted: their order already has a live review: ${String(idTaken)}`,
    );
  });

  it('two hidden reviews of the same order: the first written comes back, the other stays deleted', async () => {
    const userId = new Types.ObjectId();
    const establishmentId = await shop();
    const orderId = new Types.ObjectId();
    const first = cascadeDeleted({
      reviewerId: userId,
      establishmentId,
      orderId,
      createdAt: FIRST,
    });
    const second = cascadeDeleted({
      reviewerId: userId,
      establishmentId,
      orderId,
      overallRating: 1,
      createdAt: new Date(FIRST.getTime() + 1000),
    });
    await reviews().insertMany([second, first]);

    await restore(userId);

    expect(await state(first['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    expect(await state(second['_id'])).toEqual({ isDeleted: true, deletionReason: CASCADE });
    expect(await figures(establishmentId)).toEqual({ averageRating: 5, totalReviews: 1 });
  });

  it('nothing in the way: every cascade-deleted review comes back; one a moderator deleted does not', async () => {
    const userId = new Types.ObjectId();
    const establishmentId = await shop();
    const hidden = [1, 2].map(() => cascadeDeleted({ reviewerId: userId, establishmentId }));
    const moderated = review({
      reviewerId: userId,
      establishmentId,
      isDeleted: true,
      deletionReason: 'Moderator removed',
    });
    await reviews().insertMany([...hidden, moderated]);

    await restore(userId);

    for (const doc of hidden) {
      expect(await state(doc['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    }
    expect(await state(moderated['_id'])).toEqual({
      isDeleted: true,
      deletionReason: 'Moderator removed',
    });
    expect(await figures(establishmentId)).toEqual({ averageRating: 5, totalReviews: 2 });
    expect(warn).not.toHaveBeenCalled();
  });

  it('a live review written between the check and the write: the index refuses that one alone, the rest come back', async () => {
    const userId = new Types.ObjectId();
    const establishmentId = await shop();
    const racedOrder = new Types.ObjectId();
    const raced = cascadeDeleted({ reviewerId: userId, establishmentId, orderId: racedOrder });
    const other = cascadeDeleted({ reviewerId: userId, establishmentId, overallRating: 3 });
    await reviews().insertMany([raced, other]);
    // The order's new review lands right after the listener read which
    // orders already have one.
    const distinct = reviewModel.distinct.bind(reviewModel);
    // Not async: for any other field it hands back the Query, which the listener chains on.
    // eslint-disable-next-line @typescript-eslint/promise-function-async
    jest.spyOn(reviewModel, 'distinct').mockImplementation(((field: string, filter: unknown) => {
      const query = distinct(field, filter as never);
      if (field !== 'orderId') {
        return query;
      }
      return query.then(async (ids: unknown[]) => {
        await reviews().insertOne(
          review({ reviewerId: userId, establishmentId, orderId: racedOrder }),
        );
        return ids;
      });
    }) as never);

    await restore(userId);

    expect(await state(raced['_id'])).toEqual({ isDeleted: true, deletionReason: CASCADE });
    expect(await state(other['_id'])).toEqual({ isDeleted: false, deletionReason: undefined });
    expect(await figures(establishmentId)).toEqual({ averageRating: 4, totalReviews: 2 });
    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      `Kept 1 review(s) of user ${userId.toHexString()} deleted: their order already has a live review: ${String(raced['_id'])}`,
    );
  });

  it('a rerun restores nothing more and changes nothing', async () => {
    const userId = new Types.ObjectId();
    const orderId = new Types.ObjectId();
    await reviews().insertMany([
      cascadeDeleted({ reviewerId: userId, orderId }),
      review({ reviewerId: userId, orderId }),
      cascadeDeleted({ reviewerId: userId }),
    ]);
    await restore(userId);
    const once = await reviews().find({}).sort({ _id: 1 }).toArray();

    await restore(userId);

    expect(await reviews().find({}).sort({ _id: 1 }).toArray()).toEqual(once);
  });
});
