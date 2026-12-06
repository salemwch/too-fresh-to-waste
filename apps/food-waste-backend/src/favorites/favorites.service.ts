import {
  Injectable,
  NotFoundException,
  Logger,
  ConflictException,
  HttpException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { ClientSession, FilterQuery, Model, Types, PipelineStage, FlattenMaps } from 'mongoose';

import { FAVORITE_REMOVED_EVENT, FavoriteAddedEvent, FavoriteRemovedEvent } from '../common/events';
import { EventBusService } from '../common/services/event-bus/event-bus.service';
import { QueryOptimizer } from '../common/utils/query-optimization.util';
import { firstShopPhoto } from '../common/utils/shop-photo.util';
import { TimezoneUtil } from '../common/utils/timezone.util';
import {
  EstablishmentDocument,
  EstablishmentStatus,
} from '../establishments/schemas/establishment.schema';
import { OfferPresenter } from '../offers/presenters/offer.presenter';
import { OfferDocument, OfferStatus } from '../offers/schemas/offer.schema';

/**
 * Lean result types for Favorites documents
 * Use these for results from .lean() queries to maintain type safety
 *
 * Note: When using .lean(), Mongoose returns POJO with FlattenMaps type.
 * We use 'unknown' for _id to accept both ObjectId and FlattenMaps variants.
 */
export type FavoriteLean = FlattenMaps<Favorite> & { _id: unknown };
export type FavoriteListLean = FlattenMaps<FavoriteList> & { _id: unknown };

import {
  AddFavoriteDto,
  UpdateFavoriteDto,
  FavoritesFilterDto,
  CreateFavoriteListDto,
  UpdateFavoriteListDto,
  AddToListDto,
  ShareListDto,
  FavoriteCheckResponseDto,
  FavoriteStatsDto,
  RecommendationDto,
  RecommendationsResponseDto,
  TrendItemDto,
  TrendsResponseDto,
  RecommendationFiltersDto,
  TrendsFiltersDto,
} from './dto/favorite.dto';
import {
  FavoriteList,
  FavoriteListDocument,
  ListVisibility,
  ListItem,
} from './schemas/favorite-list.schema';
import { Favorite, FavoriteDocument, FavoriteType } from './schemas/favorite.schema';

import { appError } from '../common/errors';

/**
 * `deactivationReason` of what the account-closure cascade switched off, so
 * its restore brings back those and never one the person removed themselves
 * (removal is also `isActive: false`).
 */
const ACCOUNT_CLOSURE_REASON = 'user_account_deleted';

/**
 * An establishment in these states was never shown to a consumer: approval is
 * what makes one ACTIVE (`EstablishmentManagementService`), and the
 * consumer listings ask for ACTIVE.
 */
const NEVER_APPROVED: readonly EstablishmentStatus[] = [
  EstablishmentStatus.PENDING,
  EstablishmentStatus.REJECTED,
];

/** The marks the account-closure cascade leaves; `$unset` when a favourite turns on. */
const CASCADE_MARKS = { deactivationReason: 1, cascadeCountReleased: 1 } as const;

/**
 * Whether turning this switched-off favourite on (an add, a toggle, a PUT
 * `isActive: true`) adds one to its offer's count. It does, unless the
 * account-closure cascade switched it off before that cascade counted (until
 * 2026-10-23): such a favourite carries the cascade's reason but no
 * `cascadeCountReleased`, its count was never taken down, so raising it would
 * count it twice. `reopenAccountFavorites` applies the same rule.
 *
 * Every path that turns a favourite on also clears both marks
 * (`CASCADE_MARKS`), so a restore arriving later leaves it alone.
 */
function countsWhenTurnedOn(
  row: Pick<Favorite, 'deactivationReason' | 'cascadeCountReleased'> | null,
): boolean {
  return !(row?.deactivationReason === ACCOUNT_CLOSURE_REASON && row.cascadeCountReleased !== true);
}

/**
 * The `$set` of the preferences a PUT sends, one path each. Setting the whole
 * `preferences` object replaced it, and Mongoose filled every preference left
 * out with its default: muting an offer (`{ pushNotifications: false }`) reset
 * its email alerts, days and distance. A list is still replaced as a whole.
 * The keys are safe as paths: the global pipe refuses any the DTO does not
 * declare (`forbidNonWhitelisted`).
 */
function preferencePaths(preferences: UpdateFavoriteDto['preferences']): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(preferences ?? {})
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [`preferences.${key}`, value]),
  );
}

@Injectable()
export class FavoritesService {
  private readonly logger = new Logger(FavoritesService.name);

  constructor(
    @InjectModel(Favorite.name) private readonly favoriteModel: Model<FavoriteDocument>,
    @InjectModel(FavoriteList.name) private readonly favoriteListModel: Model<FavoriteListDocument>,
    @InjectModel('Offer') private readonly offerModel: Model<OfferDocument>,
    @InjectModel('Establishment') private readonly establishmentModel: Model<EstablishmentDocument>,
    private readonly eventBus: EventBusService,
  ) {}

  /**
   * Adds an item, or brings back one that was switched off. Refused for an
   * item no consumer could have seen (`assertCanBeFavorited`). The favourite
   * and `favoriteCount` change in one transaction (`countsWhenTurnedOn` for
   * one the account-closure cascade switched off), and `favorite.added`
   * follows the commit.
   */
  async addFavorite(userId: string, addFavoriteDto: AddFavoriteDto): Promise<FavoriteDocument> {
    try {
      const { type } = addFavoriteDto;
      const owner = new Types.ObjectId(userId);
      const item = new Types.ObjectId(addFavoriteDto.itemId);

      const { favorite, created } = await this.inTransaction(async session => {
        const existing = await this.favoriteModel.findOne(
          { userId: owner, type, itemId: item },
          null,
          { session },
        );
        if (existing?.isActive) {
          throw new ConflictException(appError('FAVORITE_ALREADY_ADDED'));
        }
        await this.assertCanBeFavorited(type, item, session);
        const counts = countsWhenTurnedOn(existing);

        let saved: FavoriteDocument;
        if (existing) {
          // Reactivate existing favorite
          existing.isActive = true;
          existing.addedAt = new Date();
          // Turned on by its owner, so no longer the restore's to bring back.
          existing.deactivationReason = undefined;
          existing.cascadeCountReleased = undefined;
          if (addFavoriteDto.preferences) {
            existing.preferences = {
              notifications: addFavoriteDto.preferences.notifications ?? true,
              emailAlerts: addFavoriteDto.preferences.emailAlerts ?? true,
              pushNotifications: addFavoriteDto.preferences.pushNotifications ?? true,
              preferredTimes: addFavoriteDto.preferences.preferredTimes ?? [],
              preferredDays: addFavoriteDto.preferences.preferredDays ?? [],
              maxDistance: addFavoriteDto.preferences.maxDistance ?? 5,
            };
          }
          saved = await existing.save({ session });
        } else {
          saved = await new this.favoriteModel({
            userId: owner,
            type,
            itemId: item,
            itemName: addFavoriteDto.itemName,
            itemImage: addFavoriteDto.itemImage,
            preferences: addFavoriteDto.preferences
              ? {
                  notifications: addFavoriteDto.preferences.notifications ?? true,
                  emailAlerts: addFavoriteDto.preferences.emailAlerts ?? true,
                  pushNotifications: addFavoriteDto.preferences.pushNotifications ?? true,
                  preferredTimes: addFavoriteDto.preferences.preferredTimes ?? [],
                  preferredDays: addFavoriteDto.preferences.preferredDays ?? [],
                  maxDistance: addFavoriteDto.preferences.maxDistance ?? 5,
                }
              : {
                  notifications: true,
                  emailAlerts: true,
                  pushNotifications: true,
                  preferredTimes: [],
                  preferredDays: [],
                  maxDistance: 5,
                },
            tags: addFavoriteDto.tags ?? [],
            notes: addFavoriteDto.notes,
          }).save({ session });
        }

        if (counts) {
          await this.adjustFavoriteCount(type, item, 1, session);
        }
        return { favorite: saved, created: existing === null };
      });

      if (created) {
        await this.updateInteractionCount(favorite._id.toString());
      }
      await this.publish(
        'favorite.added',
        new FavoriteAddedEvent(
          favorite._id.toString(),
          userId,
          type,
          addFavoriteDto.itemId,
          favorite.addedAt,
        ),
      );

      this.logger.log(
        `Favorite added: ${addFavoriteDto.type} ${addFavoriteDto.itemId} for user ${userId}`,
      );
      return favorite;
    } catch (error) {
      this.logFailure('Error adding favorite', error);
      throw error;
    }
  }

