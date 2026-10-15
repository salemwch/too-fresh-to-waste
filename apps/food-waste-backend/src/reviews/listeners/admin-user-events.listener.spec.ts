import { Types } from 'mongoose';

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

    it('recomputes every affected shop after a cascade restore', async () => {
      await listener.handleUserRestoredLegacy(
        new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com'),
      );
      expect(refreshedShops()).toEqual([SHOP_A, SHOP_B]);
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

  describe('cascade restore', () => {
    it('should restore only cascade-deleted reviews', async () => {
      const event = new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com');

      await listener.handleUserRestoredLegacy(event);

      expect(mockReviewModel.updateMany).toHaveBeenCalledWith(
        {
          reviewerId: new Types.ObjectId(USER_ID),
          isDeleted: true,
          deletionReason: 'user_account_deleted',
        },
        {
          $set: { isDeleted: false },
          $unset: { deletedAt: 1, deletedBy: 1, deletionReason: 1 },
        },
      );
    });
  });

  describe('moderation-deleted reviews are NOT restored', () => {
    it('should not match moderation-deleted reviews because deletionReason differs', async () => {
      // The query explicitly filters by deletionReason: 'user_account_deleted'
      // Moderation deletions use different reasons like 'Violates community guidelines'
      const event = new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com');

      await listener.handleUserRestoredLegacy(event);

      const updateFilter = mockReviewModel.updateMany.mock.calls[0][0];
      expect(updateFilter.deletionReason).toBe('user_account_deleted');
      // A moderation-deleted review with deletionReason: 'Violates guidelines'
      // would NOT match this filter
    });
  });

  describe('delete → restore lifecycle', () => {
    it('should soft-delete on user deletion and restore on user restoration', async () => {
      const deleteEvent = new AdminUserDeletedEvent(
        USER_ID,
        'admin-1',
        'admin@test.com',
        false,
        'banned',
      );
      const restoreEvent = new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com');

      await listener.handleUserDeletedLegacy(deleteEvent);

      const deleteFilter = mockReviewModel.updateMany.mock.calls[0][0];
      const deleteUpdate = mockReviewModel.updateMany.mock.calls[0][1];
      expect(deleteFilter.reviewerId).toEqual(new Types.ObjectId(USER_ID));
      expect(deleteUpdate.$set.deletionReason).toBe('user_account_deleted');

      mockReviewModel.updateMany.mockClear();
      mockChain.setOptions.mockResolvedValue({ modifiedCount: 2 });
      mockReviewModel.updateMany.mockReturnValue(mockChain);

      await listener.handleUserRestoredLegacy(restoreEvent);

      const restoreFilter = mockReviewModel.updateMany.mock.calls[0][0];
      expect(restoreFilter.deletionReason).toBe('user_account_deleted');
      expect(restoreFilter.isDeleted).toBe(true);
    });
  });
});
