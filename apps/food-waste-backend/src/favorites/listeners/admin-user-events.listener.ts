import { Injectable, Logger } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';

import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../common/events/admin-user.events';
import { FavoritesService } from '../favorites.service';

/**
 * A closed account's favourites and lists go off, and come back on a restore.
 * The work is FavoritesService's, the only writer of `offer.favoriteCount`:
 * the counts move with the favourites, in one transaction.
 */
@Injectable()
export class AdminUserEventsListener {
  private readonly logger = new Logger('FavoritesAdminUserEventsListener');

  constructor(private readonly favoritesService: FavoritesService) {}

  // ============================================
  // USER DELETED HANDLERS
  // ============================================

  @OnEvent('admin.user.deleted')
  async handleUserDeletedLegacy(event: AdminUserDeletedEvent): Promise<void> {
    await this.deactivateUserFavorites(event.userId);
  }

  // ============================================
  // USER RESTORED HANDLERS
  // ============================================

  @OnEvent('admin.user.restored')
  async handleUserRestoredLegacy(event: AdminUserRestoredEvent): Promise<void> {
    await this.reactivateUserFavorites(event.userId);
  }

  // ============================================
  // PRIVATE METHODS
  // ============================================

  private async deactivateUserFavorites(userId: string): Promise<void> {
    try {
      // The event carries the id as a string; the service casts it (a Mixed
      // path never matches a string), and one that is not an ObjectId throws
      // into the catch below having touched nothing.
      const { favorites, lists } = await this.favoritesService.closeAccountFavorites(userId);
      if (favorites + lists > 0) {
        this.logger.log(
          `Deactivated ${favorites} favorite(s) and ${lists} list(s) for user ${userId}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to deactivate favorites for user ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  private async reactivateUserFavorites(userId: string): Promise<void> {
    try {
      const { favorites, lists } = await this.favoritesService.reopenAccountFavorites(userId);
      if (favorites + lists > 0) {
        this.logger.log(
          `Reactivated ${favorites} favorite(s) and ${lists} list(s) for user ${userId}`,
        );
      }
    } catch (error) {
      this.logger.error(
        `Failed to reactivate favorites for user ${userId}: ${
          error instanceof Error ? error.message : String(error)
        }`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }
}
