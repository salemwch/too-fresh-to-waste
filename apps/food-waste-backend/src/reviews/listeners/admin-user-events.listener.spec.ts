import { Logger } from '@nestjs/common';
import { mongo, Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

const SHOP_A = '64b7f0c2a1b2c3d4e5f60a01';
const SHOP_B = '64b7f0c2a1b2c3d4e5f60a02';

describe('ReviewsAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockReviewModel: { updateMany: jest.Mock; distinct: jest.Mock; aggregate: jest.Mock };
  let mockEstablishmentModel: { findByIdAndUpdate: jest.Mock };
  let mockChain: { setOptions: jest.Mock };

  beforeEach(() => {
    mockChain = { setOptions: jest.fn().mockResolvedValue({ modifiedCount: 2 }) };
    mockReviewModel = {
      updateMany: jest.fn().mockReturnValue(mockChain),
      distinct: jest.fn().mockReturnValue({
        setOptions: jest.fn().mockResolvedValue([SHOP_A, SHOP_B]),
      }),
      aggregate: jest.fn().mockReturnValue({
        session: jest.fn().mockResolvedValue([{ averageRating: 4.333, totalReviews: 3 }]),
      }),
    };
    mockEstablishmentModel = { findByIdAndUpdate: jest.fn().mockResolvedValue({}) };
    listener = new AdminUserEventsListener(
      mockReviewModel as never,
      mockEstablishmentModel as never,
    );
  });

  /** The shops whose stored rating was rewritten, in call order. */
  const refreshedShops = (): string[] =>
    mockEstablishmentModel.findByIdAndUpdate.mock.calls.map(call => String(call[0]));

  describe('shop ratings follow the cascade', () => {
    it('recomputes every affected shop after a cascade delete', async () => {
      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test'),
      );

      expect(refreshedShops()).toEqual([SHOP_A, SHOP_B]);
      expect(mockEstablishmentModel.findByIdAndUpdate).toHaveBeenCalledWith(
        SHOP_A,
        { averageRating: 4.33, totalReviews: 3 },
        { session: null },
      );
    });

    it('reads the shops before the reviews change, from the same reviews it changes', async () => {
      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test'),
      );
      const [updateFilter] = mockReviewModel.updateMany.mock.calls[0] as [unknown];
      expect(mockReviewModel.distinct).toHaveBeenCalledWith('establishmentId', updateFilter);
      expect(mockReviewModel.distinct.mock.invocationCallOrder[0]).toBeLessThan(
        mockReviewModel.updateMany.mock.invocationCallOrder[0] ?? 0,
      );
    });

    it('recomputes nothing when no review changed', async () => {
      mockChain.setOptions.mockResolvedValue({ modifiedCount: 0 });
      await listener.handleUserDeletedLegacy(
        new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test'),
      );
      expect(mockEstablishmentModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('keeps going when one shop fails to update', async () => {
      mockEstablishmentModel.findByIdAndUpdate
        .mockRejectedValueOnce(new Error('DB error'))
        .mockResolvedValueOnce({});
      await expect(
        listener.handleUserDeletedLegacy(
          new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test'),
        ),
      ).resolves.toBeUndefined();
      expect(refreshedShops()).toEqual([SHOP_A, SHOP_B]);
    });
  });

  afterEach(() => jest.restoreAllMocks());

  describe('cascade delete', () => {
    it('should soft-delete reviews with user_account_deleted reason', async () => {
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await listener.handleUserDeletedLegacy(event);

      expect(mockReviewModel.updateMany).toHaveBeenCalledWith(
        { reviewerId: new Types.ObjectId(USER_ID), isDeleted: { $ne: true } },
        {
          $set: {
            isDeleted: true,
            deletedAt: expect.any(Date),
            deletedBy: 'admin-1',
            deletionReason: 'user_account_deleted',
          },
        },
      );
      expect(mockChain.setOptions).toHaveBeenCalledWith({ includeDeleted: true });
    });
  });

  // What a restore brings back, keeps deleted and recomputes is proven against
  // a real MongoDB with the unique index: review-cascade-restore.integration.spec.ts.
  // Here, only the errors that must not be mistaken for an index refusal.
  describe('cascade restore: an error that is not the index refusing a review', () => {
    const HIDDEN = [
      { _id: new Types.ObjectId('64b7f0c2a1b2c3d4e5f60b01'), orderId: new Types.ObjectId() },
      { _id: new Types.ObjectId('64b7f0c2a1b2c3d4e5f60b02'), orderId: new Types.ObjectId() },
    ];
    let bulkWrite: jest.Mock;
    let errorLog: jest.SpyInstance;

    beforeEach(() => {
      const exec = jest.fn().mockResolvedValue(HIDDEN);
      const chain = {
        setOptions: () => chain,
        sort: () => chain,
        select: () => chain,
        lean: () => ({ exec }),
      };
      Object.assign(mockReviewModel, {
        find: jest.fn().mockReturnValue(chain),
        // Not async: for the shops it hands back a chain, as Mongoose does.
        // eslint-disable-next-line @typescript-eslint/promise-function-async
        distinct: jest.fn((field: string) =>
          field === 'orderId'
            ? Promise.resolve([])
            : { setOptions: jest.fn().mockResolvedValue([SHOP_A]) },
        ),
      });
      bulkWrite = jest.fn();
      (mockReviewModel as unknown as { collection: unknown }).collection = { bulkWrite };
      errorLog = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    });

    const restore = async (): Promise<void> => {
      await listener.handleUserRestoredLegacy(
        new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com'),
      );
    };

    it.each([
      ['a write error other than a duplicate key', [{ code: 121, index: 0, errmsg: 'invalid' }]],
      ['a batch that failed with no write error (write concern)', []],
    ])('%s fails the restore: logged, no shop recomputed', async (_label, writeErrors) => {
      bulkWrite.mockRejectedValue(
        new mongo.MongoBulkWriteError(
          { message: 'bulk write failed', code: 121, writeErrors: writeErrors as never },
          { modifiedCount: 1 } as never,
        ),
      );

      await expect(restore()).resolves.toBeUndefined();

      expect(errorLog).toHaveBeenCalledWith(
        `Failed to restore reviews for user ${USER_ID}`,
        expect.any(mongo.MongoBulkWriteError),
      );
      expect(mockEstablishmentModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('a database error fails the restore: logged, no shop recomputed', async () => {
      bulkWrite.mockRejectedValue(new Error('connection reset'));

      await expect(restore()).resolves.toBeUndefined();

      expect(errorLog).toHaveBeenCalledWith(
        `Failed to restore reviews for user ${USER_ID}`,
        expect.objectContaining({ message: 'connection reset' }),
      );
      expect(mockEstablishmentModel.findByIdAndUpdate).not.toHaveBeenCalled();
    });

    it('each review is written alone, unordered, only while still hidden by the cascade', async () => {
      bulkWrite.mockResolvedValue({ modifiedCount: 2 });

      await restore();

      expect(bulkWrite).toHaveBeenCalledWith(
        HIDDEN.map(({ _id }) => ({
          updateOne: {
            filter: {
              reviewerId: new Types.ObjectId(USER_ID),
              isDeleted: true,
              deletionReason: 'user_account_deleted',
              _id,
            },
            update: {
              $set: { isDeleted: false },
              $unset: { deletedAt: '', deletedBy: '', deletionReason: '' },
            },
          },
        })),
        { ordered: false },
      );
      expect(refreshedShops()).toEqual([SHOP_A]);
    });
  });
});
