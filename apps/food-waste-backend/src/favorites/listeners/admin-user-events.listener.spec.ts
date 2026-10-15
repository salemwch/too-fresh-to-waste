import { Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';
const REASON = 'user_account_deleted';

const deleted = (id = USER_ID): AdminUserDeletedEvent =>
  new AdminUserDeletedEvent(id, 'admin-1', 'admin@test.com', false, 'test');
const restored = (id = USER_ID): AdminUserRestoredEvent =>
  new AdminUserRestoredEvent(id, 'admin-1', 'admin@test.com');

/**
 * The update shapes. That a favourite the person removed themselves stays
 * removed after a restore is proven against real documents in
 * test/flows/admin-user-cascade.integration.spec.ts.
 */
describe('FavoritesAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockFavoriteModel: { updateMany: jest.Mock };
  let mockFavoriteListModel: { updateMany: jest.Mock };

  beforeEach(() => {
    mockFavoriteModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 3 }),
    };
    mockFavoriteListModel = {
      updateMany: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    listener = new AdminUserEventsListener(
      mockFavoriteModel as never,
      mockFavoriteListModel as never,
    );
  });

  afterEach(() => jest.restoreAllMocks());

  describe('on delete', () => {
    it('switches off favourites and lists, marking them as switched off by the cascade', async () => {
      await listener.handleUserDeletedLegacy(deleted());

      for (const model of [mockFavoriteModel, mockFavoriteListModel]) {
        expect(model.updateMany).toHaveBeenCalledWith(
          { userId: new Types.ObjectId(USER_ID), isActive: true },
          { $set: { isActive: false, deactivationReason: REASON } },
        );
      }
    });

    it('does not throw when the database fails', async () => {
      mockFavoriteModel.updateMany.mockRejectedValue(new Error('DB error'));
      await expect(listener.handleUserDeletedLegacy(deleted())).resolves.toBeUndefined();
    });

    it('refuses an id that is not an ObjectId without touching anything', async () => {
      await expect(listener.handleUserDeletedLegacy(deleted('not-an-id'))).resolves.toBeUndefined();
      expect(mockFavoriteModel.updateMany).not.toHaveBeenCalled();
      expect(mockFavoriteListModel.updateMany).not.toHaveBeenCalled();
    });
  });

  describe('on restore', () => {
    it('brings back only what the cascade switched off, and clears the mark', async () => {
      await listener.handleUserRestoredLegacy(restored());

      for (const model of [mockFavoriteModel, mockFavoriteListModel]) {
        expect(model.updateMany).toHaveBeenCalledWith(
          { userId: new Types.ObjectId(USER_ID), isActive: false, deactivationReason: REASON },
          { $set: { isActive: true }, $unset: { deactivationReason: 1 } },
        );
      }
    });

    it('does not throw when the database fails', async () => {
      mockFavoriteListModel.updateMany.mockRejectedValue(new Error('DB error'));
      await expect(listener.handleUserRestoredLegacy(restored())).resolves.toBeUndefined();
    });
  });
});