  /**
   * Removes a favourite. Removing one that is already removed succeeds and
   * changes nothing, so a retried request does not count twice.
   */
  async removeFavorite(userId: string, favoriteId: string): Promise<void> {
    try {
      const removed = await this.deactivate({
        _id: new Types.ObjectId(favoriteId),
        userId: new Types.ObjectId(userId),
      });
      if (removed) {
        await this.publishRemoved(removed, userId);
      }

      this.logger.log(`Favorite removed: ${favoriteId} for user ${userId}`);
    } catch (error) {
      this.logFailure('Error removing favorite', error);
      throw error;
    }
  }

  async removeFavoriteByItem(userId: string, type: FavoriteType, itemId: string): Promise<void> {
    try {
      const removed = await this.deactivate({
        userId: new Types.ObjectId(userId),
        type,
        itemId: new Types.ObjectId(itemId),
      });
      if (removed) {
        await this.publishRemoved(removed, userId);
      }

      this.logger.log(`Favorite removed: ${type} ${itemId} for user ${userId}`);
    } catch (error) {
      this.logFailure('Error removing favorite by item', error);
      throw error;
    }
  }

  /**
   * Updates a favourite's settings. An `isActive` that changes the state is an
   * add or a removal like any other: refused, when it turns the favourite on,
   * for an item no consumer could have seen, and counted once either way.
   * Only the preferences sent change (`preferencePaths`), so muting one offer
   * keeps its other settings.
   */
  async updateFavorite(
    userId: string,
    favoriteId: string,
    updateDto: UpdateFavoriteDto,
  ): Promise<FavoriteDocument> {
    try {
      const { isActive, preferences, ...settings } = updateDto;
      const filter = { _id: new Types.ObjectId(favoriteId), userId: new Types.ObjectId(userId) };

      const { favorite, turnedTo } = await this.inTransaction(async session => {
        const before = await this.favoriteModel
          .findOne(
            filter,
            { type: 1, itemId: 1, isActive: 1, deactivationReason: 1, cascadeCountReleased: 1 },
            { session },
          )
          .lean();
        if (!before) {
          throw new NotFoundException(appError('FAVORITE_NOT_FOUND'));
        }

        const flips = isActive !== undefined && isActive !== before.isActive;
        const turnsOn = flips && isActive;
        if (turnsOn) {
          await this.assertCanBeFavorited(before.type, before.itemId, session);
        }

        const now = new Date();
        const updated = await this.favoriteModel.findOneAndUpdate(
          filter,
          {
            $set: {
              ...settings,
              ...preferencePaths(preferences),
              ...(isActive !== undefined ? { isActive } : {}),
              ...(turnsOn ? { addedAt: now } : {}),
              lastInteraction: now,
            },
            ...(turnsOn ? { $unset: CASCADE_MARKS } : {}),
            $inc: { interactionCount: 1 },
          },
          { new: true, session },
        );
        if (!updated) {
          throw new NotFoundException(appError('FAVORITE_NOT_FOUND'));
        }

        if (turnsOn ? countsWhenTurnedOn(before) : flips) {
          await this.adjustFavoriteCount(before.type, before.itemId, turnsOn ? 1 : -1, session);
        }
        return { favorite: updated, turnedTo: flips ? isActive : undefined };
      });

      if (turnedTo === true) {
        await this.publish(
          'favorite.added',
          new FavoriteAddedEvent(
            favorite._id.toString(),
            userId,
            favorite.type,
            favorite.itemId.toString(),
            favorite.addedAt,
          ),
        );
      } else if (turnedTo === false) {
        await this.publishRemoved(favorite, userId);
      }

      this.logger.log(`Favorite updated: ${favoriteId} for user ${userId}`);
      return favorite;
    } catch (error) {
      this.logFailure('Error updating favorite', error);
      throw error;
    }
  }

  // ─── Favourite state: the one place that adds, removes and counts ───────

  /**
   * Refuses to favourite an offer or establishment no consumer could have
   * seen: one that does not exist, was deleted (soft delete, `isDeleted`), or
   * never went public - an offer still in draft (where every offer starts), an
   * establishment never approved (pending, rejected). Each gets the 404 an
   * unknown id gets, so the answer says nothing about what exists.
   *
   * An item that was public once stays favouritable: an offer sold out,
   * expired, cancelled, suspended or switched off by its merchant, an
   * establishment suspended or inactive. People keep those hearts. A category
   * has no collection to look in. Removing is never gated: a user must be able
   * to clear a favourite whose item is gone.
   */
  private async assertCanBeFavorited(
    type: FavoriteType,
    itemId: Types.ObjectId,
    session: ClientSession,
  ): Promise<void> {
    const live = { _id: itemId, isDeleted: { $ne: true } };
    if (type === FavoriteType.OFFER) {
      const offer = await this.offerModel
        .exists({ ...live, status: { $ne: OfferStatus.DRAFT } })
        .session(session);
      if (offer === null) {
        throw new NotFoundException(appError('OFFER_NOT_FOUND'));
      }
    } else if (type === FavoriteType.ESTABLISHMENT) {
      const establishment = await this.establishmentModel
        .exists({ ...live, status: { $nin: NEVER_APPROVED } })
        .session(session);
      if (establishment === null) {
        throw new NotFoundException(appError('ESTABLISHMENT_NOT_FOUND'));
      }
    }
  }

  /**
   * Moves `offer.favoriteCount` with the favourite's own change, in the same
   * transaction, so it moves exactly once per add or removal whichever path
   * made it. This is its only writer: the offers module no longer counts from
   * `favorite.added` / `favorite.removed`.
   *
   * `updateOne` also reaches a deleted offer (the soft-delete filter is on
   * finds), so removing the favourite of a deleted offer still leaves a right
   * count should the offer be restored. A count never goes below 0: `$inc`
   * skips the schema's `min`, and counts kept before this fix can be short.
   *
   * Establishments carry no favoriteCount.
   */
  private async adjustFavoriteCount(
    type: FavoriteType,
    itemId: Types.ObjectId,
    delta: 1 | -1,
    session: ClientSession,
  ): Promise<void> {
    if (type !== FavoriteType.OFFER) {
      return;
    }
    const filter = delta < 0 ? { _id: itemId, favoriteCount: { $gt: 0 } } : { _id: itemId };
    await this.offerModel.updateOne(filter, { $inc: { favoriteCount: delta } }, { session });
  }

  /**
   * `adjustFavoriteCount` for many favourites at once: their offers' counts,
   * aggregated per offer, in one bulkWrite. Other types carry no count.
   *
   * Lowering uses the same clamp, never below 0: `$max(0, count - n)`, which
   * for n = 1 is the `favoriteCount > 0` filter adjustFavoriteCount uses. A
   * plain `$inc: -n` would take a short count negative.
   */
  private async adjustFavoriteCounts(
    favorites: ReadonlyArray<{ type: FavoriteType; itemId: Types.ObjectId }>,
    direction: 1 | -1,
    session: ClientSession,
  ): Promise<void> {
    const perOffer = new Map<string, { itemId: Types.ObjectId; n: number }>();
    for (const { type, itemId } of favorites) {
      // `itemId` is a Mixed path: a row written outside this service could
      // hold no id at all, and must not abort the whole cascade.
      if (type !== FavoriteType.OFFER || itemId === null || itemId === undefined) {
        continue;
      }
      const key = String(itemId);
      const entry = perOffer.get(key);
      if (entry) {
        entry.n += 1;
      } else {
        perOffer.set(key, { itemId, n: 1 });
      }
    }
    if (perOffer.size === 0) {
      return;
    }

    const ops = [...perOffer.values()].map(({ itemId, n }) =>
      direction > 0
        ? { updateOne: { filter: { _id: itemId }, update: { $inc: { favoriteCount: n } } } }
        : {
            updateOne: {
              filter: { _id: itemId, favoriteCount: { $gt: 0 } },
              update: [
                { $set: { favoriteCount: { $max: [0, { $subtract: ['$favoriteCount', n] }] } } },
              ],
            },
          },
    );
    await this.offerModel.bulkWrite(ops, { session, ordered: false });
  }

