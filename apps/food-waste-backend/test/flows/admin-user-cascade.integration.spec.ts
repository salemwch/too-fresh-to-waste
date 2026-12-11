/**
 * The admin delete / restore cascade, against a real MongoDB replica set.
 *
 * `admin.user.deleted` and `admin.user.restored` carry the user id as a
 * string: `UsersService.softDelete` / `restore` take it from the route.
 * Five listeners react by
 * filtering their own collection on that id.
 *
 * Every `@Prop({ type: Types.ObjectId })` path in this codebase is `Mixed`,
 * not `ObjectId`: @nestjs/mongoose's DefinitionsFactory treats the bson
 * ObjectId class as a nested schema class and emits `type: {}`. Mongoose never
 * casts a filter on a Mixed path, so a string id matches no stored ObjectId,
 * and until this suite each cascade below matched nothing: a deleted user's
 * favourites, notification tokens, reviews, donations and loyalty account were
 * all left as they were. The listeners now cast the id themselves (backend
 * rule 10); this suite fails if any of them stops doing so.
 *
 * Running the cascade made three older bugs live, fixed with it and pinned
 * here: a restore must put back the person's own notification switches (not
 * force email on), must not bring back favourites they had removed themselves,
 * and must keep shop ratings in step with the reviews it hides and restores.
 *
 * Real models on a real replica set. The loyalty listener's Heroes Wall cache
 * call is replaced with a no-op here; it is covered over HTTP with Redis in
 * src/loyalty/__tests__/hero-wall.integration.spec.ts.
 *
 *   docker compose up -d mongodb mongo-init
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db
 */

