/**
 * Favorite Domain Events
 * Events emitted by the favorites module for cross-module communication
 *
 * Emitted after the change is committed, once per real change, by every path
 * that adds or removes a favourite (add, toggle, remove by id or by item, and a
 * PUT that changes `isActive`). Nothing has to count from them:
 * `offer.favoriteCount` is moved by FavoritesService in the same transaction
 * as the favourite itself. The offers module used to count from these events
 * as well, which made the count depend on which path was taken.
 *
 * `type` is a FavoriteType value ('offer' | 'establishment' | 'category');
 * `itemId` is the offer's id when `type` is 'offer'.
 *
 * @module common/events
 */

/** A user added an item to their favourites (or brought a removed one back). */
export class FavoriteAddedEvent {
  constructor(
    public readonly favoriteId: string,
    public readonly userId: string,
    public readonly type: string,
    public readonly itemId: string,
    public readonly addedAt: Date,
  ) {}
}

export const FAVORITE_REMOVED_EVENT = 'favorite.removed';

/** A user removed an item from their favourites. */
export class FavoriteRemovedEvent {
  constructor(
    public readonly favoriteId: string,
    public readonly userId: string,
    public readonly type: string,
    public readonly itemId: string,
    public readonly removedAt: Date,
  ) {}
}