  // ─── Account closure: the admin.user.deleted / restored cascade ─────────

  /**
   * Switches off a closed account's active favourites and lists, and takes
   * its offer favourites out of `favoriteCount`, in one transaction. Each
   * favourite is marked (`deactivationReason`, `cascadeCountReleased`) so
   * `reopenAccountFavorites` brings back these and never one the person had
   * removed themselves.
   *
   * The counts follow exactly the favourites this call switched off: two
   * deliveries of the same event at once conflict, the driver retries the
   * loser, and its retry finds nothing left on. An id that is not an ObjectId
   * throws before anything is read.
   */
  async closeAccountFavorites(userId: string): Promise<{ favorites: number; lists: number }> {
    const owner = new Types.ObjectId(userId);
    const result = await this.inTransaction(async session => {
      const on = await this.favoriteModel
        .find({ userId: owner, isActive: true }, { type: 1, itemId: 1 }, { session })
        .lean();
      if (on.length > 0) {
        await this.favoriteModel.updateMany(
          { _id: { $in: on.map(f => f._id) }, isActive: true },
          {
            $set: {
              isActive: false,
              deactivationReason: ACCOUNT_CLOSURE_REASON,
              cascadeCountReleased: true,
            },
          },
          { session },
        );
        await this.adjustFavoriteCounts(on, -1, session);
      }
      const lists = await this.favoriteListModel.updateMany(
        { userId: owner, isActive: true },
        { $set: { isActive: false, deactivationReason: ACCOUNT_CLOSURE_REASON } },
        { session },
      );
      return { favorites: on.length, lists: lists.modifiedCount };
    });
    return result;
  }

  /**
   * Brings back what `closeAccountFavorites` switched off, and only that, in
   * one transaction, putting back the count of each favourite it had taken
   * out. A favourite switched off by the cascade before it counted has no
   * `cascadeCountReleased`: its count was never lowered, so it is not raised.
   */
  async reopenAccountFavorites(userId: string): Promise<{ favorites: number; lists: number }> {
    const owner = new Types.ObjectId(userId);
    const switchedOff = {
      userId: owner,
      isActive: false,
      deactivationReason: ACCOUNT_CLOSURE_REASON,
    };
    const result = await this.inTransaction(async session => {
      const off = await this.favoriteModel
        .find(switchedOff, { type: 1, itemId: 1, cascadeCountReleased: 1 }, { session })
        .lean();
      if (off.length > 0) {
        await this.favoriteModel.updateMany(
          { _id: { $in: off.map(f => f._id) }, ...switchedOff },
          { $set: { isActive: true }, $unset: CASCADE_MARKS },
          { session },
        );
        await this.adjustFavoriteCounts(
          off.filter(f => f.cascadeCountReleased === true),
          1,
          session,
        );
      }
      const lists = await this.favoriteListModel.updateMany(
        switchedOff,
        { $set: { isActive: true }, $unset: { deactivationReason: 1 } },
        { session },
      );
      return { favorites: off.length, lists: lists.modifiedCount };
    });
    return result;
  }

  /**
   * Turns one favourite off. Returns it when it was on, null when it was
   * already off; throws FAVORITE_NOT_FOUND when there is no such favourite.
   */
  private async deactivate(
    filter: FilterQuery<FavoriteDocument>,
  ): Promise<FavoriteDocument | null> {
    const removed = await this.inTransaction(async session => {
      const turnedOff = await this.favoriteModel.findOneAndUpdate(
        { ...filter, isActive: true },
        { $set: { isActive: false } },
        { new: true, session },
      );
      if (turnedOff) {
        await this.adjustFavoriteCount(turnedOff.type, turnedOff.itemId, -1, session);
        return turnedOff;
      }
      const exists = await this.favoriteModel.exists(filter).session(session);
      if (exists === null) {
        throw new NotFoundException(appError('FAVORITE_NOT_FOUND'));
      }
      return null;
    });
    return removed;
  }

  /**
   * Runs `work` in a transaction, retried by the driver on a transient error
   * (two writes to the same favourite at once). Anything published from
   * inside would be published once per attempt, so events go after it.
   */
  private async inTransaction<T>(work: (session: ClientSession) => Promise<T>): Promise<T> {
    const session = await this.favoriteModel.db.startSession();
    try {
      // Driver 6 resolves withTransaction with the callback's value.
      const result = await session.withTransaction(async () => {
        const value = await work(session);
        return value;
      });
      return result;
    } finally {
      await session.endSession();
    }
  }

  private async publishRemoved(favorite: FavoriteDocument, userId: string): Promise<void> {
    await this.publish(
      FAVORITE_REMOVED_EVENT,
      new FavoriteRemovedEvent(
        favorite._id.toString(),
        userId,
        favorite.type,
        favorite.itemId.toString(),
        new Date(),
      ),
    );
  }

  /** After the commit: the change stands whether or not a listener hears of it. */
  private async publish(
    name: 'favorite.added' | typeof FAVORITE_REMOVED_EVENT,
    event: FavoriteAddedEvent | FavoriteRemovedEvent,
  ): Promise<void> {
    try {
      await this.eventBus.emit(name, event);
    } catch (error) {
      this.logFailure(`Failed to emit ${name} event`, error);
    }
  }

  /** A refusal (404, 409) is an answer, not a failure: only the rest is logged. */
  private logFailure(context: string, error: unknown): void {
    if (error instanceof HttpException) {
      return;
    }
    this.logger.error(
      `${context}: ${error instanceof Error ? error.message : 'Unknown error'}`,
      error instanceof Error ? error.stack : undefined,
    );
  }