import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../helpers/mongo-test-uri';
import { AdminUserEventsListener as DonationsListener } from '../../src/donations/listeners/admin-user-events.listener';
import {
  UserDonation,
  UserDonationSchema,
  type UserDonationDocument,
} from '../../src/donations/schemas/user-donation.schema';
import { FavoritesService } from '../../src/favorites/favorites.service';
import { AdminUserEventsListener as FavoritesListener } from '../../src/favorites/listeners/admin-user-events.listener';
import {
  FavoriteList,
  FavoriteListSchema,
  type FavoriteListDocument,
} from '../../src/favorites/schemas/favorite-list.schema';
import {
  Favorite,
  FavoriteSchema,
  type FavoriteDocument,
} from '../../src/favorites/schemas/favorite.schema';
import { AdminUserEventsListener as LoyaltyListener } from '../../src/loyalty/listeners/admin-user-events.listener';
import {
  LoyaltyAccount,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../../src/loyalty/schemas/loyalty-account.schema';
import { AdminUserEventsListener as NotificationsListener } from '../../src/notifications/listeners/admin-user-events.listener';
import {
  NotificationPreference,
  NotificationPreferenceSchema,
  type NotificationPreferenceDocument,
} from '../../src/notifications/schemas/notification-preference.schema';
import {
  NotificationSend,
  NotificationSendSchema,
} from '../../src/notifications/schemas/notification-send.schema';
import { AdminUserEventsListener as ReviewsListener } from '../../src/reviews/listeners/admin-user-events.listener';
import {
  Establishment,
  EstablishmentSchema,
  type EstablishmentDocument,
} from '../../src/establishments/schemas/establishment.schema';
import { Offer, OfferSchema } from '../../src/offers/schemas/offer.schema';
import {
  Review,
  ReviewSchema,
  ReviewStatus,
  type ReviewDocument,
} from '../../src/reviews/schemas/review.schema';
import {
  AdminUserDeletedEvent,
  AdminUserRestoredEvent,
} from '../../src/common/events/admin-user.events';

const MONGO_URI = requireMongoTestUri();

type Raw = Record<string, unknown>;

/** Only the driver collection is used to seed and read: storage as it is. */
interface WithCollection {
  collection: mongoose.Collection;
}

describe('Admin delete / restore cascade - string event ids against ObjectId-stored rows', () => {
  let connection: Connection;
  let loyaltyModel: Model<LoyaltyAccountDocument>;
  let donationModel: Model<UserDonationDocument>;
  let favoriteModel: Model<FavoriteDocument>;
  let favoriteListModel: Model<FavoriteListDocument>;
  let prefModel: Model<NotificationPreferenceDocument>;
  let reviewModel: Model<ReviewDocument>;
  let establishmentModel: Model<EstablishmentDocument>;

  let loyalty: LoyaltyListener;
  let donations: DonationsListener;
  let favorites: FavoritesListener;
  let notifications: NotificationsListener;
  let reviews: ReviewsListener;
  const heroWall = { invalidate: jest.fn().mockResolvedValue(undefined) };

  /** The account being deleted, and someone else whose rows must not move. */
  let target: Types.ObjectId;
  let bystander: Types.ObjectId;

  const deleted = (id: string): AdminUserDeletedEvent =>
    new AdminUserDeletedEvent(id, 'admin-1', 'admin@example.test', false, 'integration');
  const restored = (id: string): AdminUserRestoredEvent =>
    new AdminUserRestoredEvent(id, 'admin-1', 'admin@example.test');

  /** A raw row, so no schema default or cast stands between the test and storage. */
  const one = async (model: WithCollection, filter: Raw): Promise<Raw | null> => {
    const row = await model.collection.findOne(filter);
    return row as Raw | null;
  };

  const seedFor = async (userId: Types.ObjectId): Promise<void> => {
    await Promise.all([
      loyaltyModel.collection.insertOne({ userId, isActive: true, totalPoints: 0 }),
      // orderId is unique on donations.
      donationModel.collection.insertOne({
        userId,
        orderId: new Types.ObjectId(),
        isDeleted: false,
        amount: 5,
      }),
      favoriteModel.collection.insertOne({ userId, isActive: true }),
      favoriteListModel.collection.insertOne({ userId, isActive: true, name: 'Lunch' }),
      prefModel.collection.insertOne({
        userId,
        deviceTokens: ['device-token'],
        globalPushEnabled: true,
        globalEmailEnabled: true,
        globalSmsEnabled: true,
      }),
      reviewModel.collection.insertOne({ reviewerId: userId, isDeleted: false, rating: 5 }),
    ]);
  };

  /** Every row of the bystander, exactly as seeded. */
  const expectBystanderUntouched = async (): Promise<void> => {
    expect(await one(loyaltyModel, { userId: bystander })).toMatchObject({
      isActive: true,
    });
    expect(await one(donationModel, { userId: bystander })).toMatchObject({
      isDeleted: false,
    });
    expect(await one(favoriteModel, { userId: bystander })).toMatchObject({
      isActive: true,
    });
    expect(await one(favoriteListModel, { userId: bystander })).toMatchObject({
      isActive: true,
    });
    expect(await one(prefModel, { userId: bystander })).toMatchObject({
      deviceTokens: ['device-token'],
      globalPushEnabled: true,
    });
    expect(await one(reviewModel, { reviewerId: bystander })).toMatchObject({
      isDeleted: false,
    });
  };

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `admin_cascade_it_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();

    // The same casts referral-expiry.integration.spec.ts uses: a connection's
    // model() is typed from the schema class, the listeners take the
    // Nest-injected document type; at runtime they are the same model.
    loyaltyModel = connection.model(
      LoyaltyAccount.name,
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    donationModel = connection.model(
      UserDonation.name,
      UserDonationSchema,
    ) as unknown as Model<UserDonationDocument>;
    favoriteModel = connection.model(
      Favorite.name,
      FavoriteSchema,
    ) as unknown as Model<FavoriteDocument>;
    favoriteListModel = connection.model(
      FavoriteList.name,
      FavoriteListSchema,
    ) as unknown as Model<FavoriteListDocument>;
    prefModel = connection.model(
      NotificationPreference.name,
      NotificationPreferenceSchema,
    ) as unknown as Model<NotificationPreferenceDocument>;
    reviewModel = connection.model(Review.name, ReviewSchema) as unknown as Model<ReviewDocument>;
    establishmentModel = connection.model(
      Establishment.name,
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;

    // Build every schema index before seeding, so a unique index cannot start
    // rejecting seeds half way through the run.
    await Promise.all(
      [loyaltyModel, donationModel, favoriteModel, favoriteListModel, prefModel, reviewModel].map(
        async model => {
          await model.init();
        },
      ),
    );

    loyalty = new LoyaltyListener(loyaltyModel, heroWall as never);
    // Allocating the waiting gifts first is proven against a real replica set
    // in donations/__tests__/donation-choice.integration.spec.ts; these
    // seeds are gifts allocated before the choice existed.
    donations = new DonationsListener(donationModel, {
      allocatePendingForUser: jest.fn().mockResolvedValue(0),
    } as never);
    // The favourites cascade goes through FavoritesService, which also keeps
    // the offers' favoriteCount (src/favorites/__tests__/favorite-account-cascade).
    favorites = new FavoritesListener(
      new FavoritesService(
        favoriteModel,
        favoriteListModel,
        connection.model(Offer.name, OfferSchema) as never,
        establishmentModel as never,
        { emit: jest.fn().mockResolvedValue(undefined) } as never,
      ),
    );
    notifications = new NotificationsListener(
      prefModel,
      connection.model(NotificationSend.name, NotificationSendSchema) as never,
    );
    reviews = new ReviewsListener(reviewModel, establishmentModel);
  });

  beforeEach(async () => {
    const models: WithCollection[] = [
      loyaltyModel,
      donationModel,
      favoriteModel,
      favoriteListModel,
      prefModel,
      reviewModel,
      establishmentModel,
    ];
    await Promise.all(
      models.map(async model => {
        await model.collection.deleteMany({});
      }),
    );
    target = new Types.ObjectId();
    bystander = new Types.ObjectId();
    await seedFor(target);
    await seedFor(bystander);
  });

  afterAll(async () => {
    await connection?.dropDatabase();
    await connection?.close();
  });

  it('the paths really are Mixed, which is why each listener must cast the id itself', () => {
    expect(LoyaltyAccountSchema.path('userId').instance).toBe('Mixed');
    expect(UserDonationSchema.path('userId').instance).toBe('Mixed');
    expect(FavoriteSchema.path('userId').instance).toBe('Mixed');
    expect(FavoriteListSchema.path('userId').instance).toBe('Mixed');
    expect(NotificationPreferenceSchema.path('userId').instance).toBe('Mixed');
    expect(ReviewSchema.path('reviewerId').instance).toBe('Mixed');
  });

  describe('admin.user.deleted with a string id', () => {
    it('loyalty: deactivates the account', async () => {
      await loyalty.handleUserDeletedLegacy(deleted(String(target)));
      expect(await one(loyaltyModel, { userId: target })).toMatchObject({
        isActive: false,
      });
      await expectBystanderUntouched();
    });

    it('donations: soft-deletes the donation records', async () => {
      await donations.handleUserDeletedLegacy(deleted(String(target)));
      const row = await one(donationModel, { userId: target });
      expect(row).toMatchObject({ isDeleted: true, deletedBy: 'admin-1' });
      expect(row?.['deletedAt']).toBeInstanceOf(Date);
      await expectBystanderUntouched();
    });

    it('favorites: deactivates favourites and lists', async () => {
      await favorites.handleUserDeletedLegacy(deleted(String(target)));
      expect(await one(favoriteModel, { userId: target })).toMatchObject({
        isActive: false,
        deactivationReason: 'user_account_deleted',
      });
      expect(await one(favoriteListModel, { userId: target })).toMatchObject({
        isActive: false,
        deactivationReason: 'user_account_deleted',
      });
      await expectBystanderUntouched();
    });

    it('notifications: clears device tokens and turns every channel off', async () => {
      await notifications.handleUserDeletedLegacy(deleted(String(target)));
      expect(await one(prefModel, { userId: target })).toMatchObject({
        deviceTokens: [],
        globalPushEnabled: false,
        globalEmailEnabled: false,
        globalSmsEnabled: false,
        preDeletionChannels: {
          globalPushEnabled: true,
          globalEmailEnabled: true,
          globalSmsEnabled: true,
        },
      });
      await expectBystanderUntouched();
    });

    it('reviews: soft-deletes them as a cascade deletion', async () => {
      await reviews.handleUserDeletedLegacy(deleted(String(target)));
      expect(await one(reviewModel, { reviewerId: target })).toMatchObject({
        isDeleted: true,
        deletionReason: 'user_account_deleted',
      });
      await expectBystanderUntouched();
    });
  });

  describe('admin.user.restored with a string id', () => {
    // Each starts from the state a deletion leaves, written directly, so a
    // restore that matches nothing cannot pass by leaving rows as seeded.

    it('loyalty: reactivates the account', async () => {
      await loyaltyModel.collection.updateOne({ userId: target }, { $set: { isActive: false } });
      await loyalty.handleUserRestoredLegacy(restored(String(target)));
      expect(await one(loyaltyModel, { userId: target })).toMatchObject({ isActive: true });
    });

    it('favorites: reactivates what the deletion switched off, and clears the mark', async () => {
      const offByCascade = { isActive: false, deactivationReason: 'user_account_deleted' };
      await favoriteModel.collection.updateOne({ userId: target }, { $set: offByCascade });
      await favoriteListModel.collection.updateOne({ userId: target }, { $set: offByCascade });
      await favorites.handleUserRestoredLegacy(restored(String(target)));
      const favorite = await one(favoriteModel, { userId: target });
      expect(favorite).toMatchObject({ isActive: true });
      expect(favorite).not.toHaveProperty('deactivationReason');
      expect(await one(favoriteListModel, { userId: target })).toMatchObject({ isActive: true });
    });

    it('favorites: a favourite the person removed before the deletion stays removed', async () => {
      const removedByOwner = new Types.ObjectId();
      // Its own item: favourites are unique per (user, type, item).
      await favoriteModel.collection.insertOne({
        _id: removedByOwner,
        userId: target,
        type: 'offer',
        itemId: new Types.ObjectId(),
        isActive: false,
      });
      await favorites.handleUserDeletedLegacy(deleted(String(target)));
      await favorites.handleUserRestoredLegacy(restored(String(target)));

      expect(await one(favoriteModel, { _id: removedByOwner })).toMatchObject({ isActive: false });
      // The one the cascade switched off is back.
      expect(
        await favoriteModel.collection.countDocuments({ userId: target, isActive: true }),
      ).toBe(1);
    });

    it('notifications: puts back exactly the switches the person had, email off included', async () => {
      await prefModel.collection.updateOne(
        { userId: target },
        { $set: { globalPushEnabled: true, globalEmailEnabled: false, globalSmsEnabled: false } },
      );
      await notifications.handleUserDeletedLegacy(deleted(String(target)));
      await notifications.handleUserRestoredLegacy(restored(String(target)));

      const row = await one(prefModel, { userId: target });
      expect(row).toMatchObject({
        deviceTokens: [],
        globalPushEnabled: true,
        globalEmailEnabled: false,
        globalSmsEnabled: false,
      });
      expect(row).not.toHaveProperty('preDeletionChannels');
    });

    it('notifications: a second delete event keeps the first snapshot', async () => {
      await prefModel.collection.updateOne(
        { userId: target },
        { $set: { globalPushEnabled: false, globalEmailEnabled: true, globalSmsEnabled: true } },
      );
      // The same deletion can arrive twice (the daily task republishes a lost one).
      await notifications.handleUserDeletedLegacy(deleted(String(target)));
      await notifications.handleUserDeletedLegacy(deleted(String(target)));
      await notifications.handleUserRestoredLegacy(restored(String(target)));

      expect(await one(prefModel, { userId: target })).toMatchObject({
        globalPushEnabled: false,
        globalEmailEnabled: true,
        globalSmsEnabled: true,
      });
    });

    it('notifications: an account with no saved snapshot keeps its current switches', async () => {
      // Deleted before this fix: the cascade never ran, nothing was saved.
      await prefModel.collection.updateOne(
        { userId: target },
        { $set: { globalPushEnabled: false, globalEmailEnabled: false, globalSmsEnabled: true } },
      );
      await notifications.handleUserRestoredLegacy(restored(String(target)));

      expect(await one(prefModel, { userId: target })).toMatchObject({
        globalPushEnabled: false,
        globalEmailEnabled: false,
        globalSmsEnabled: true,
      });
    });

    it('reviews: restores the cascade-deleted reviews', async () => {
      await reviewModel.collection.updateOne(
        { reviewerId: target },
        {
          $set: {
            isDeleted: true,
            deletedAt: new Date(),
            deletedBy: 'admin-1',
            deletionReason: 'user_account_deleted',
          },
        },
      );
      await reviews.handleUserRestoredLegacy(restored(String(target)));
      const row = await one(reviewModel, { reviewerId: target });
      expect(row).toMatchObject({ isDeleted: false });
      expect(row).not.toHaveProperty('deletionReason');
      expect(row).not.toHaveProperty('deletedAt');
      expect(row).not.toHaveProperty('deletedBy');
    });

    it('reviews: leaves a moderation deletion deleted', async () => {
      await reviewModel.collection.updateOne(
        { reviewerId: target },
        { $set: { isDeleted: true, deletionReason: 'moderation' } },
      );
      await reviews.handleUserRestoredLegacy(restored(String(target)));
      expect(await one(reviewModel, { reviewerId: target })).toMatchObject({
        isDeleted: true,
        deletionReason: 'moderation',
      });
    });
  });

  describe('shop ratings follow the review cascade', () => {
    it('drops a deleted reviewer from the rating, and counts them again on restore', async () => {
      const shop = new Types.ObjectId();
      await establishmentModel.collection.insertOne({
        _id: shop,
        averageRating: 4,
        totalReviews: 2,
      });
      await reviewModel.collection.insertMany([
        {
          reviewerId: target,
          establishmentId: shop,
          overallRating: 5,
          status: ReviewStatus.APPROVED,
          isDeleted: false,
        },
        {
          reviewerId: bystander,
          establishmentId: shop,
          overallRating: 3,
          status: ReviewStatus.APPROVED,
          isDeleted: false,
        },
      ]);

      await reviews.handleUserDeletedLegacy(deleted(String(target)));
      expect(await one(establishmentModel, { _id: shop })).toMatchObject({
        averageRating: 3,
        totalReviews: 1,
      });

      await reviews.handleUserRestoredLegacy(restored(String(target)));
      expect(await one(establishmentModel, { _id: shop })).toMatchObject({
        averageRating: 4,
        totalReviews: 2,
      });
    });
  });

  describe('an id that is not an ObjectId', () => {
    it('is refused without throwing, and no listener touches any row', async () => {
      const bad = 'not-an-object-id';
      await expect(loyalty.handleUserDeletedLegacy(deleted(bad))).resolves.toBeUndefined();
      await expect(donations.handleUserDeletedLegacy(deleted(bad))).resolves.toBeUndefined();
      await expect(favorites.handleUserDeletedLegacy(deleted(bad))).resolves.toBeUndefined();
      await expect(notifications.handleUserDeletedLegacy(deleted(bad))).resolves.toBeUndefined();
      await expect(reviews.handleUserDeletedLegacy(deleted(bad))).resolves.toBeUndefined();
      await expectBystanderUntouched();
      expect(await one(loyaltyModel, { userId: target })).toMatchObject({
        isActive: true,
      });
    });
  });
});
