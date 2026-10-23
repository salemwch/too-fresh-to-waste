import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { AdminUserEventsListener } from './admin-user-events.listener';

const USER_ID = '64b7f0c2a1b2c3d4e5f60718';

const deleted = (id = USER_ID): AdminUserDeletedEvent =>
  new AdminUserDeletedEvent(id, 'admin-1', 'admin@test.com', false, 'test');
const restored = (id = USER_ID): AdminUserRestoredEvent =>
  new AdminUserRestoredEvent(id, 'admin-1', 'admin@test.com');

/**
 * The routing: each delivery path hands the user id to FavoritesService, and
 * a failure never escapes into the event bus. What the cascade does to the
 * favourites, the lists and the offers' counts is proven against real
 * documents in src/favorites/__tests__/favorite-account-cascade.integration.spec.ts
 * and test/flows/admin-user-cascade.integration.spec.ts.
 */
describe('FavoritesAdminUserEventsListener', () => {
  let listener: AdminUserEventsListener;
  let favorites: {
    closeAccountFavorites: jest.Mock;
    reopenAccountFavorites: jest.Mock;
  };

  beforeEach(() => {
    favorites = {
      closeAccountFavorites: jest.fn().mockResolvedValue({ favorites: 3, lists: 1 }),
      reopenAccountFavorites: jest.fn().mockResolvedValue({ favorites: 3, lists: 1 }),
    };
    listener = new AdminUserEventsListener(favorites as never);
  });

  afterEach(() => jest.restoreAllMocks());

  describe('on delete', () => {
    it.each([
      [
        'in-process',
        async (l: AdminUserEventsListener) => {
          await l.handleUserDeletedLegacy(deleted());
        },
      ],
      [
        'RabbitMQ (a plain object)',
        async (l: AdminUserEventsListener) => {
          await l.handleUserDeletedRabbitMQ({ ...deleted() });
        },
      ],
    ])('closes the account favourites (%s)', async (_path, deliver) => {
      await expect(deliver(listener)).resolves.toBeUndefined();

      expect(favorites.closeAccountFavorites).toHaveBeenCalledWith(USER_ID);
      expect(favorites.reopenAccountFavorites).not.toHaveBeenCalled();
    });

    it('does not throw when the cascade fails', async () => {
      favorites.closeAccountFavorites.mockRejectedValue(new Error('DB error'));

      await expect(listener.handleUserDeletedLegacy(deleted())).resolves.toBeUndefined();
      await expect(listener.handleUserDeletedRabbitMQ({ ...deleted() })).resolves.toBeUndefined();
    });
  });

  describe('on restore', () => {
    it.each([
      [
        'in-process',
        async (l: AdminUserEventsListener) => {
          await l.handleUserRestoredLegacy(restored());
        },
      ],
      [
        'RabbitMQ (a plain object)',
        async (l: AdminUserEventsListener) => {
          await l.handleUserRestoredRabbitMQ({ ...restored() });
        },
      ],
    ])('reopens the account favourites (%s)', async (_path, deliver) => {
      await expect(deliver(listener)).resolves.toBeUndefined();

      expect(favorites.reopenAccountFavorites).toHaveBeenCalledWith(USER_ID);
      expect(favorites.closeAccountFavorites).not.toHaveBeenCalled();
    });

    it('does not throw when the cascade fails', async () => {
      favorites.reopenAccountFavorites.mockRejectedValue(new Error('DB error'));

      await expect(listener.handleUserRestoredLegacy(restored())).resolves.toBeUndefined();
    });
  });
});
