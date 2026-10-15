import { Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

describe('LoyaltyAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockLoyaltyModel: { updateOne: jest.Mock };
  let mockHeroWall: { invalidate: jest.Mock };

  beforeEach(() => {
    mockLoyaltyModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    mockHeroWall = { invalidate: jest.fn().mockResolvedValue(undefined) };
    listener = new AdminUserEventsListener(mockLoyaltyModel as never, mockHeroWall as never);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('handleUserDeletedLegacy', () => {
    it('should deactivate loyalty account on user deletion', async () => {
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await listener.handleUserDeletedLegacy(event);

      expect(mockLoyaltyModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), isActive: true },
        { $set: { isActive: false, lastActivity: expect.any(Date) } },
      );
    });

    it('drops the cached Heroes Wall when an account was deactivated', async () => {
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await listener.handleUserDeletedLegacy(event);

      expect(mockHeroWall.invalidate).toHaveBeenCalledTimes(1);
    });

    // The wall reads the user's own status, so the deleted user must leave it
    // whether or not this listener changed a loyalty account.
    it('should not throw when update finds no documents, and still drops the wall', async () => {
      mockLoyaltyModel.updateOne.mockResolvedValue({ modifiedCount: 0 });
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await expect(listener.handleUserDeletedLegacy(event)).resolves.toBeUndefined();
      expect(mockHeroWall.invalidate).toHaveBeenCalledTimes(1);
    });

    it('should not throw when database errors occur, and still drops the wall', async () => {
      mockLoyaltyModel.updateOne.mockRejectedValue(new Error('DB error'));
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await expect(listener.handleUserDeletedLegacy(event)).resolves.toBeUndefined();
      expect(mockHeroWall.invalidate).toHaveBeenCalledTimes(1);
    });
  });

  describe('handleUserRestoredLegacy', () => {
    it('should reactivate loyalty account on user restore', async () => {
      const event = new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com');

      await listener.handleUserRestoredLegacy(event);

      expect(mockLoyaltyModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), isActive: false },
        { $set: { isActive: true, lastActivity: expect.any(Date) } },
      );
      expect(mockHeroWall.invalidate).toHaveBeenCalledTimes(1);
    });
  });

  describe('delete → restore lifecycle', () => {
    it('should deactivate on delete and reactivate on restore', async () => {
      const deleteEvent = new AdminUserDeletedEvent(
        USER_ID,
        'admin-1',
        'admin@test.com',
        false,
        'test',
      );
      const restoreEvent = new AdminUserRestoredEvent(USER_ID, 'admin-1', 'admin@test.com');

      await listener.handleUserDeletedLegacy(deleteEvent);
      expect(mockLoyaltyModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), isActive: true },
        expect.objectContaining({ $set: expect.objectContaining({ isActive: false }) }),
      );

      mockLoyaltyModel.updateOne.mockClear();

      await listener.handleUserRestoredLegacy(restoreEvent);
      expect(mockLoyaltyModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), isActive: false },
        expect.objectContaining({ $set: expect.objectContaining({ isActive: true }) }),
      );
    });
  });
});
