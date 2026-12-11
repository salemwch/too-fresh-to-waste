import { Types } from 'mongoose';

import { AdminUserDeletedEvent } from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

/** Events carry the id as a string; the listener must cast it to match stored ObjectIds. */
const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

describe('DonationsAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let mockDonationModel: { updateMany: jest.Mock };
  let mockChain: { setOptions: jest.Mock };
  let allocatePendingForUser: jest.Mock;

  beforeEach(() => {
    mockChain = { setOptions: jest.fn().mockResolvedValue({ modifiedCount: 5 }) };
    mockDonationModel = {
      updateMany: jest.fn().mockReturnValue(mockChain),
    };
    allocatePendingForUser = jest.fn().mockResolvedValue(0);
    listener = new AdminUserEventsListener(
      mockDonationModel as never,
      {
        allocatePendingForUser,
      } as never,
    );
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

  // The allocation itself, against a real replica set:
  // donations/__tests__/donation-choice.integration.spec.ts.
  describe('waiting gifts on user deletion', () => {
    const event = () =>
      new AdminUserDeletedEvent(USER_ID, 'admin-1', 'admin@test.com', false, 'test');

    it('allocates the waiting gifts before soft-deleting them', async () => {
      const order: string[] = [];
      allocatePendingForUser.mockImplementation(async () => {
        order.push('allocate');
        const allocated = await Promise.resolve(2);
        return allocated;
      });
      mockChain.setOptions.mockImplementation(async () => {
        order.push('soft-delete');
        const result = await Promise.resolve({ modifiedCount: 2 });
        return result;
      });

      await listener.handleUserDeletedLegacy(event());

      expect(allocatePendingForUser).toHaveBeenCalledWith(new Types.ObjectId(USER_ID));
      expect(order).toEqual(['allocate', 'soft-delete']);
    });

    it('a failed allocation still soft-deletes (the sweep allocates them at their deadline)', async () => {
      allocatePendingForUser.mockRejectedValue(new Error('write conflict'));

      await expect(listener.handleUserDeletedLegacy(event())).resolves.toBeUndefined();

      expect(mockDonationModel.updateMany).toHaveBeenCalledTimes(1);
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
