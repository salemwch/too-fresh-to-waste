/**
 * The facts and the recipient, re-read at dispatch on a real replica set:
 * what a send planned minutes ago must still find true. Real: the loader, the
 * recipient check and every model they read.
 *
 *   MONGO_TEST_URI="..." pnpm --filter @foodwaste/backend test:db:local src/notifications/engine/messages/favorite-back/__tests__/favorite-back-dispatch-checks
 */
import {
  EstablishmentStatus,
  OfferStatus,
  OrderStatus,
  UserRole,
  UserStatus,
} from '@foodwaste/shared';
import mongoose, { type Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../../../../test/helpers/mongo-test-uri';
import {
  Establishment,
  EstablishmentSchema,
} from '../../../../../establishments/schemas/establishment.schema';
import {
  Favorite,
  FavoriteSchema,
  FavoriteType,
} from '../../../../../favorites/schemas/favorite.schema';
import { Offer, OfferSchema } from '../../../../../offers/schemas/offer.schema';
import { Order, OrderSchema } from '../../../../../orders/schemas/order.schema';
import { User, UserSchema } from '../../../../../users/schemas/user.schema';
import { FavoriteBackFactsLoader } from '../favorite-back-facts.loader';
import { FavoriteBackRecipientCheck } from '../favorite-back-recipient.check';
import type { FavoriteBackFacts } from '../favorite-back.facts';

const MONGO_URI = requireMongoTestUri();
const NOW = new Date();
const HOUR = 3_600_000;

describe('favourite-back checks at dispatch (real MongoDB)', () => {
  let connection: Connection;
  let loader: FavoriteBackFactsLoader;
  let recipients: FavoriteBackRecipientCheck;
  const col = (name: string) => connection.collection(name);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `favorite_back_checks_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    // The services type their models as Model<XDocument>; a connection's
    // model of the same schema is that model at run time.
    loader = new FavoriteBackFactsLoader(
      connection.model(Offer.name, OfferSchema) as never,
      connection.model(Establishment.name, EstablishmentSchema) as never,
    );
    recipients = new FavoriteBackRecipientCheck(
      connection.model(User.name, UserSchema) as never,
      connection.model(Favorite.name, FavoriteSchema) as never,
      connection.model(Order.name, OrderSchema) as never,
    );
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const shopId = new Types.ObjectId();
  const ownerId = new Types.ObjectId();
  const merchantId = new Types.ObjectId();

  const seedOffer = async (
    over: Record<string, unknown> = {},
    shop: Record<string, unknown> = {},
  ) => {
    await col('establishments').deleteMany({});
    await col('establishments').insertOne({
      _id: shopId,
      name: 'Chez Ali',
      type: 'bakery',
      ownerId,
      status: EstablishmentStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      ...shop,
    });
    const offerId = new Types.ObjectId();
    await col('offers').insertOne({
      _id: offerId,
      title: 'Surprise bag',
      establishmentId: shopId,
      merchantId,
      status: OfferStatus.ACTIVE,
      isActive: true,
      isDeleted: false,
      totalQuantity: 4,
      reservedQuantity: 1,
      soldQuantity: 0,
      availableFrom: new Date(NOW.getTime() - HOUR),
      availableUntil: new Date(NOW.getTime() + 5 * HOUR),
      pickupTimeSlots: [{ startTime: '17:00', endTime: '19:00' }],
      pricing: { originalPrice: 20, discountedPrice: 7, currency: 'TND' },
      ...over,
    });
    return offerId.toHexString();
  };

  describe('FavoriteBackFactsLoader', () => {
    it('loads the facts of an orderable offer', async () => {
      const offerId = await seedOffer();

      await expect(loader.load(offerId, NOW)).resolves.toEqual({
        ok: true,
        facts: expect.objectContaining({
          offerId,
          shopName: 'Chez Ali',
          newPrice: 7,
          oldPrice: 20,
          bagsLeft: 3,
          ownerIds: [ownerId.toHexString(), merchantId.toHexString()],
        }),
      });
    });

    it.each([
      ['an offer that no longer exists', null, {}, 'offer_gone'],
      ['a deleted offer', { isDeleted: true }, {}, 'offer_gone'],
      ['a suspended shop', {}, { status: EstablishmentStatus.SUSPENDED }, 'shop_inactive'],
      ['an offer sold out again', { soldQuantity: 3 }, {}, 'not_orderable'],
    ])('stops on %s', async (_label, over, shop, reason) => {
      const offerId =
        over === null ? new Types.ObjectId().toHexString() : await seedOffer(over, shop);

      await expect(loader.load(offerId, NOW)).resolves.toEqual({ ok: false, reason });
    });

    it('reads an id that is not an ObjectId as a gone offer, never a crash', async () => {
      await expect(loader.load('not-an-id', NOW)).resolves.toEqual({
        ok: false,
        reason: 'offer_gone',
      });
    });
  });

  describe('FavoriteBackRecipientCheck', () => {
    const facts = (offerId: string): FavoriteBackFacts => ({
      offerId,
      shopName: 'Chez Ali',
      establishmentType: 'bakery',
      newPrice: 7,
      oldPrice: 20,
      currency: 'TND',
      bagsLeft: 3,
      pickupFrom: NOW,
      pickupUntil: new Date(NOW.getTime() + 5 * HOUR),
      ownerIds: [ownerId.toHexString(), merchantId.toHexString()],
    });

    const seedUser = async (over: Record<string, unknown> = {}) => {
      const userId = new Types.ObjectId();
      await col('users').insertOne({
        _id: userId,
        email: `${userId.toHexString()}@test.tn`,
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
        preferences: { language: 'fr' },
        ...over,
      });
      return userId;
    };
    const saveOffer = async (
      userId: Types.ObjectId,
      offerId: string,
      over: Record<string, unknown> = {},
    ) => {
      const saved = await col('favorites').insertOne({
        userId,
        type: FavoriteType.OFFER,
        itemId: new Types.ObjectId(offerId),
        isActive: true,
        preferences: { pushNotifications: true },
        ...over,
      });
      return saved;
    };
    const order = async (userId: Types.ObjectId, offerId: string, status: OrderStatus) => {
      const placed = await col('orders').insertOne({
        // Unique indexes: a null orderNumber or QR code collides on the second order.
        orderNumber: new Types.ObjectId().toHexString(),
        pickupDetails: { qrCode: new Types.ObjectId().toHexString() },
        customerId: userId,
        status,
        items: [{ offerId: new Types.ObjectId(offerId), quantity: 1 }],
      });
      return placed;
    };

    it('accepts a consumer who saved the offer, in their language', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'fr',
      });
    });

    it('reads an unknown language as English', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser({ preferences: { language: 'de' } });
      await saveOffer(userId, offerId);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'en',
      });
    });

    it.each([
      UserStatus.PENDING,
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
    ])('skips an account that is %s', async status => {
      const offerId = await seedOffer();
      const userId = await seedUser({ status });
      await saveOffer(userId, offerId);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: false,
        reason: 'user_ineligible',
      });
    });

    it.each([UserRole.MERCHANT, UserRole.ADMIN, UserRole.MODERATOR])(
      'skips a %s account',
      async role => {
        const offerId = await seedOffer();
        const userId = await seedUser({ role });
        await saveOffer(userId, offerId);

        await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
          ok: false,
          reason: 'user_ineligible',
        });
      },
    );

    it('skips an account that no longer exists', async () => {
      const offerId = await seedOffer();

      await expect(
        recipients.check(new Types.ObjectId().toHexString(), facts(offerId)),
      ).resolves.toEqual({ ok: false, reason: 'user_ineligible' });
    });

    it.each([
      ['removed the favourite', { isActive: false }],
      [
        'removed a favourite whose push was off',
        { isActive: false, preferences: { pushNotifications: false } },
      ],
      ['saved the shop, not the offer', { type: FavoriteType.ESTABLISHMENT }],
    ])('skips a person who %s', async (_label, over) => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId, over);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: false,
        reason: 'not_favourite',
      });
    });

    it('skips a person who muted this offer, as offer_muted: the favourite is still theirs', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId, { preferences: { pushNotifications: false } });

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: false,
        reason: 'offer_muted',
      });
    });

    it('only an explicit false mutes: a null switch still hears about the offer', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId, { preferences: { pushNotifications: null } });

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'fr',
      });
    });

    it('keeps a favourite saved before the push switch existed', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId, { preferences: {} });

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'fr',
      });
    });

    it('never tells the owner about their own offer', async () => {
      const offerId = await seedOffer();
      await col('users').insertOne({
        _id: ownerId,
        email: 'owner@test.tn',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
      });
      await saveOffer(ownerId, offerId);

      await expect(recipients.check(ownerId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: false,
        reason: 'owner',
      });
    });

    it('knows the owner by an id written in capitals', async () => {
      const offerId = await seedOffer();
      await col('users').deleteMany({ _id: ownerId });
      await col('users').insertOne({
        _id: ownerId,
        email: 'owner@test.tn',
        role: UserRole.CONSUMER,
        status: UserStatus.ACTIVE,
      });
      await saveOffer(ownerId, offerId);

      await expect(
        recipients.check(ownerId.toHexString().toUpperCase(), facts(offerId)),
      ).resolves.toEqual({ ok: false, reason: 'owner' });
    });

    it.each(['twelve-bytes', 'not-an-id', ''])(
      'reads %j, which is not a 24-character hex id, as no eligible person',
      async userId => {
        const offerId = await seedOffer();

        await expect(recipients.check(userId, facts(offerId))).resolves.toEqual({
          ok: false,
          reason: 'user_ineligible',
        });
      },
    );

    it.each([
      OrderStatus.PENDING,
      OrderStatus.PENDING_PAYMENT,
      OrderStatus.RESERVED,
      OrderStatus.CONFIRMED,
      OrderStatus.READY_FOR_PICKUP,
      OrderStatus.DRIVER_ASSIGNED,
      OrderStatus.OUT_FOR_DELIVERY,
    ])('skips a person whose order on this offer is %s', async status => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId);
      await order(userId, offerId, status);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: false,
        reason: 'open_order',
      });
    });

    it.each([
      OrderStatus.PICKED_UP,
      OrderStatus.COMPLETED,
      OrderStatus.DELIVERED,
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.REFUNDED,
    ])('tells a person whose order on this offer is %s', async status => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId);
      await order(userId, offerId, status);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'fr',
      });
    });

    it('an open order on another offer does not count', async () => {
      const offerId = await seedOffer();
      const userId = await seedUser();
      await saveOffer(userId, offerId);
      await order(userId, new Types.ObjectId().toHexString(), OrderStatus.CONFIRMED);

      await expect(recipients.check(userId.toHexString(), facts(offerId))).resolves.toEqual({
        ok: true,
        locale: 'fr',
      });
    });
  });
});
