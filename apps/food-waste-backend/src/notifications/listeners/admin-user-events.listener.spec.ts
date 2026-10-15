import { Types } from 'mongoose';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

const deleted = (id = USER_ID): AdminUserDeletedEvent =>
  new AdminUserDeletedEvent(id, 'admin-1', 'admin@test.com', false, 'test');
const restored = (id = USER_ID): AdminUserRestoredEvent =>
  new AdminUserRestoredEvent(id, 'admin-1', 'admin@test.com');

/**
 * The update shapes. What they do against real documents (the switches put
 * back exactly, a second delete keeping the first snapshot, an old deletion
 * left alone) is proven in test/flows/admin-user-cascade.integration.spec.ts.
 */
describe('NotificationsAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockPrefModel: { updateOne: jest.Mock };

  beforeEach(() => {
    mockPrefModel = {
      updateOne: jest.fn().mockResolvedValue({ modifiedCount: 1 }),
    };
    listener = new AdminUserEventsListener(mockPrefModel as never);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('on delete', () => {
    it('saves the switches once, then clears device tokens and turns every channel off', async () => {
      await listener.handleUserDeletedLegacy(deleted());

      expect(mockPrefModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID) },
        [
          {
            $set: {
              preDeletionChannels: {
                $ifNull: [
                  '$preDeletionChannels',
                  {
                    globalPushEnabled: '$globalPushEnabled',
                    globalEmailEnabled: '$globalEmailEnabled',
                    globalSmsEnabled: '$globalSmsEnabled',
                  },
                ],
              },
              deviceTokens: { $literal: [] },
              globalPushEnabled: false,
              globalEmailEnabled: false,
              globalSmsEnabled: false,
            },
          },
        ],
      );
    });

    it('does not throw when the database fails', async () => {
      mockPrefModel.updateOne.mockRejectedValue(new Error('DB error'));
      await expect(listener.handleUserDeletedLegacy(deleted())).resolves.toBeUndefined();
    });

    it('refuses an id that is not an ObjectId without touching anything', async () => {
      await expect(listener.handleUserDeletedLegacy(deleted('not-an-id'))).resolves.toBeUndefined();
      expect(mockPrefModel.updateOne).not.toHaveBeenCalled();
    });
  });

  describe('on restore', () => {
    it('puts back the saved switches, only where a deletion saved them, and drops the snapshot', async () => {
      await listener.handleUserRestoredLegacy(restored());

      expect(mockPrefModel.updateOne).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), preDeletionChannels: { $exists: true } },
        [
          {
            $set: {
              globalPushEnabled: { $ifNull: ['$preDeletionChannels.globalPushEnabled', false] },
              globalEmailEnabled: { $ifNull: ['$preDeletionChannels.globalEmailEnabled', true] },
              globalSmsEnabled: { $ifNull: ['$preDeletionChannels.globalSmsEnabled', false] },
            },
          },
          { $unset: 'preDeletionChannels' },
        ],
      );
    });

    it('never forces a channel on: nothing outside the snapshot is set to true', async () => {
      await listener.handleUserRestoredLegacy(restored());
      const pipeline = mockPrefModel.updateOne.mock.calls[0]?.[1] as Array<Record<string, unknown>>;
      expect(JSON.stringify(pipeline)).not.toMatch(/"globalEmailEnabled":true/);
    });

    it('does not throw when the database fails', async () => {
      mockPrefModel.updateOne.mockRejectedValue(new Error('DB error'));
      await expect(listener.handleUserRestoredLegacy(restored())).resolves.toBeUndefined();
    });
  });
});
