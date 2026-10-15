import { Types } from 'mongoose';

import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

describe('DonationsAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockDonationModel: { updateMany: jest.Mock };
  let mockChain: { setOptions: jest.Mock };

  beforeEach(() => {
    mockChain = { setOptions: jest.fn().mockResolvedValue({ modifiedCount: 5 }) };
    mockDonationModel = {
      updateMany: jest.fn().mockReturnValue(mockChain),
    };
    listener = new AdminUserEventsListener(mockDonationModel as never);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('soft-delete on user deletion', () => {
    it('should soft-delete user donations with admin attribution', async () => {
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await listener.handleUserDeletedLegacy(event);

      expect(mockDonationModel.updateMany).toHaveBeenCalledWith(
        { userId: new Types.ObjectId(USER_ID), isDeleted: { $ne: true } },
        {
          $set: {
            isDeleted: true,
            deletedAt: expect.any(Date),
            deletedBy: 'admin-1',
          },
        },
      );
      expect(mockChain.setOptions).toHaveBeenCalledWith({ includeDeleted: true });
    });

    it('should not throw when database errors occur', async () => {
      mockDonationModel.updateMany.mockReturnValue({
        setOptions: jest.fn().mockRejectedValue(new Error('DB error')),
      });
      const event = new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

      await expect(listener.handleUserDeletedLegacy(event)).resolves.toBeUndefined();
    });
  });

  describe('no restore handler', () => {
    it('should not have a restore method (donations are financial records)', () => {
      expect(
        (listener as unknown as Record<string, unknown>)['handleUserRestoredLegacy'],
      ).toBeUndefined();
    });
  });
});