  async getUserFavorites(
    userId: string,
    filters: FavoritesFilterDto,
  ): Promise<{
    favorites: (Omit<FavoriteLean, 'itemId'> & { itemId: unknown })[];
    total: number;
    page: number;
    totalPages: number;
    hasNext: boolean;
    hasPrev: boolean;
  }> {
    try {
      this.logger.log(
        `🔍 [getUserFavorites] START | userId: ${userId} | filters: ${JSON.stringify(filters)}`,
      );

      const query: Record<string, unknown> = {
        userId: new Types.ObjectId(userId),
        isActive: filters.isActive ?? true,
      };

      if (filters.type !== null && filters.type !== undefined) {
        query['type'] = filters.type;
      }

      if (filters.tag) {
        query['tags'] = { $in: [filters.tag] };
      }

      this.logger.log(`🔍 [getUserFavorites] Query: ${JSON.stringify(query)}`);

      const page = filters.page ?? 1;
      const limit = filters.limit ?? 20;
      const skip = (page - 1) * limit;

      const [favorites, total] = await Promise.all([
        this.favoriteModel
          .find(query)
          .select(
            'userId type itemId itemName itemImage addedAt interactionCount lastInteraction isActive tags',
          )
          .sort(filters.sortBy ?? '-addedAt')
          .skip(skip)
          .limit(limit)
          .lean()
          .exec(),
        this.favoriteModel.countDocuments(query),
      ]);

      this.logger.log(
        `✅ [getUserFavorites] RESULT | total: ${total} | favoritesCount: ${favorites.length} | page: ${page}`,
      );

      // Batch-fetch all referenced items via aggregate $lookup (replaces N+1 loop)
      // Before: 20 favorites × 3 queries each = 60 DB round-trips
      // After:  2 aggregates total (offers + establishments)
      const offerItemIds = favorites
        .filter(f => f.type === FavoriteType.OFFER)
        .map(f => new Types.ObjectId(String(f.itemId)));

      const establishmentItemIds = favorites
        .filter(f => f.type === FavoriteType.ESTABLISHMENT)
        .map(f => new Types.ObjectId(String(f.itemId)));

      const [batchedOffers, batchedEstablishments] = await Promise.all([
        offerItemIds.length > 0
          ? this.offerModel.aggregate([
              { $match: { _id: { $in: offerItemIds } } },
              {
                $lookup: {
                  from: 'establishments',
                  let: { estId: '$establishmentId' },
                  pipeline: [
                    { $match: { $expr: { $eq: ['$_id', '$$estId'] } } },
                    {
                      $project: {
                        _id: 1,
                        name: 1,
                        type: 1,
                        averageRating: 1,
                        totalReviews: 1,
                        image: firstShopPhoto('$images'),
                      },
                    },
                  ],
                  as: 'establishmentId',
                },
              },
              { $unwind: { path: '$establishmentId', preserveNullAndEmptyArrays: true } },
              {
                $lookup: {
                  from: 'users',
                  let: { merId: '$merchantId' },
                  pipeline: [
                    { $match: { $expr: { $eq: ['$_id', '$$merId'] } } },
                    { $project: { _id: 1, profileImage: 1 } },
                  ],
                  as: 'merchantId',
                },
              },
              { $unwind: { path: '$merchantId', preserveNullAndEmptyArrays: true } },
            ])
          : [],
        establishmentItemIds.length > 0
          ? this.establishmentModel.aggregate([{ $match: { _id: { $in: establishmentItemIds } } }])
          : [],
      ]);

      // O(1) lookup maps
      const offerMap = new Map(
        batchedOffers.map((o: Record<string, unknown>) => [String(o['_id']), o]),
      );
      const estMap = new Map(
        batchedEstablishments.map((e: Record<string, unknown>) => [String(e['_id']), e]),
      );

      // Map favorites to populated data
      const populatedFavorites = favorites.map(favorite => {
        let populatedItem:
          ReturnType<typeof OfferPresenter.toCardDto> | Record<string, unknown> | null = null;

        try {
          if (favorite.type === FavoriteType.OFFER) {
            const offer = offerMap.get(String(favorite.itemId));
            if (offer) {
              populatedItem = OfferPresenter.toCardDto(
                offer as Parameters<typeof OfferPresenter.toCardDto>[0],
                undefined,
                true,
              );
            } else {
              this.logger.warn(
                `[getUserFavorites] Offer not found for favorite: ${String(favorite._id)}, offerId: ${String(favorite.itemId)}`,
              );
            }
          } else if (favorite.type === FavoriteType.ESTABLISHMENT) {
            populatedItem = estMap.get(String(favorite.itemId)) ?? null;
          }
        } catch (error) {
          this.logger.warn(
            `Failed to populate ${favorite.type} ${String(favorite.itemId)}: ${error instanceof Error ? error.message : 'Unknown'}`,
          );
        }

        return {
          ...favorite,
          itemId: populatedItem ?? favorite.itemId,
        };
      });

      // Post-lookup filter by establishment type (when provided)
      // Rationale: establishmentType lives on the joined establishment doc, so we filter after $lookup population
      // We use the original favorites array to get the raw itemId (MongoDB ObjectId) for lookup
      let filteredFavorites = populatedFavorites;
      let filteredTotal = total;

      if (filters.establishmentType !== null && filters.establishmentType !== undefined) {
        const targetType = filters.establishmentType;
        filteredFavorites = populatedFavorites.filter((_fav, index) => {
          const originalFavorite = favorites[index];
          if (!originalFavorite) {
            return false;
          }

          if (originalFavorite.type === FavoriteType.OFFER) {
            // Lookup the raw aggregated offer by the original itemId
            const offer = offerMap.get(String(originalFavorite.itemId));
            if (offer) {
              const estRef = offer['establishmentId'] as Record<string, unknown> | undefined;
              const estType = estRef?.['type'];
              return estType === targetType;
            }
            return false;
          }

          if (originalFavorite.type === FavoriteType.ESTABLISHMENT) {
            const est = estMap.get(String(originalFavorite.itemId));
            return est ? est['type'] === targetType : false;
          }

          return false;
        });
        filteredTotal = filteredFavorites.length;
      }

      const paginationMeta = QueryOptimizer.getPaginationMeta(filteredTotal, page, limit);
      return {
        favorites: filteredFavorites,
        total: paginationMeta.total,
        page: paginationMeta.page,
        totalPages: paginationMeta.totalPages,
        hasNext: paginationMeta.hasNext,
        hasPrev: paginationMeta.hasPrev,
      };
    } catch (error) {
      this.logger.error(
        `Error fetching user favorites: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * The caller's own active favourite of one item: its id and whether its push
   * alerts are on. A favourite stored without `preferences.pushNotifications`
   * reads as on, the schema default the engine applies too.
   *
   * A failure is thrown, never answered as `{ isFavorite: false }`: the app
   * reads this before replaying a queued favourite, and a false "not a
   * favourite" would make it drop a queued removal as already done (mobile
   * `favoritesService.setFavorite`).
   */
  async checkIsFavorite(
    userId: string,
    type: FavoriteType,
    itemId: string,
  ): Promise<FavoriteCheckResponseDto> {
    const favorite = await this.favoriteModel
      .findOne(
        {
          userId: new Types.ObjectId(userId),
          type,
          itemId: new Types.ObjectId(itemId),
          isActive: true,
        },
        { _id: 1, 'preferences.pushNotifications': 1 },
      )
      .lean<{ _id: Types.ObjectId; preferences?: { pushNotifications?: boolean } }>();

    if (favorite === null) {
      return { isFavorite: false };
    }
    return {
      isFavorite: true,
      favoriteId: favorite._id.toHexString(),
      pushNotifications: favorite.preferences?.pushNotifications !== false,
    };
  }

  async createFavoriteList(
    userId: string,
    createDto: CreateFavoriteListDto,
  ): Promise<FavoriteListDocument> {
    try {
      const existingList = await this.favoriteListModel.findOne({
        userId: new Types.ObjectId(userId),
        name: createDto.name,
        isActive: true,
      });

      if (existingList) {
        throw new ConflictException(appError('FAVORITE_LIST_NAME_TAKEN'));
      }

      const favoriteList = new this.favoriteListModel({
        userId: new Types.ObjectId(userId),
        ...createDto,
      });

      const saved = await favoriteList.save();
      this.logger.log(`Favorite list created: ${createDto.name} for user ${userId}`);
      return saved;
    } catch (error) {
      this.logger.error(
        `Error creating favorite list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Get user's favorite lists with enterprise-grade pagination
   * ⚠️ CRITICAL FIX: Added pagination to prevent loading 1000s of lists
   *
   * @param userId - User ID
   * @param page - Page number (1-indexed)
   * @param limit - Items per page (max 100)
   * @returns Paginated favorite lists with total count
   */
  async getUserFavoriteLists(
    userId: string,
    page: number = 1,
    limit: number = 20,
  ): Promise<{ lists: FavoriteListLean[]; total: number }> {
    try {
      // ✅ ENTERPRISE: DOS protection - limit max page size
      const safeLimit = Math.min(limit, 100);
      const skip = (page - 1) * safeLimit;

      const query = {
        userId: new Types.ObjectId(userId),
        isActive: true,
      };

      const [lists, total] = await Promise.all([
        this.favoriteListModel
          .find(query)
          .select(
            'name description visibility items.length shareCount viewCount createdAt updatedAt',
          ) // ✅ Only essential fields
          .sort({ createdAt: -1 })
          .skip(skip)
          .limit(safeLimit)
          .lean() // ✅ ENTERPRISE: 50% memory reduction
          .exec(),
        this.favoriteListModel.countDocuments(query),
      ]);

      return { lists, total };
    } catch (error) {
      this.logger.error(
        `Error fetching user favorite lists: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async getFavoriteList(userId: string, listId: string): Promise<FavoriteListLean> {
    try {
      // Single aggregate pipeline resolves polymorphic items.itemId via dual $lookup
      const pipeline: PipelineStage[] = [
        {
          $match: {
            _id: new Types.ObjectId(listId),
            $or: [
              { userId: new Types.ObjectId(userId) },
              { sharedWith: { $in: [new Types.ObjectId(userId)] } },
              { visibility: ListVisibility.PUBLIC },
            ],
          },
        },
        { $limit: 1 },
        // Lookup all offers whose _id appears in items.itemId
        {
          $lookup: {
            from: 'offers',
            let: { itemIds: '$items.itemId' },
            pipeline: [{ $match: { $expr: { $in: ['$_id', '$$itemIds'] } } }],
            as: '_offerLookup',
          },
        },
        // Lookup all establishments whose _id appears in items.itemId
        {
          $lookup: {
            from: 'establishments',
            let: { itemIds: '$items.itemId' },
            pipeline: [{ $match: { $expr: { $in: ['$_id', '$$itemIds'] } } }],
            as: '_establishmentLookup',
          },
        },
        // Resolve each item's itemId to the matched document
        {
          $addFields: {
            items: {
              $map: {
                input: '$items',
                as: 'item',
                in: {
                  $mergeObjects: [
                    '$$item',
                    {
                      itemId: {
                        $let: {
                          vars: {
                            offerMatch: {
                              $arrayElemAt: [
                                {
                                  $filter: {
                                    input: '$_offerLookup',
                                    as: 'o',
                                    cond: { $eq: ['$$o._id', '$$item.itemId'] },
                                  },
                                },
                                0,
                              ],
                            },
                            estMatch: {
                              $arrayElemAt: [
                                {
                                  $filter: {
                                    input: '$_establishmentLookup',
                                    as: 'e',
                                    cond: { $eq: ['$$e._id', '$$item.itemId'] },
                                  },
                                },
                                0,
                              ],
                            },
                          },
                          in: {
                            $ifNull: ['$$offerMatch', { $ifNull: ['$$estMatch', '$$item.itemId'] }],
                          },
                        },
                      },
                    },
                  ],
                },
              },
            },
          },
        },
        // Remove temporary lookup arrays
        { $project: { _offerLookup: 0, _establishmentLookup: 0 } },
      ];

      const [list] = await this.favoriteListModel.aggregate<FavoriteListLean>(pipeline);

      if (!list) {
        throw new NotFoundException(appError('FAVORITE_LIST_NOT_FOUND'));
      }

      // Update view count and last accessed (separate write)
      await this.favoriteListModel.findByIdAndUpdate(listId, {
        $inc: { viewCount: 1 },
        $set: {
          lastAccessedAt: new Date(),
          lastAccessedBy: new Types.ObjectId(userId),
        },
      });

      return list;
    } catch (error) {
      this.logger.error(
        `Error fetching favorite list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async updateFavoriteList(
    userId: string,
    listId: string,
    updateDto: UpdateFavoriteListDto,
  ): Promise<FavoriteListDocument> {
    try {
      const list = await this.favoriteListModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(listId),
          userId: new Types.ObjectId(userId),
        },
        { $set: updateDto },
        { new: true },
      );

      if (!list) {
        throw new NotFoundException(appError('FAVORITE_LIST_NOT_FOUND'));
      }

      this.logger.log(`Favorite list updated: ${listId} for user ${userId}`);
      return list;
    } catch (error) {
      this.logger.error(
        `Error updating favorite list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async addToFavoriteList(
    userId: string,
    listId: string,
    addToListDto: AddToListDto,
  ): Promise<FavoriteListDocument> {
    try {
      const list = await this.favoriteListModel.findOne({
        _id: new Types.ObjectId(listId),
        userId: new Types.ObjectId(userId),
      });

      if (!list) {
        throw new NotFoundException(appError('FAVORITE_LIST_NOT_FOUND'));
      }

      // Check if item is already in the list
      const existingItem = list.items.find(
        item => item.itemId.toString() === addToListDto.itemId && item.type === addToListDto.type,
      );

      if (existingItem) {
        throw new ConflictException(appError('FAVORITE_ALREADY_IN_LIST'));
      }

      const newItem: ListItem = {
        itemId: new Types.ObjectId(addToListDto.itemId),
        type: addToListDto.type,
        addedAt: new Date(),
        notes: addToListDto.notes,
        position: addToListDto.position ?? list.items.length,
      };

      list.items.push(newItem);
      const updated = await list.save();

      this.logger.log(`Item added to favorite list: ${addToListDto.itemId} to list ${listId}`);
      return updated;
    } catch (error) {
      this.logger.error(
        `Error adding to favorite list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async removeFromFavoriteList(
    userId: string,
    listId: string,
    itemId: string,
    type: string,
  ): Promise<FavoriteListDocument> {
    try {
      const list = await this.favoriteListModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(listId),
          userId: new Types.ObjectId(userId),
        },
        {
          $pull: {
            items: {
              itemId: new Types.ObjectId(itemId),
              type,
            },
          },
        },
        { new: true },
      );

      if (!list) {
        throw new NotFoundException(appError('FAVORITE_LIST_NOT_FOUND'));
      }

      this.logger.log(`Item removed from favorite list: ${itemId} from list ${listId}`);
      return list;
    } catch (error) {
      this.logger.error(
        `Error removing from favorite list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async shareList(
    userId: string,
    listId: string,
    shareDto: ShareListDto,
  ): Promise<FavoriteListDocument> {
    try {
      const userIds = shareDto.userIds.map(id => new Types.ObjectId(id));

      const list = await this.favoriteListModel.findOneAndUpdate(
        {
          _id: new Types.ObjectId(listId),
          userId: new Types.ObjectId(userId),
        },
        {
          $addToSet: { sharedWith: { $each: userIds } },
          $inc: { shareCount: shareDto.userIds.length },
          $set: { visibility: ListVisibility.SHARED },
        },
        { new: true },
      );

      if (!list) {
        throw new NotFoundException(appError('FAVORITE_LIST_NOT_FOUND'));
      }

      this.logger.log(`List shared: ${listId} with ${shareDto.userIds.length} users`);
      return list;
    } catch (error) {
      this.logger.error(
        `Error sharing list: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  async getFavoriteStats(userId: string): Promise<FavoriteStatsDto> {
    try {
      const [favoriteStats, listStats] = await Promise.all([
        this.favoriteModel.aggregate<FavoriteStatsAggregate>([
          { $match: { userId: new Types.ObjectId(userId), isActive: true } },
          {
            $group: {
              _id: '$type',
              count: { $sum: 1 },
              totalNotifications: { $sum: '$notificationCount' },
              totalInteractions: { $sum: '$interactionCount' },
            },
          },
        ]),
        this.favoriteListModel.aggregate<FavoriteListStatsAggregate>([
          { $match: { userId: new Types.ObjectId(userId) } },
          {
            $group: {
              _id: null,
              totalLists: { $sum: 1 },
              activeLists: { $sum: { $cond: [{ $eq: ['$isActive', true] }, 1, 0] } },
              sharedLists: {
                $sum: { $cond: [{ $eq: ['$visibility', ListVisibility.SHARED] }, 1, 0] },
              },
            },
          },
        ]),
      ]);

      const stats: FavoriteStatsDto = {
        totalFavorites: 0,
        favoriteEstablishments: 0,
        favoriteOffers: 0,
        favoriteCategories: 0,
        totalLists: 0,
        activeLists: 0,
        sharedLists: 0,
        totalNotifications: 0,
        recentActivity: 0,
      };

      for (const stat of favoriteStats) {
        stats.totalFavorites += stat.count;
        stats.totalNotifications += stat.totalNotifications;

        switch (stat._id) {
          case FavoriteType.ESTABLISHMENT:
            stats.favoriteEstablishments = stat.count;
            break;
          case FavoriteType.OFFER:
            stats.favoriteOffers = stat.count;
            break;
          case FavoriteType.CATEGORY:
            stats.favoriteCategories = stat.count;
            break;
        }
      }

      const [listStat] = listStats;
      if (listStat !== null && listStat !== undefined) {
        stats.totalLists = listStat.totalLists;
        stats.activeLists = listStat.activeLists;
        stats.sharedLists = listStat.sharedLists;
      }

      // Get recent activity (last 7 days)
      const weekAgo = new Date();
      weekAgo.setDate(weekAgo.getDate() - 7);

      stats.recentActivity = await this.favoriteModel.countDocuments({
        userId: new Types.ObjectId(userId),
        lastInteraction: { $gte: weekAgo },
      });

      return stats;
    } catch (error) {
      this.logger.error(
        `Error generating favorite stats: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  private async updateInteractionCount(favoriteId: string): Promise<void> {
    try {
      await this.favoriteModel.findByIdAndUpdate(favoriteId, {
        $inc: { interactionCount: 1 },
        $set: { lastInteraction: new Date() },
      });
    } catch (error) {
      this.logger.error(
        `Error updating interaction count: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
    }
  }

  /**
   * Generate personalized recommendations based on user's favorite patterns
   * Uses collaborative filtering and content-based algorithms
   * ⚠️ ENTERPRISE FIX: Added limit to prevent fetching ALL favorites
   */
  async getRecommendationsBasedOnFavorites(
    userId: string,
    filters: RecommendationFiltersDto = { limit: 10 },
  ): Promise<RecommendationsResponseDto> {
    try {
      this.logger.log(`Generating recommendations for user: ${userId}`);

      // ✅ ENTERPRISE: Limit favorites analysis to most recent 100 (prevents loading 10K+ favorites)
      // Rationale: Recent favorites are more relevant for recommendations
      const MAX_FAVORITES_FOR_ANALYSIS = 100;

      // Populate removed: downstream consumers (analyzeUserPreferences, getCollaborativeRecommendations)
      // only read type, tags, preferences, interactionCount, itemId (as ObjectId) — none use populated item data.
      const userFavorites = await this.favoriteModel
        .find({ userId: new Types.ObjectId(userId), isActive: true })
        .select('itemId type tags preferences interactionCount lastInteraction')
        .sort({ lastInteraction: -1 })
        .limit(MAX_FAVORITES_FOR_ANALYSIS)
        .lean()
        .exec();

      if (userFavorites.length === 0) {
        return {
          recommendations: [],
          totalRecommendations: 0,
          algorithm: 'content-based-with-collaborative-filtering',
          basedOnFavoritesCount: 0,
          generatedAt: new Date(),
          confidence: 0,
        };
      }

      // Analyze user preferences
      const userPreferences = this.analyzeUserPreferences(userFavorites);
      // Get recommendations using hybrid approach
      const [contentRecommendations, collaborativeRecommendations] = await Promise.all([
        this.getContentBasedRecommendations(userId, userPreferences, filters),
        this.getCollaborativeRecommendations(userId, userFavorites, filters),
      ]);

      // Merge and rank recommendations
      const mergedRecommendations = this.mergeRecommendations(
        contentRecommendations,
        collaborativeRecommendations,
        userPreferences,
      );

      // Filter by confidence threshold and limit
      const filteredRecommendations = mergedRecommendations
        .filter(rec => rec.similarityScore >= (filters.minConfidence ?? 0.5))
        .slice(0, filters.limit ?? 10);

      const confidence =
        filteredRecommendations.length > 0
          ? filteredRecommendations.reduce((sum, rec) => sum + rec.similarityScore, 0) /
            filteredRecommendations.length
          : 0;

      this.logger.log(
        `Generated ${filteredRecommendations.length} recommendations for user: ${userId}`,
      );

      return {
        recommendations: filteredRecommendations,
        totalRecommendations: filteredRecommendations.length,
        algorithm: 'content-based-with-collaborative-filtering',
        basedOnFavoritesCount: userFavorites.length,
        generatedAt: new Date(),
        confidence: Math.round(confidence * 100) / 100,
      };
    } catch (error) {
      this.logger.error(
        `Error generating recommendations: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Get popular trends across all users for a specific time period
   * Uses time-weighted popularity scoring with growth rate analysis
   */
  async getPopularTrends(
    filters: TrendsFiltersDto = { period: 'week', limit: 20 },
  ): Promise<TrendsResponseDto> {
    try {
      this.logger.log(`Generating trends for period: ${filters.period ?? 'week'}`);

      const { startDate, endDate } = this.getPeriodDates(filters.period ?? 'week');
      const previousPeriod = this.getPreviousPeriodDates(filters.period ?? 'week', startDate);

      // Build aggregation pipeline for current period trends
      const currentPeriodPipeline = this.buildTrendsAggregationPipeline(
        startDate,
        endDate,
        filters,
      );

      // Build aggregation pipeline for previous period comparison
      const previousPeriodPipeline = this.buildTrendsAggregationPipeline(
        previousPeriod.startDate,
        previousPeriod.endDate,
        filters,
      );

      // Execute both aggregations
      const [currentTrends, previousTrends] = await Promise.all([
        this.favoriteModel.aggregate(currentPeriodPipeline),
        this.favoriteModel.aggregate(previousPeriodPipeline),
      ]);

      // Calculate growth rates and trend scores
      const trendsWithGrowth = this.calculateTrendScores(currentTrends, previousTrends);

      // Sort by trend score and apply limit
      trendsWithGrowth.sort((a, b) => b.trendScore - a.trendScore);
      const sortedTrends = trendsWithGrowth.slice(0, filters.limit ?? 20).map((trend, index) => ({
        ...trend,
        rank: index + 1,
      }));

      this.logger.log(
        `Generated ${sortedTrends.length} trends for period: ${filters.period ?? 'week'}`,
      );

      return {
        trends: sortedTrends,
        period: filters.period ?? 'week',
        totalTrends: sortedTrends.length,
        generatedAt: new Date(),
        periodStartDate: startDate,
        periodEndDate: endDate,
      };
    } catch (error) {
      this.logger.error(
        `Error generating trends: ${error instanceof Error ? error.message : 'Unknown error'}`,
        error instanceof Error ? error.stack : undefined,
      );
      throw error;
    }
  }

  /**
   * Analyze user's favorite patterns to understand preferences
   * Accepts both full documents and lean results for flexibility
   */
  private analyzeUserPreferences(favorites: FavoriteLean[]): UserPreferences {
    const preferences: UserPreferences = {
      favoriteTypes: new Map(),
      commonTags: new Map(),
      categoryPreferences: new Map(),
      timePatterns: [],
      avgInteractionCount: 0,
    };

    let totalInteractions = 0;

    for (const favorite of favorites) {
      // Type preferences
      const typeCount = preferences.favoriteTypes.get(favorite.type) ?? 0;
      preferences.favoriteTypes.set(favorite.type, typeCount + 1);

      // Tag preferences
      for (const tag of favorite.tags ?? []) {
        const tagCount = preferences.commonTags.get(tag) ?? 0;
        preferences.commonTags.set(tag, tagCount + 1);
      }

      // Time patterns from preferred times
      if ((favorite.preferences?.preferredTimes?.length ?? 0) > 0) {
        preferences.timePatterns.push(...favorite.preferences.preferredTimes);
      }

      totalInteractions += favorite.interactionCount || 0;
    }

    preferences.avgInteractionCount = totalInteractions / favorites.length;

    return preferences;
  }

  /**
   * Get content-based recommendations using user preferences
   */
  private async getContentBasedRecommendations(
    userId: string,
    userPreferences: UserPreferences,
    filters: RecommendationFiltersDto,
  ): Promise<RecommendationDto[]> {
    try {
      // Get user's favorite item IDs to exclude from recommendations
      const userFavoriteIds = await this.favoriteModel
        .find({ userId: new Types.ObjectId(userId), isActive: true })
        .distinct('itemId');

      // Build aggregation pipeline to find similar items
      const pipeline: PipelineStage[] = [
        {
          $match: {
            isActive: true,
            userId: { $ne: new Types.ObjectId(userId) },
            itemId: { $nin: userFavoriteIds },
            ...(filters.type !== null && filters.type !== undefined && { type: filters.type }),
          },
        },
        {
          $group: {
            _id: {
              itemId: '$itemId',
              type: '$type',
              itemName: '$itemName',
              itemImage: '$itemImage',
            },
            favoriteCount: { $sum: 1 },
            avgInteraction: { $avg: '$interactionCount' },
            allTags: { $push: '$tags' },
          },
        },
        {
          $addFields: {
            flatTags: {
              $reduce: {
                input: '$allTags',
                initialValue: [],
                in: { $concatArrays: ['$$value', '$$this'] },
              },
            },
          },
        },
        { $limit: 100 }, // Limit for performance
      ];

      const similarItems = await this.favoriteModel.aggregate<TrendData>(pipeline);

      // Score items based on content similarity
      const recommendations: RecommendationDto[] = similarItems
        .map(item => {
          const tagSimilarity = this.calculateTagSimilarity(
            Array.from(userPreferences.commonTags.keys()),
            item.flatTags,
          );
          const popularityScore = Math.min(item.favoriteCount / 10, 1); // Normalize popularity
          const interactionScore = Math.min(
            (item.avgInteraction ?? 0) / userPreferences.avgInteractionCount,
            1,
          );
          const contentScore = tagSimilarity * 0.6 + popularityScore * 0.3 + interactionScore * 0.1;

          return {
            itemId: item._id.itemId.toString(),
            type: item._id.type,
            itemName: item._id.itemName,
            ...(item._id.itemImage !== undefined ? { itemImage: item._id.itemImage } : {}),
            score: Math.round(contentScore * 100) / 100,
            reason: `Based on your interest in ${Array.from(userPreferences.commonTags.keys()).slice(0, 3).join(', ')}`,
            category: 'content-based',
            tags: item.flatTags.filter((tag: unknown): tag is string => typeof tag === 'string'),
            similarityScore: Math.round(contentScore * 100) / 100,
          };
        })
        .filter(rec => rec.score > 0.3); // Minimum content similarity threshold

      return recommendations;
    } catch (error) {
      this.logger.error(
        `Error in content-based recommendations: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return [];
    }
  }

  /**
   * Get collaborative filtering recommendations based on similar users
   */
  private async getCollaborativeRecommendations(
    userId: string,
    userFavorites: FavoriteLean[],
    filters: RecommendationFiltersDto,
  ): Promise<RecommendationDto[]> {
    try {
      const userItemIds = userFavorites.map(f => f.itemId);

      // Find users with similar favorites (collaborative filtering)
      const similarUsers = await this.favoriteModel.aggregate<SimilarUserAggregate>([
        {
          $match: {
            itemId: { $in: userItemIds },
            userId: { $ne: new Types.ObjectId(userId) },
            isActive: true,
          },
        },
        {
          $group: {
            _id: '$userId',
            commonItems: { $sum: 1 },
            totalInteractions: { $sum: '$interactionCount' },
          },
        },
        {
          $match: {
            commonItems: { $gte: Math.min(2, userFavorites.length) }, // At least 2 common items
          },
        },
        {
          $sort: { commonItems: -1, totalInteractions: -1 },
        },
        { $limit: 50 }, // Top 50 similar users
      ]);

      if (similarUsers.length === 0) {
        return [];
      }

      const similarUserIds = similarUsers.map(u => u._id);

      // Get items favorited by similar users that current user hasn't favorited
      const collaborativeItems = await this.favoriteModel.aggregate<CollaborativeItemAggregate>([
        {
          $match: {
            userId: { $in: similarUserIds },
            itemId: { $nin: userItemIds },
            isActive: true,
            ...(filters.type !== null && filters.type !== undefined && { type: filters.type }),
          },
        },
        {
          $group: {
            _id: {
              itemId: '$itemId',
              type: '$type',
              itemName: '$itemName',
              itemImage: '$itemImage',
            },
            favoriteCount: { $sum: 1 },
            avgInteraction: { $avg: '$interactionCount' },
            userIds: { $addToSet: '$userId' },
            tags: { $push: '$tags' },
          },
        },
        {
          $addFields: {
            flatTags: {
              $reduce: {
                input: '$tags',
                initialValue: [],
                in: { $concatArrays: ['$$value', '$$this'] },
              },
            },
          },
        },
        { $sort: { favoriteCount: -1 } },
        { $limit: 50 },
      ]);

      // Score collaborative recommendations
      const recommendations: RecommendationDto[] = collaborativeItems.map(item => {
        const userSimilarityScore = item.userIds.length / similarUsers.length;
        const popularityScore = Math.min(item.favoriteCount / 10, 1);

        const collaborativeScore = userSimilarityScore * 0.7 + popularityScore * 0.3;

        return {
          itemId: item._id.itemId.toString(),
          type: item._id.type,
          itemName: item._id.itemName,
          ...(item._id.itemImage !== undefined ? { itemImage: item._id.itemImage } : {}),
          score: Math.round(collaborativeScore * 100) / 100,
          reason: `Popular among users with similar tastes`,
          category: 'collaborative-filtering',
          tags: [...new Set(item.flatTags)],
          similarityScore: Math.round(collaborativeScore * 100) / 100,
        };
      });

      return recommendations;
    } catch (error) {
      this.logger.error(
        `Error in collaborative recommendations: ${error instanceof Error ? error.message : 'Unknown error'}`,
      );
      return [];
    }
  }

  /**
   * Merge and rank recommendations from different algorithms
   */
  private mergeRecommendations(
    contentRecommendations: RecommendationDto[],
    collaborativeRecommendations: RecommendationDto[],
    _userPreferences: UserPreferences,
  ): RecommendationDto[] {
    const mergedMap = new Map<string, RecommendationDto>();

    // Add content-based recommendations
    for (const rec of contentRecommendations) {
      mergedMap.set(rec.itemId, {
        ...rec,
        score: rec.score * 0.6, // Weight content-based slightly lower
      });
    }

    // Add or merge collaborative recommendations
    for (const rec of collaborativeRecommendations) {
      const existing = mergedMap.get(rec.itemId);
      if (existing) {
        // Boost score for items recommended by both algorithms
        existing.score = (existing.score + rec.score * 0.8) * 1.2;
        existing.reason = `${existing.reason} and ${rec.reason.toLowerCase()}`;
        existing.similarityScore = Math.min(
          ((existing.similarityScore + rec.similarityScore) / 2) * 1.2,
          1,
        );
      } else {
        mergedMap.set(rec.itemId, {
          ...rec,
          score: rec.score * 0.8, // Weight collaborative recommendations
        });
      }
    }

    // Convert to array and sort by final score
    return Array.from(mergedMap.values()).sort((a, b) => b.score - a.score);
  }

  /**
   * Calculate similarity between two sets of tags using Jaccard similarity
   */
  private calculateTagSimilarity(userTags: string[], itemTags: string[]): number {
    if (userTags.length === 0 || itemTags.length === 0) {
      return 0;
    }

    const userTagSet = new Set(userTags);
    const itemTagSet = new Set(itemTags);

    const intersection = new Set([...userTagSet].filter(tag => itemTagSet.has(tag)));
    const union = new Set([...userTagSet, ...itemTagSet]);

    return union.size > 0 ? intersection.size / union.size : 0;
  }

  /**
   * The current period as [startDate, endDate): `endDate` is the first instant
   * after it, so the previous period can end where this one starts without
   * the two sharing an instant.
   */
  private getPeriodDates(period: string): { startDate: Date; endDate: Date } {
    const now = new Date();
    const endDate = new Date(now);
    let startDate: Date;

    switch (period) {
      case 'day': {
        // Today in Tunis, not the server's day (UTC in production): from its
        // midnight up to tomorrow's.
        const today = TimezoneUtil.getStartOfDay(now);
        return { startDate: today, endDate: TimezoneUtil.addDays(today, 1) };
      }
      case 'week':
        startDate = new Date(now);
        startDate.setDate(now.getDate() - 7);
        break;
      case 'month':
        startDate = new Date(now);
        startDate.setMonth(now.getMonth() - 1);
        break;
      case 'quarter':
        startDate = new Date(now);
        startDate.setMonth(now.getMonth() - 3);
        break;
      case 'year':
        startDate = new Date(now);
        startDate.setFullYear(now.getFullYear() - 1);
        break;
      default:
        return this.getPeriodDates('week');
    }

    return { startDate, endDate };
  }

  /**
   * The period before the current one, for the growth rate, also [startDate,
   * endDate): it ends exactly where the current one starts, so a favourite
   * added at that instant is counted in the current period only.
   */
  private getPreviousPeriodDates(
    period: string,
    currentStartDate: Date,
  ): { startDate: Date; endDate: Date } {
    const endDate = new Date(currentStartDate);
    let startDate: Date;

    switch (period) {
      case 'day':
        // The whole of yesterday in Tunis. This used to move the end back a day
        // too, so the window started and ended at the same instant and every
        // item read as +100%.
        return { startDate: TimezoneUtil.addDays(currentStartDate, -1), endDate };
      case 'week':
        startDate = new Date(currentStartDate);
        startDate.setDate(currentStartDate.getDate() - 7);
        break;
      case 'month':
        startDate = new Date(currentStartDate);
        startDate.setMonth(currentStartDate.getMonth() - 1);
        break;
      case 'quarter':
        startDate = new Date(currentStartDate);
        startDate.setMonth(currentStartDate.getMonth() - 3);
        break;
      case 'year':
        startDate = new Date(currentStartDate);
        startDate.setFullYear(currentStartDate.getFullYear() - 1);
        break;
      default:
        startDate = new Date(currentStartDate);
        startDate.setDate(currentStartDate.getDate() - 7);
        break;
    }

    return { startDate, endDate };
  }

  /**
   * Build MongoDB aggregation pipeline for trends analysis, over the favourites
   * added in [startDate, endDate). Inclusive at both ends, the previous and
   * the current period both counted a favourite added at the instant one ends
   * and the other starts.
   */
  private buildTrendsAggregationPipeline(
    startDate: Date,
    endDate: Date,
    filters: TrendsFiltersDto,
  ): PipelineStage[] {
    const matchStage: Record<string, unknown> = {
      isActive: true,
      addedAt: { $gte: startDate, $lt: endDate },
    };

    if (filters.type !== null && filters.type !== undefined) {
      matchStage['type'] = filters.type;
    }

    const pipeline: PipelineStage[] = [
      { $match: matchStage },
      {
        $group: {
          _id: {
            itemId: '$itemId',
            type: '$type',
            itemName: '$itemName',
            itemImage: '$itemImage',
          },
          favoriteCount: { $sum: 1 },
          uniqueUsers: { $addToSet: '$userId' },
          avgInteraction: { $avg: '$interactionCount' },
          tags: { $push: '$tags' },
          totalInteractions: { $sum: '$interactionCount' },
        },
      },
      {
        $addFields: {
          uniqueUserCount: { $size: '$uniqueUsers' },
          flatTags: {
            $reduce: {
              input: '$tags',
              initialValue: [],
              in: { $concatArrays: ['$$value', '$$this'] },
            },
          },
        },
      },
      {
        $match: {
          favoriteCount: { $gte: filters.minFavoriteCount ?? 5 },
        },
      },
      {
        $sort: { favoriteCount: -1, uniqueUserCount: -1 },
      },
      { $limit: (filters.limit ?? 20) * 2 }, // Get more for better filtering
    ];

    return pipeline;
  }

  /**
   * Calculate trend scores with growth rate analysis
   */
  private calculateTrendScores(
    currentTrends: TrendData[],
    previousTrends: TrendData[],
  ): TrendItemDto[] {
    const previousTrendsMap = new Map(
      previousTrends.map(trend => [trend._id.itemId.toString(), trend]),
    );

    return currentTrends.map(current => {
      const previous = previousTrendsMap.get(current._id.itemId.toString());
      const previousCount = previous?.favoriteCount ?? 0;

      // Calculate growth rate
      const growthRate =
        previousCount > 0
          ? ((current.favoriteCount - previousCount) / previousCount) * 100
          : current.favoriteCount > 0
            ? 100
            : 0;

      // Calculate trend score (weighted combination of current popularity and growth)
      const popularityScore = Math.min(current.favoriteCount / 50, 1); // Normalize to 0-1
      const growthScore = Math.min(Math.max(growthRate / 100, -1), 2); // Cap growth impact
      const diversityScore = Math.min(current.uniqueUserCount / current.favoriteCount, 1);

      const trendScore = popularityScore * 0.4 + growthScore * 0.4 + diversityScore * 0.2;

      // Get popular tags (most common tags for this item)
      const tagCounts = new Map<string, number>();
      current.flatTags.flat().forEach((tag: string) => {
        tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
      });

      const popularTags = Array.from(tagCounts.entries())
        .sort(([, a], [, b]) => b - a)
        .slice(0, 5)
        .map(([tag]) => tag);

      return {
        itemId: current._id.itemId.toString(),
        type: current._id.type,
        itemName: current._id.itemName,
        ...(current._id.itemImage !== undefined ? { itemImage: current._id.itemImage } : {}),
        favoriteCount: current.favoriteCount,
        growthRate: Math.round(growthRate * 100) / 100,
        rank: 0, // Will be set later after sorting
        popularTags,
        // averageRating omitted — could be populated from establishment/offer data
        trendScore: Math.round(Math.max(trendScore, 0) * 100) / 100,
      };
    });
  }

  // ============================================================================
  // NEW: Production-grade methods for isFavorite computation
  // ============================================================================

  /**
   * Get all offer IDs favorited by a user (optimized for isFavorite computation)
   * This is a LIGHTWEIGHT endpoint that returns only IDs, not full documents
   *
   * Performance: Uses index { userId: 1, type: 1, isActive: 1 }
   * Returns: Array of offer IDs (e.g., ["507f1f77bcf86cd799439011", ...])
   *
   * A failure is thrown, never answered as `[]`: the app keeps the ids it has
   * when a fetch fails, but takes `[]` as "no favourites" and shows every heart
   * empty for as long as it keeps the ids (mobile `useFavoriteIds`).
   *
   * @param userId - User ID
   * @returns Array of offer IDs
   */
  async getUserFavoriteOfferIds(userId: string): Promise<string[]> {
    const favorites = await this.favoriteModel
      .find({
        userId: new Types.ObjectId(userId),
        type: FavoriteType.OFFER,
        isActive: true,
      })
      .select('itemId') // Only fetch itemId field (very lightweight)
      .lean()
      .exec();

    return favorites.map(fav => fav.itemId.toString());
  }

  /**
   * Toggle favorite status (add or remove) with atomic updates
   * Uses MongoDB session and transaction to ensure consistency
   *
   * Features:
   * - Atomic update of both favorites collection and offer.favoriteCount
   * - Transaction retried on a transient error, rolled back on any other
   * - Upsert to handle race conditions
   * - Prevents duplicate favorites (unique index)
   * - Adding is refused for an item no consumer could have seen
   *   (`assertCanBeFavorited`); removing never is
   * - `favorite.added` / `favorite.removed` follow the commit, once
   *
   * @param userId - User ID
   * @param type - Favorite type
   * @param itemId - Item ID (e.g., offer ID)
   * @param itemName - Optional item name
   * @param itemImage - Optional item image URL
   * @returns New favorite status (true = added, false = removed)
   */
  async toggleFavorite(
    userId: string,
    type: FavoriteType,
    itemId: string,
    itemName?: string,
    itemImage?: string,
  ): Promise<boolean> {
    try {
      const owner = new Types.ObjectId(userId);
      const item = new Types.ObjectId(itemId);
      const key = { userId: owner, itemId: item, type };

      const { added, favorite } = await this.inTransaction(async session => {
        const existing = await this.favoriteModel.findOne(key, null, { session });

        if (existing?.isActive) {
          // REMOVE favorite (soft delete)
          existing.isActive = false;
          await existing.save({ session });
          await this.adjustFavoriteCount(type, item, -1, session);
          return { added: false, favorite: existing };
        }

        // ADD favorite (upsert to handle race conditions)
        await this.assertCanBeFavorited(type, item, session);
        const upserted = await this.favoriteModel.findOneAndUpdate(
          key,
          {
            $set: {
              userId: owner,
              itemId: item,
              type,
              itemName,
              itemImage,
              isActive: true,
              addedAt: new Date(),
            },
            $unset: CASCADE_MARKS,
          },
          { upsert: true, new: true, session },
        );
        if (countsWhenTurnedOn(existing)) {
          await this.adjustFavoriteCount(type, item, 1, session);
        }
        return { added: true, favorite: upserted };
      });

      if (added) {
        await this.publish(
          'favorite.added',
          new FavoriteAddedEvent(favorite._id.toString(), userId, type, itemId, favorite.addedAt),
        );
      } else {
        await this.publishRemoved(favorite, userId);
      }

      this.logger.log(
        `[toggleFavorite] ${added ? 'ADDED' : 'REMOVED'} | userId: ${userId} | type: ${type} | itemId: ${itemId}`,
      );
      return added;
    } catch (error) {
      this.logFailure(`Failed to toggle favorite ${type} ${itemId} for user ${userId}`, error);
      throw error;
    }
  }
}

/**
 * Interface for user preferences analysis
 */
interface UserPreferences {
  favoriteTypes: Map<FavoriteType, number>;
  commonTags: Map<string, number>;
  categoryPreferences: Map<string, number>;
  timePatterns: string[];
  avgInteractionCount: number;
}

interface FavoriteStatsAggregate {
  _id: FavoriteType;
  count: number;
  totalNotifications: number;
  totalInteractions: number;
}

interface FavoriteListStatsAggregate {
  totalLists: number;
  activeLists: number;
  sharedLists: number;
}

interface SimilarUserAggregate {
  _id: Types.ObjectId;
  commonItems: number;
  totalInteractions: number;
}

interface CollaborativeItemAggregate {
  _id: {
    itemId: Types.ObjectId;
    type: FavoriteType;
    itemName: string;
    itemImage?: string;
  };
  favoriteCount: number;
  avgInteraction: number;
  userIds: Types.ObjectId[];
  tags: string[][];
  flatTags: string[];
}

/**
 * Interface for trend data from aggregation
 */
interface TrendData {
  _id: {
    itemId: Types.ObjectId;
    type: FavoriteType;
    itemName: string;
    itemImage?: string;
  };
  favoriteCount: number;
  uniqueUsers: Types.ObjectId[];
  uniqueUserCount: number;
  avgInteraction: number;
  tags: string[][];
  flatTags: string[];
  totalInteractions: number;
}
