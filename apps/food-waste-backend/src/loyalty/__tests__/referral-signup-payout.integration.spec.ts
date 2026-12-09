/**
 * Referrals pay on the first orders of the person invited (owner, 2026-12-09;
 * `.claude/work/referral-points-on-signup.md`), against a real MongoDB replica
 * set: real loyalty accounts, users, shops and orders, the real registration
 * and referral listeners, payout service and transaction. Only the leaderboard
 * cache is absent (no account here consents to the leaderboard).
 *
 * - A friend: 2 separate completed orders placed within 30 days of signing up
 *   pay the referrer and the friend 50 each (the friend confirmed and ACTIVE).
 * - A shop: 5 separate completed orders at the merchant's shops placed within
 *   30 days of its approval, the referrer's own not counted, pay the referrer
 *   50. Merchants get none.
 * - Unmet 2 days after its month ends, a referral expires. A met one waits for
 *   a payable referrer and never expires.
 * - A referral stored before the change (no `qualifiesOn`) continues under the
 *   new rule if still inside its deadline, and expires otherwise.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/loyalty/__tests__/referral-signup-payout
 */

import { OrderStatus, PointReasonCode } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminEstablishmentApprovedEvent, UserRegisteredEvent } from '../../common/events';
import { ORDER_COMPLETED_EVENT, OrderCompletedEvent } from '../../common/events/order.events';
import {
  USER_STATUS_WRITTEN_EVENT,
  UserStatusWrittenEvent,
} from '../../common/events/user-status.events';
import type { CronLockService } from '../../common/services/cron-lock.service';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import type { DonationsService } from '../../donations/donations.service';
import {
  EstablishmentSchema,
  EstablishmentStatus,
  type EstablishmentDocument,
} from '../../establishments/schemas/establishment.schema';
import type { LeaderboardCacheService } from '../../leaderboard/leaderboard-cache.service';
import { OrderSchema, type OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema, UserStatus, type UserDocument } from '../../users/schemas/user.schema';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import { REFERRAL_POINTS, REFERRAL_TARGET } from '../constants/referral-points';
import { ReferralEventsListener } from '../listeners/referral-events.listener';
import { UserEventsListener } from '../listeners/user-events.listener';
import { LoyaltyService } from '../loyalty.service';
import {
  BusinessReferralStatus,
  FriendReferralStatus,
  LoyaltyAccountSchema,
  ReferralQualifier,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import {
  ReferredIdentitySchema,
  type ReferredIdentityDocument,
} from '../schemas/referred-identity.schema';
import { GamificationService } from '../services/gamification.service';
import type { LeaderboardNotificationService } from '../services/leaderboard-notification.service';
import {
  ReferralSettlementService,
  SETTLEMENT_BATCH,
} from '../services/referral-settlement.service';

const MONGO_URI = requireMongoTestUri();
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number): Date => new Date(Date.now() - days * DAY);
// Orders are moved in time through the driver: Mongoose drops `createdAt` from
// an update (timestamps make it immutable), so the model would change nothing.

describe('referrals pay on the first orders of the person invited (real MongoDB)', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let identities: Model<ReferredIdentityDocument>;
  let users: Model<UserDocument>;
  let shops: Model<EstablishmentDocument>;
  let orders: Model<OrderDocument>;
  let gamification: GamificationService;
  let settlement: ReferralSettlementService;
  let registration: UserEventsListener;
  let referralEvents: ReferralEventsListener;
  let seq = 0;

  const aUser = async (over: Record<string, unknown> = {}): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await users.collection.insertOne({
      _id,
      email: `referral-${process.pid}-${++seq}@test.tn`,
      firstName: 'Amira',
      role: 'consumer',
      authProvider: 'local',
      status: UserStatus.PENDING,
      isEmailVerified: false,
      deletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...over,
    });
    return _id;
  };

  /** A consumer who has shared their code: verified, ACTIVE, with a points account. */
  const aReferrer = async (): Promise<{ id: Types.ObjectId; code: string }> => {
    const id = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
    await gamification.createLoyaltyAccountForNewUser(id.toString());
    const code = await gamification.generateReferralCode(id.toString());
    return { id, code };
  };

  /** What `user.registered` carries for an account created with `code`. */
  const registered = async (userId: Types.ObjectId, code: string, role = 'consumer') => {
    const user = await users.findById(userId).select('email').lean();
    await registration.handleUserRegisteredLegacy(
      new UserRegisteredEvent(
        userId.toString(),
        user?.email as string,
        role,
        new Date(),
        undefined,
        code,
      ),
    );
  };

  /** The friend's account confirmed (ACTIVE, email verified), with its points account. */
  const confirm = async (userId: Types.ObjectId): Promise<void> => {
    await users.updateOne(
      { _id: userId },
      { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
    );
    if (!(await accounts.exists({ userId }))) {
      await gamification.createLoyaltyAccountForNewUser(userId.toString());
    }
    await referralEvents.onStatusWritten(new UserStatusWrittenEvent(userId.toString()));
  };

  /** A consumer invited by `referrer`, confirmed, with nothing bought yet. */
  const aFriendOf = async (referrer: { code: string }): Promise<Types.ObjectId> => {
    const friend = await aUser();
    await registered(friend, referrer.code);
    await confirm(friend);
    return friend;
  };

  const aShop = async (ownerId: Types.ObjectId, status: EstablishmentStatus) => {
    const _id = new Types.ObjectId();
    await shops.collection.insertOne({
      _id,
      ownerId,
      name: `Shop ${++seq}`,
      status,
      isDeleted: false,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    return _id;
  };

  const approved = async (shopId: Types.ObjectId, ownerId: Types.ObjectId) => {
    await shops.updateOne({ _id: shopId }, { $set: { status: EstablishmentStatus.ACTIVE } });
    await referralEvents.onShopApproved(
      new AdminEstablishmentApprovedEvent(
        shopId.toString(),
        new Types.ObjectId().toString(),
        'admin@test.local',
        'Shop',
        ownerId.toString(),
      ),
    );
  };

  /** A merchant invited by `referrer`, with one shop approved by an admin. */
  const anApprovedMerchantOf = async (referrer: { code: string }) => {
    const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
    const shop = await aShop(merchant, EstablishmentStatus.PENDING);
    await registered(merchant, referrer.code, 'merchant');
    await approved(shop, merchant);
    return { merchant, shop };
  };

  interface OrderSpec {
    customer: Types.ObjectId;
    merchant?: Types.ObjectId;
    shop?: Types.ObjectId;
    status?: OrderStatus;
    createdAt?: Date;
    bags?: number;
    isDeleted?: boolean;
  }

  /** An order as stored; completed (PICKED_UP) and placed now unless said otherwise. */
  const anOrder = async (spec: OrderSpec): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await orders.collection.insertOne({
      _id,
      orderNumber: `REF-${process.pid}-${++seq}`,
      pickupDetails: { qrCode: `QR-${_id.toHexString()}` },
      customerId: spec.customer,
      merchantId: spec.merchant ?? new Types.ObjectId(),
      establishmentId: spec.shop ?? new Types.ObjectId(),
      items: [{ offerId: new Types.ObjectId(), quantity: spec.bags ?? 1 }],
      status: spec.status ?? OrderStatus.PICKED_UP,
      isDeleted: spec.isDeleted ?? false,
      createdAt: spec.createdAt ?? new Date(),
      updatedAt: new Date(),
    });
    return _id;
  };

  /** `order.completed` for an order, as the pickup and delivery paths emit it. */
  const completedEvent = async (orderId: Types.ObjectId): Promise<OrderCompletedEvent> => {
    const order = await orders.collection.findOne({ _id: orderId });
    if (!order) {
      throw new Error('no order');
    }
    return new OrderCompletedEvent(
      orderId.toString(),
      String(order['customerId']),
      String(order['merchantId']),
      new Types.ObjectId().toString(),
      10,
      new Date(),
      { itemCount: 1, deliveryMode: 'pickup' },
      10,
      String(order['establishmentId']),
    );
  };

  /** Places a completed order and delivers its `order.completed` to the listener. */
  const completes = async (spec: OrderSpec): Promise<Types.ObjectId> => {
    const orderId = await anOrder(spec);
    await referralEvents.onOrderCompleted(await completedEvent(orderId));
    return orderId;
  };

  /** A friend's `count` completed orders, each through its event. */
  const friendBuys = async (friend: Types.ObjectId, count: number): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
      await completes({ customer: friend });
    }
  };

  /** `count` completed sales at a merchant's shop, each to a different customer. */
  const shopSells = async (
    merchant: Types.ObjectId,
    shop: Types.ObjectId,
    count: number,
  ): Promise<void> => {
    for (let i = 0; i < count; i += 1) {
      await completes({ customer: new Types.ObjectId(), merchant, shop });
    }
  };

  /** Moves a friend referral's month to [start, end). */
  const friendMonth = async (
    referrer: Types.ObjectId,
    friend: Types.ObjectId,
    start: Date,
    end: Date,
  ): Promise<void> => {
    await accounts.updateOne(
      { userId: referrer },
      { $set: { 'friendReferrals.$[r].referredAt': start, 'friendReferrals.$[r].expiresAt': end } },
      { arrayFilters: [{ 'r.friendUserId': friend }] },
    );
  };

  /** Moves a shop referral's month to [start, end). */
  const shopMonth = async (
    referrer: Types.ObjectId,
    merchant: Types.ObjectId,
    start: Date,
    end: Date,
  ): Promise<void> => {
    await accounts.updateOne(
      { userId: referrer },
      {
        $set: {
          'businessReferrals.$[r].windowStartsAt': start,
          'businessReferrals.$[r].expiresAt': end,
        },
      },
      { arrayFilters: [{ 'r.businessUserId': merchant }] },
    );
  };

  const accountOf = async (userId: Types.ObjectId) => {
    const account = await accounts.findOne({ userId }).lean();
    return account;
  };

  const pointsOf = async (userId: Types.ObjectId): Promise<number> =>
    (await accountOf(userId))?.availablePoints ?? 0;

  const codesOf = async (userId: Types.ObjectId): Promise<string[]> =>
    ((await accountOf(userId))?.pointsHistory ?? [])
      .map(row => row.reasonCode as string | undefined)
      .filter((code): code is string => code !== undefined);

  const friendReferral = async (referrer: Types.ObjectId) =>
    (await accountOf(referrer))?.friendReferrals[0];

  const shopReferral = async (referrer: Types.ObjectId) =>
    (await accountOf(referrer))?.businessReferrals[0];

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `referral_signup_payout_${process.pid}_${Date.now()}`,
      serverSelectionTimeoutMS: 8000,
    });
    await connection.asPromise();
    accounts = connection.model(
      'LoyaltyAccount',
      LoyaltyAccountSchema,
    ) as unknown as Model<LoyaltyAccountDocument>;
    identities = connection.model(
      'ReferredIdentity',
      ReferredIdentitySchema,
    ) as unknown as Model<ReferredIdentityDocument>;
    users = connection.model('User', UserSchema) as unknown as Model<UserDocument>;
    shops = connection.model(
      'Establishment',
      EstablishmentSchema,
    ) as unknown as Model<EstablishmentDocument>;
    orders = connection.model('Order', OrderSchema) as unknown as Model<OrderDocument>;
    const seasons = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    for (const model of [accounts, identities, users, shops, orders, seasons] as Model<unknown>[]) {
      await model.createCollection();
      await model.syncIndexes();
    }

    const loyalty = new LoyaltyService(
      accounts,
      {} as unknown as Model<OrderDocument>,
      {} as unknown as DonationsService,
      {} as unknown as LeaderboardCacheService,
      {} as unknown as LeaderboardNotificationService,
    );
    gamification = new GamificationService(accounts, identities, users, loyalty, seasons);
    const cronLock = {
      runExclusive: async (_name: string, _ttl: number, task: () => Promise<void>) => {
        await task();
        return true;
      },
    } as unknown as CronLockService;
    settlement = new ReferralSettlementService(accounts, users, shops, orders, loyalty, cronLock);
    registration = new UserEventsListener(gamification, settlement);
    referralEvents = new ReferralEventsListener(settlement);
  }, 60_000);

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('the rule is 2 orders for a friend, 5 sales for a shop, in 30 days, 50 points each', () => {
    expect(REFERRAL_TARGET).toMatchObject({ friendOrders: 2, shopSales: 5, windowDays: 30 });
    expect(REFERRAL_POINTS).toEqual({ friendReferrer: 50, friendJoiner: 50, shopReferrer: 50 });
  });

  describe('a friend', () => {
    it('signs up: nothing is paid, and the month runs 30 days from sign-up', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();

      await registered(friend, referrer.code);
      await confirm(friend);

      const referral = await friendReferral(referrer.id);
      expect(referral).toMatchObject({
        friendUserId: friend,
        status: FriendReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.FIRST_ORDERS,
      });
      expect(referral?.expiresAt?.getTime()).toBe((referral?.referredAt.getTime() ?? 0) + 30 * DAY);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
    });

    it('one completed order pays nothing; the second pays the referrer and the friend 50 each', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);

      await friendBuys(friend, 1);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);

      await friendBuys(friend, 1);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.FRIEND_FIRST_ORDERS]);
      expect(await codesOf(friend)).toEqual([PointReasonCode.INVITE_FIRST_ORDERS]);
      const row = (await accountOf(friend))?.pointsHistory[0];
      expect(row?.reasonParams).toEqual({ orders: 2 });
      const referral = await friendReferral(referrer.id);
      expect(referral).toMatchObject({ status: FriendReferralStatus.COMPLETED, pointsAwarded: 50 });
      expect((await accountOf(referrer.id))?.friendReferralsCompleted).toBe(1);
    });

    it('one order of 2 bags is one order: nothing is paid', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);

      await completes({ customer: friend, bags: 2 });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);
    });

    it.each([OrderStatus.PICKED_UP, OrderStatus.DELIVERED, OrderStatus.COMPLETED])(
      'orders that end %s count',
      async status => {
        const referrer = await aReferrer();
        const friend = await aFriendOf(referrer);

        await completes({ customer: friend, status });
        await completes({ customer: friend, status });

        expect(await pointsOf(referrer.id)).toBe(50);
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
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.REFUNDED,
    ])('a %s order does not count, by the event or the daily run', async status => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);

      await completes({ customer: friend });
      await completes({ customer: friend, status });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
    });

    it('a deleted order does not count', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);

      await completes({ customer: friend });
      await completes({ customer: friend, isDeleted: true });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('the month is [sign-up, sign-up + 30 days): an order at its end or before its start does not count', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      const start = daysAgo(10);
      const end = new Date(start.getTime() + 30 * DAY);
      await friendMonth(referrer.id, friend, start, end);

      await completes({ customer: friend, createdAt: new Date(start.getTime() - 1) });
      await completes({ customer: friend, createdAt: end });
      await settlement.runSettlement();
      expect(await pointsOf(referrer.id)).toBe(0);

      await completes({ customer: friend, createdAt: start });
      expect(await pointsOf(referrer.id)).toBe(0);
      await completes({ customer: friend, createdAt: new Date(end.getTime() - 1) });

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('an order placed in the month and completed within 2 days after it still pays', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await friendMonth(referrer.id, friend, daysAgo(31), daysAgo(1));
      await completes({ customer: friend, createdAt: daysAgo(5) });

      await settlement.runSettlement();
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);

      await completes({ customer: friend, createdAt: daysAgo(1.5) });

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('short of 2 orders 2 days after the month: the daily run expires it, and later orders pay nothing', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await completes({ customer: friend, createdAt: daysAgo(20) });
      await friendMonth(referrer.id, friend, daysAgo(33), daysAgo(3));

      await settlement.runSettlement();
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.EXPIRED);

      await friendBuys(friend, 3);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.EXPIRED);
    });

    it('2 orders after the month ended: expired, never paid', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await friendMonth(referrer.id, friend, daysAgo(40), daysAgo(10));

      await friendBuys(friend, 2);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.EXPIRED);
    });

    it('the daily run pays 2 orders whose events were missed', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await anOrder({ customer: friend });
      await anOrder({ customer: friend });

      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('events again, the daily run, five calls at once and a third order: paid once', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      const first = await anOrder({ customer: friend });
      const second = await anOrder({ customer: friend });

      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const paid = await settlement.settleFriendReferral(friend.toString());
          return paid;
        }),
      );
      await referralEvents.onOrderCompleted(await completedEvent(first));
      await referralEvents.onOrderCompleted(await completedEvent(second));
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
      await friendBuys(friend, 1);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect((await accountOf(referrer.id))?.friendReferralsCompleted).toBe(1);
    });

    it('an order refunded after the payment takes nothing back', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      const first = await completes({ customer: friend });
      await completes({ customer: friend });

      await orders.collection.updateOne({ _id: first }, { $set: { status: OrderStatus.REFUNDED } });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.COMPLETED);
    });

    it('2 orders before the email is confirmed: paid when it is, even after the month', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await gamification.createLoyaltyAccountForNewUser(friend.toString());
      await friendBuys(friend, 2);
      expect(await pointsOf(referrer.id)).toBe(0);
      await friendMonth(referrer.id, friend, daysAgo(40), daysAgo(10));
      await orders.collection.updateMany(
        { customerId: friend },
        { $set: { createdAt: daysAgo(20) } },
      );

      // Met, so the daily run never expires it while it waits.
      await settlement.runSettlement();
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);

      await confirm(friend);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it.each([
      UserStatus.PENDING,
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
    ])('a %s friend with 2 orders: nothing is paid, the referral waits', async status => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await users.updateOne({ _id: friend }, { $set: { status } });

      await friendBuys(friend, 2);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);
    });

    it('ACTIVE but not confirmed (a stored inconsistency): nothing is paid', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await users.updateOne({ _id: friend }, { $set: { isEmailVerified: false } });

      await friendBuys(friend, 2);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a suspended friend made ACTIVE again is paid by the status event', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await users.updateOne({ _id: friend }, { $set: { status: UserStatus.SUSPENDED } });
      await friendBuys(friend, 2);

      await confirm(friend);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it.each([
      UserStatus.PENDING,
      UserStatus.SUSPENDED,
      UserStatus.BLOCKED,
      UserStatus.DELETED,
      UserStatus.ANONYMIZED,
    ])(
      'a %s referrer is not paid, nor the friend; the met referral waits past its month, and pays once the referrer is ACTIVE',
      async status => {
        const referrer = await aReferrer();
        const friend = await aFriendOf(referrer);
        await users.updateOne({ _id: referrer.id }, { $set: { status } });

        await friendBuys(friend, 2);
        // Both placed inside a month that ended 10 days ago: met, so never expired.
        await friendMonth(referrer.id, friend, daysAgo(40), daysAgo(10));
        await orders.collection.updateMany(
          { customerId: friend },
          { $set: { createdAt: daysAgo(20) } },
        );
        await settlement.runSettlement();
        expect(await pointsOf(referrer.id)).toBe(0);
        expect(await pointsOf(friend)).toBe(0);
        expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);

        await users.updateOne({ _id: referrer.id }, { $set: { status: UserStatus.ACTIVE } });
        await settlement.runSettlement();

        expect(await pointsOf(referrer.id)).toBe(50);
        expect(await pointsOf(friend)).toBe(50);
      },
    );

    it('the friend has no points account: nothing moves, and it pays once the account exists', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      // Sign-up opens the friend's points account; this friend has lost it.
      await accounts.deleteOne({ userId: friend });
      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
      );
      await friendBuys(friend, 2);

      expect(await settlement.settleFriendReferral(friend.toString())).toBe(false);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await friendReferral(referrer.id))?.status).toBe(FriendReferralStatus.PENDING);

      await gamification.createLoyaltyAccountForNewUser(friend.toString());
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it("the referrer's orders, or another customer's, never count for the friend", async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);

      await completes({ customer: referrer.id });
      await completes({ customer: new Types.ObjectId() });
      await completes({ customer: friend });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });
  });

  describe('a shop', () => {
    it('signs up: nothing yet and no month before approval; approved: its month starts, still nothing paid', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);

      await registered(merchant, referrer.code, 'merchant');
      const waiting = await shopReferral(referrer.id);
      expect(waiting).toMatchObject({
        businessUserId: merchant,
        status: BusinessReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.FIRST_SALES,
      });
      expect(waiting?.windowStartsAt).toBeUndefined();
      expect(waiting?.expiresAt).toBeUndefined();

      const before = Date.now();
      await approved(shop, merchant);

      const started = await shopReferral(referrer.id);
      expect(started?.windowStartsAt?.getTime()).toBeGreaterThanOrEqual(before);
      expect(started?.expiresAt?.getTime()).toBe(
        (started?.windowStartsAt?.getTime() ?? 0) + 30 * DAY,
      );
      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('4 completed sales pay nothing; the 5th pays the referrer 50, the merchant none', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);

      await shopSells(merchant, shop, 4);
      expect(await pointsOf(referrer.id)).toBe(0);

      await shopSells(merchant, shop, 1);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.SHOP_FIRST_SALES]);
      expect((await accountOf(referrer.id))?.pointsHistory[0]?.reasonParams).toEqual({
        orders: 5,
      });
      expect(await accountOf(merchant)).toBeNull();
      const referral = await shopReferral(referrer.id);
      expect(referral).toMatchObject({
        status: BusinessReferralStatus.COMPLETED,
        pointsAwarded: 50,
        establishmentId: shop,
      });
      expect((await accountOf(referrer.id))?.businessReferralsCompleted).toBe(1);
    });

    it('5 orders by one customer are 5 sales', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      const regular = new Types.ObjectId();

      for (let i = 0; i < 5; i += 1) {
        await completes({ customer: regular, merchant, shop });
      }

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('one order of 5 bags is one sale', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);

      await completes({ customer: new Types.ObjectId(), merchant, shop, bags: 5 });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it("the referrer's own orders at the shop do not count", async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);

      await shopSells(merchant, shop, 4);
      await completes({ customer: referrer.id, merchant, shop });
      await completes({ customer: referrer.id, merchant, shop });
      await settlement.runSettlement();
      expect(await pointsOf(referrer.id)).toBe(0);

      await shopSells(merchant, shop, 1);

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it.each([
      OrderStatus.CANCELLED,
      OrderStatus.EXPIRED,
      OrderStatus.REFUNDED,
      OrderStatus.CONFIRMED,
    ])('a %s sale does not count', async status => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);

      await shopSells(merchant, shop, 4);
      await completes({ customer: new Types.ObjectId(), merchant, shop, status });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('sales across two shops of the same merchant count together', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      const second = await aShop(merchant, EstablishmentStatus.ACTIVE);

      await shopSells(merchant, shop, 3);
      await shopSells(merchant, second, 2);

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it("another merchant's sales never count", async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      const other = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });

      await shopSells(merchant, shop, 4);
      await shopSells(other, await aShop(other, EstablishmentStatus.ACTIVE), 3);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('the month is [approval, approval + 30 days): sales before it or at its end do not count', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      const start = daysAgo(10);
      const end = new Date(start.getTime() + 30 * DAY);
      await shopMonth(referrer.id, merchant, start, end);
      const customer = () => new Types.ObjectId();

      await completes({
        customer: customer(),
        merchant,
        shop,
        createdAt: new Date(start.getTime() - 1),
      });
      await completes({ customer: customer(), merchant, shop, createdAt: end });
      for (let i = 0; i < 4; i += 1) {
        await completes({ customer: customer(), merchant, shop, createdAt: start });
      }
      await settlement.runSettlement();
      expect(await pointsOf(referrer.id)).toBe(0);

      await completes({
        customer: customer(),
        merchant,
        shop,
        createdAt: new Date(end.getTime() - 1),
      });

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('a second approval, or a second shop approved later, does not restart the month', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      const first = (await shopReferral(referrer.id))?.windowStartsAt;

      await approved(shop, merchant);
      await approved(await aShop(merchant, EstablishmentStatus.PENDING), merchant);
      await settlement.runSettlement();

      expect((await shopReferral(referrer.id))?.windowStartsAt).toEqual(first);
    });

    it('a shop already approved when the code arrives: its month starts at sign-up', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.ACTIVE);

      await registered(merchant, referrer.code, 'merchant');
      expect((await shopReferral(referrer.id))?.windowStartsAt).toBeInstanceOf(Date);

      await shopSells(merchant, shop, 5);
      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('an approval the event missed: the daily run starts the month, and the sales pay', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');
      await shops.updateOne({ _id: shop }, { $set: { status: EstablishmentStatus.ACTIVE } });

      await settlement.runSettlement();
      expect((await shopReferral(referrer.id))?.windowStartsAt).toBeInstanceOf(Date);

      for (let i = 0; i < 5; i += 1) {
        await anOrder({ customer: new Types.ObjectId(), merchant, shop });
      }
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it.each([
      EstablishmentStatus.PENDING,
      EstablishmentStatus.REJECTED,
      EstablishmentStatus.SUSPENDED,
      EstablishmentStatus.INACTIVE,
    ])('a %s shop starts no month, even on the approval event or the daily run', async status => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, status);
      await registered(merchant, referrer.code, 'merchant');

      await referralEvents.onShopApproved(
        new AdminEstablishmentApprovedEvent(
          shop.toString(),
          new Types.ObjectId().toString(),
          'admin@test.local',
          'Shop',
          merchant.toString(),
        ),
      );
      await settlement.runSettlement();

      expect((await shopReferral(referrer.id))?.windowStartsAt).toBeUndefined();
      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a deleted shop still marked ACTIVE starts no month', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.ACTIVE);
      await shops.updateOne({ _id: shop }, { $set: { isDeleted: true } });

      await registered(merchant, referrer.code, 'merchant');
      await settlement.runSettlement();

      expect((await shopReferral(referrer.id))?.windowStartsAt).toBeUndefined();
    });

    it('a shop never approved keeps its referral waiting: no month, so nothing expires', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');
      await accounts.updateOne(
        { userId: referrer.id },
        { $set: { 'businessReferrals.0.referredAt': daysAgo(200) } },
      );

      await settlement.runSettlement();

      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.PENDING);
    });

    it('short of 5 sales 2 days after its month: expired; one day after: still waiting', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      await shopSells(merchant, shop, 4);

      await shopMonth(referrer.id, merchant, daysAgo(31), daysAgo(1));
      await settlement.runSettlement();
      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.PENDING);

      await shopMonth(referrer.id, merchant, daysAgo(33), daysAgo(3));
      await orders.collection.updateMany(
        { merchantId: merchant },
        { $set: { createdAt: daysAgo(10) } },
      );
      await settlement.runSettlement();
      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.EXPIRED);

      await shopSells(merchant, shop, 5);
      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('5 sales while the referrer is suspended: waits past its month, paid once the referrer is ACTIVE', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      await users.updateOne({ _id: referrer.id }, { $set: { status: UserStatus.SUSPENDED } });
      await shopSells(merchant, shop, 5);
      await orders.collection.updateMany(
        { merchantId: merchant },
        { $set: { createdAt: daysAgo(20) } },
      );
      await shopMonth(referrer.id, merchant, daysAgo(40), daysAgo(10));

      await settlement.runSettlement();
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.PENDING);

      await users.updateOne({ _id: referrer.id }, { $set: { status: UserStatus.ACTIVE } });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('approvals, sales events, the daily run and five calls at once: paid once', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      for (let i = 0; i < 5; i += 1) {
        await anOrder({ customer: new Types.ObjectId(), merchant, shop });
      }

      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const paid = await settlement.settleBusinessReferral(merchant.toString());
          return paid;
        }),
      );
      await approved(shop, merchant);
      await shopSells(merchant, shop, 1);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect((await accountOf(referrer.id))?.businessReferralsCompleted).toBe(1);
    });

    it('two calls that both start the month keep the first one', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');
      await shops.updateMany(
        { ownerId: merchant },
        { $set: { status: EstablishmentStatus.ACTIVE } },
      );

      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const paid = await settlement.settleBusinessReferral(merchant.toString());
          return paid;
        }),
      );
      const first = (await shopReferral(referrer.id))?.windowStartsAt;
      await settlement.settleBusinessReferral(merchant.toString());

      expect(first).toBeInstanceOf(Date);
      expect((await shopReferral(referrer.id))?.windowStartsAt).toEqual(first);
    });

    it('a call that read the referral before another started its month keeps that month', async () => {
      const referrer = await aReferrer();
      const { merchant } = await anApprovedMerchantOf(referrer);
      const started = await shopReferral(referrer.id);
      // The read a second call made before the first call's write landed: no month yet.
      const stale = await accounts
        .findOne({ userId: referrer.id })
        .select({ userId: 1, businessReferrals: 1 })
        .lean();
      for (const referral of stale?.businessReferrals ?? []) {
        delete referral.windowStartsAt;
        delete referral.expiresAt;
      }
      jest.spyOn(accounts, 'findOne').mockReturnValueOnce({
        select: () => ({ lean: () => stale }),
      } as never);

      await new Promise(resolve => setTimeout(resolve, 5));
      await settlement.settleBusinessReferral(merchant.toString());

      const after = await shopReferral(referrer.id);
      expect(after?.windowStartsAt).toEqual(started?.windowStartsAt);
      expect(after?.expiresAt).toEqual(started?.expiresAt);
    });
  });

  describe('a referral stored under the old rule', () => {
    const oldFriend = async (
      referrer: Types.ObjectId,
      friend: Types.ObjectId,
      referredAt: Date,
      expiresAt: Date,
    ) => {
      await accounts.updateOne(
        { userId: referrer },
        {
          $push: {
            friendReferrals: {
              friendUserId: friend,
              referredAt,
              expiresAt,
              friendBagCount: 1,
              status: FriendReferralStatus.PENDING,
              pointsAwarded: 0,
            },
          },
        },
      );
    };

    const oldShop = async (referrer: Types.ObjectId, merchant: Types.ObjectId, expiresAt: Date) => {
      await accounts.updateOne(
        { userId: referrer },
        {
          $push: {
            businessReferrals: {
              businessUserId: merchant,
              referredAt: daysAgo(10),
              expiresAt,
              businessOrderCount: 3,
              status: BusinessReferralStatus.PENDING,
              pointsAwarded: 0,
            },
          },
        },
      );
    };

    const confirmedFriend = async (): Promise<Types.ObjectId> => {
      const friend = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
      await gamification.createLoyaltyAccountForNewUser(friend.toString());
      return friend;
    };

    it('a friend still in time continues under the new rule, counted from its real orders, keeping its deadline', async () => {
      const referrer = await aReferrer();
      const friend = await confirmedFriend();
      const referredAt = daysAgo(10);
      const expiresAt = new Date(referredAt.getTime() + 30 * DAY);
      await oldFriend(referrer.id, friend, referredAt, expiresAt);
      await anOrder({ customer: friend, createdAt: daysAgo(8) });

      await settlement.runSettlement();
      expect(await friendReferral(referrer.id)).toMatchObject({
        status: FriendReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.FIRST_ORDERS,
        expiresAt,
      });

      await friendBuys(friend, 1);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('a friend in time with 2 orders already is paid by the run that converts it', async () => {
      const referrer = await aReferrer();
      const friend = await confirmedFriend();
      await oldFriend(referrer.id, friend, daysAgo(10), new Date(Date.now() + 20 * DAY));
      await anOrder({ customer: friend, createdAt: daysAgo(9) });
      await anOrder({ customer: friend, createdAt: daysAgo(2) });

      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('a friend past its deadline expires unpaid, even with 2 orders', async () => {
      const referrer = await aReferrer();
      const friend = await confirmedFriend();
      await oldFriend(referrer.id, friend, daysAgo(40), daysAgo(10));
      await anOrder({ customer: friend, createdAt: daysAgo(30) });
      await anOrder({ customer: friend, createdAt: daysAgo(20) });

      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
      expect(await friendReferral(referrer.id)).toMatchObject({
        status: FriendReferralStatus.EXPIRED,
      });
    });

    it('is never paid by an event before the daily run converts it', async () => {
      const referrer = await aReferrer();
      const friend = await confirmedFriend();
      await oldFriend(referrer.id, friend, daysAgo(10), new Date(Date.now() + 20 * DAY));

      await friendBuys(friend, 2);

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a shop in time with an approved shop: converted, its month starts at that run', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.ACTIVE);
      const oldDeadline = new Date(Date.now() + 5 * DAY);
      await oldShop(referrer.id, merchant, oldDeadline);
      const before = Date.now();

      await settlement.runSettlement();

      const referral = await shopReferral(referrer.id);
      expect(referral).toMatchObject({
        status: BusinessReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.FIRST_SALES,
      });
      expect(referral?.windowStartsAt?.getTime()).toBeGreaterThanOrEqual(before);
      expect(referral?.expiresAt?.getTime()).toBe(
        (referral?.windowStartsAt?.getTime() ?? 0) + 30 * DAY,
      );

      await shopSells(merchant, shop, 5);
      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('a shop in time not approved yet: converted, its month starts at approval', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);
      await oldShop(referrer.id, merchant, new Date(Date.now() + 5 * DAY));

      await settlement.runSettlement();
      const converted = await shopReferral(referrer.id);
      expect(converted?.qualifiesOn).toBe(ReferralQualifier.FIRST_SALES);
      expect(converted?.windowStartsAt).toBeUndefined();
      expect(converted?.expiresAt).toBeUndefined();

      await approved(shop, merchant);
      expect((await shopReferral(referrer.id))?.windowStartsAt).toBeInstanceOf(Date);
    });

    it('a shop past its deadline expires unpaid', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.ACTIVE);
      await oldShop(referrer.id, merchant, daysAgo(1));

      await settlement.runSettlement();
      await shopSells(merchant, shop, 5);

      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.EXPIRED);
    });
  });

  describe('every other path', () => {
    it('a payment that fails part way pays nobody, keeps the referral waiting, and the next try pays once', async () => {
      const referrer = await aReferrer();
      const friend = await aFriendOf(referrer);
      await anOrder({ customer: friend });
      await anOrder({ customer: friend });
      // The referrer's credit succeeds, then the friend's fails: the claim and
      // the referrer's credit must roll back with it.
      const real = LoyaltyService.prototype.creditPointsInTransaction;
      let failed = false;
      jest
        .spyOn(LoyaltyService.prototype, 'creditPointsInTransaction')
        .mockImplementation(async function (this: LoyaltyService, userId, ...rest) {
          if (!failed && userId === friend.toString()) {
            failed = true;
            throw new Error('ledger unavailable');
          }
          const account = await real.call(this, userId, ...rest);
          return account;
        });

      await expect(settlement.settleFriendReferral(friend.toString())).rejects.toThrow(
        'ledger unavailable',
      );
      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
      const waiting = await accountOf(referrer.id);
      expect(waiting?.friendReferrals[0]?.status).toBe(FriendReferralStatus.PENDING);
      expect(waiting?.friendReferralsCompleted ?? 0).toBe(0);

      await settlement.runSettlement();
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.FRIEND_FIRST_ORDERS]);
    });

    it('a shop payment that fails pays nothing and keeps the referral waiting; the next try pays once', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      await shopSells(merchant, shop, 4);
      jest
        .spyOn(LoyaltyService.prototype, 'creditPointsInTransaction')
        .mockRejectedValueOnce(new Error('ledger unavailable'));

      // The order event logs the failure instead of throwing at the pickup.
      await shopSells(merchant, shop, 1);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await shopReferral(referrer.id))?.status).toBe(BusinessReferralStatus.PENDING);

      await settlement.runSettlement();
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.SHOP_FIRST_SALES]);
    });

    it('an order event whose friend side throws still settles the shop side', async () => {
      const referrer = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(referrer);
      await shopSells(merchant, shop, 4);
      jest
        .spyOn(settlement, 'settleFriendReferral')
        .mockRejectedValue(new Error('friend side down'));

      await expect(
        completes({ customer: new Types.ObjectId(), merchant, shop }),
      ).resolves.toBeInstanceOf(Types.ObjectId);

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('a malformed id, or a user nobody invited: nothing is paid and nothing is written', async () => {
      const referrer = await aReferrer();
      const stranger = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
      await anOrder({ customer: stranger });
      await anOrder({ customer: stranger });
      const before = await accountOf(referrer.id);

      expect(await settlement.settleFriendReferral('not-an-id')).toBe(false);
      expect(await settlement.settleBusinessReferral('not-an-id')).toBe(false);
      expect(await settlement.settleFriendReferral(stranger.toString())).toBe(false);
      expect(await settlement.settleBusinessReferral(stranger.toString())).toBe(false);
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent('not-an-id'));
      await referralEvents.onOrderCompleted(
        new OrderCompletedEvent('x', 'not-an-id', '', '', 0, new Date()),
      );

      expect(await accountOf(referrer.id)).toEqual(before);
      expect(await accountOf(stranger)).toBeNull();
    });

    it('an unknown code, or the referrer naming their own: no referral, no points', async () => {
      const referrer = await aReferrer();
      const friend = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });

      await registered(friend, 'NOBODY-0000');
      await registered(referrer.id, referrer.code);

      const account = await accountOf(referrer.id);
      expect(account?.friendReferrals ?? []).toHaveLength(0);
      expect(account?.referralCount ?? 0).toBe(0);
      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a friend already invited by someone else counts for the first referrer only', async () => {
      const first = await aReferrer();
      const second = await aReferrer();
      const friend = await aUser();

      await registered(friend, first.code);
      await registered(friend, second.code);
      await confirm(friend);
      await friendBuys(friend, 2);
      await settlement.runSettlement();

      expect(await pointsOf(first.id)).toBe(50);
      expect(await pointsOf(second.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(50);
      expect((await accountOf(second.id))?.friendReferrals ?? []).toHaveLength(0);
    });

    it('in the daily run, one referral that throws does not stop the others; the next run pays it', async () => {
      const referrer = await aReferrer();
      const failing = await aFriendOf(referrer);
      const fine = await aFriendOf(referrer);
      for (const friend of [failing, fine]) {
        await anOrder({ customer: friend });
        await anOrder({ customer: friend });
      }
      const real = settlement.settleFriendReferral.bind(settlement);
      const settle = jest.spyOn(settlement, 'settleFriendReferral').mockImplementation(async id => {
        if (id === failing.toString()) {
          throw new Error('write conflict');
        }
        const paid = await real(id);
        return paid;
      });

      await settlement.runSettlement();
      expect(await pointsOf(fine)).toBe(50);
      expect(await pointsOf(failing)).toBe(0);

      settle.mockRestore();
      await settlement.runSettlement();

      expect(await pointsOf(failing)).toBe(50);
      expect(await pointsOf(referrer.id)).toBe(100);
    });

    it('the loyalty screen counts what can pay: pending under the new rule, completed, never an old-rule one', async () => {
      const referrer = await aReferrer();
      await aFriendOf(referrer);
      const paidFriend = await aFriendOf(referrer);
      const waitingMerchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await registered(waitingMerchant, referrer.code, 'merchant');
      await friendBuys(paidFriend, 2);
      await accounts.updateOne(
        { userId: referrer.id },
        {
          $push: {
            friendReferrals: {
              friendUserId: new Types.ObjectId(),
              referredAt: new Date(),
              expiresAt: new Date(Date.now() + 20 * DAY),
              friendBagCount: 1,
              status: FriendReferralStatus.PENDING,
              pointsAwarded: 0,
            },
          },
        },
      );

      const stats = await gamification.getGamificationStats(referrer.id.toString());

      expect(stats.friendReferrals).toMatchObject({ pending: 1, completed: 1, pointsReward: 50 });
      expect(stats.friendReferrals.pendingDetails).toEqual([
        { referredAt: expect.any(String) as string },
      ]);
      expect(stats.businessReferrals).toMatchObject({ pending: 1, completed: 0, pointsReward: 50 });
    });
  });

  describe('the daily run', () => {
    /** `count` confirmed friends, with a points account or without one, each with 2 completed orders. */
    const confirmedBuyers = async (
      count: number,
      withAccount: boolean,
    ): Promise<Types.ObjectId[]> => {
      const ids = Array.from({ length: count }, () => new Types.ObjectId());
      await users.collection.insertMany(
        ids.map(_id => ({
          _id,
          email: `stuck-${_id.toHexString()}@test.tn`,
          firstName: 'Amira',
          role: 'consumer',
          authProvider: 'local',
          status: UserStatus.ACTIVE,
          isEmailVerified: true,
          deletedAt: null,
        })),
      );
      if (withAccount) {
        await accounts.collection.insertMany(
          ids.map(userId => ({
            userId,
            totalPoints: 0,
            availablePoints: 0,
            lifetimePointsEarned: 0,
            pointsHistory: [],
            badges: [],
            currentTier: 'Bronze',
            isActive: true,
          })),
        );
      }
      await orders.collection.insertMany(
        ids.flatMap(customerId =>
          [1, 2].map(() => ({
            orderNumber: `BULK-${new Types.ObjectId().toHexString()}`,
            pickupDetails: { qrCode: `QR-${new Types.ObjectId().toHexString()}` },
            customerId,
            merchantId: new Types.ObjectId(),
            establishmentId: new Types.ObjectId(),
            items: [{ offerId: new Types.ObjectId(), quantity: 1 }],
            status: OrderStatus.PICKED_UP,
            isDeleted: false,
            createdAt: new Date(),
          })),
        ),
      );
      return ids;
    };

    const referFriends = async (
      referrer: Types.ObjectId,
      friends: Types.ObjectId[],
    ): Promise<void> => {
      await accounts.updateOne(
        { userId: referrer },
        {
          $push: {
            friendReferrals: {
              $each: friends.map(friendUserId => ({
                friendUserId,
                referredAt: daysAgo(1),
                expiresAt: new Date(Date.now() + 29 * DAY),
                friendBagCount: 0,
                status: FriendReferralStatus.PENDING,
                qualifiesOn: ReferralQualifier.FIRST_ORDERS,
                pointsAwarded: 0,
              })),
            },
          },
        },
      );
    };

    // A met referral the payment refuses (its referrer suspended, its friend
    // with no points account) stays PENDING and is read again every night. A
    // full batch of those, read first, must not keep a payable one waiting.
    it.each([
      ['their referrer is suspended', true, true],
      ['their friend has no points account', false, false],
    ] as const)(
      'a full batch of met friend referrals that cannot pay because %s does not keep a payable one waiting',
      async (_reason, friendsHaveAccounts, suspendReferrer) => {
        const stuck = await aReferrer();
        if (suspendReferrer) {
          await users.updateOne({ _id: stuck.id }, { $set: { status: UserStatus.SUSPENDED } });
        }
        await referFriends(stuck.id, await confirmedBuyers(SETTLEMENT_BATCH, friendsHaveAccounts));
        const payable = await aReferrer();
        const [friend] = await confirmedBuyers(1, true);
        if (!friend) {
          throw new Error('no friend created');
        }
        await referFriends(payable.id, [friend]);

        await settlement.runSettlement();

        expect(await pointsOf(payable.id)).toBe(50);
        expect(await pointsOf(friend)).toBe(50);
        expect(await pointsOf(stuck.id)).toBe(0);
        const stillWaiting = (await accountOf(stuck.id))?.friendReferrals.filter(
          r => r.status === FriendReferralStatus.PENDING,
        );
        expect(stillWaiting).toHaveLength(SETTLEMENT_BATCH);
      },
      120_000,
    );

    it('a full batch of met shop referrals whose referrer is suspended does not keep a payable one waiting', async () => {
      const suspended = await aReferrer();
      await users.updateOne({ _id: suspended.id }, { $set: { status: UserStatus.SUSPENDED } });
      const owners = Array.from({ length: SETTLEMENT_BATCH }, () => new Types.ObjectId());
      await orders.collection.insertMany(
        owners.flatMap(merchantId =>
          [1, 2, 3, 4, 5].map(() => ({
            orderNumber: `BULK-${new Types.ObjectId().toHexString()}`,
            pickupDetails: { qrCode: `QR-${new Types.ObjectId().toHexString()}` },
            customerId: new Types.ObjectId(),
            merchantId,
            establishmentId: new Types.ObjectId(),
            items: [{ offerId: new Types.ObjectId(), quantity: 1 }],
            status: OrderStatus.PICKED_UP,
            isDeleted: false,
            createdAt: new Date(),
          })),
        ),
      );
      await accounts.updateOne(
        { userId: suspended.id },
        {
          $push: {
            businessReferrals: {
              $each: owners.map(businessUserId => ({
                businessUserId,
                referredAt: daysAgo(2),
                windowStartsAt: daysAgo(1),
                expiresAt: new Date(Date.now() + 29 * DAY),
                businessOrderCount: 0,
                status: BusinessReferralStatus.PENDING,
                qualifiesOn: ReferralQualifier.FIRST_SALES,
                pointsAwarded: 0,
              })),
            },
          },
        },
      );
      const payable = await aReferrer();
      const { merchant, shop } = await anApprovedMerchantOf(payable);
      for (let i = 0; i < 5; i += 1) {
        await anOrder({ customer: new Types.ObjectId(), merchant, shop });
      }

      await settlement.runSettlement();

      expect(await pointsOf(payable.id)).toBe(50);
      expect(await pointsOf(suspended.id)).toBe(0);
    }, 120_000);
  });

  it('order.completed, the status event and the approval reach the payout under their shared names', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        EventBusService,
        ReferralEventsListener,
        { provide: ReferralSettlementService, useValue: settlement },
      ],
    }).compile();
    await moduleRef.init();
    const byOrder = await aReferrer();
    const buyer = await aFriendOf(byOrder);
    await anOrder({ customer: buyer });
    const lastOrder = await anOrder({ customer: buyer });

    const byStatus = await aReferrer();
    const unconfirmed = await aUser();
    await registered(unconfirmed, byStatus.code);
    await gamification.createLoyaltyAccountForNewUser(unconfirmed.toString());
    await anOrder({ customer: unconfirmed });
    await anOrder({ customer: unconfirmed });
    await users.updateOne(
      { _id: unconfirmed },
      { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
    );

    const byApproval = await aReferrer();
    const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
    const shop = await aShop(merchant, EstablishmentStatus.PENDING);
    await registered(merchant, byApproval.code, 'merchant');
    await shops.updateOne({ _id: shop }, { $set: { status: EstablishmentStatus.ACTIVE } });

    try {
      const bus = moduleRef.get(EventBusService);
      await bus.emit(ORDER_COMPLETED_EVENT, await completedEvent(lastOrder));
      await bus.emit(USER_STATUS_WRITTEN_EVENT, new UserStatusWrittenEvent(unconfirmed.toString()));
      await bus.emit(
        'admin.establishment.approved',
        new AdminEstablishmentApprovedEvent(
          shop.toString(),
          new Types.ObjectId().toString(),
          'admin@test.local',
          'Shop',
          merchant.toString(),
        ),
      );

      const deadline = Date.now() + 5000;
      const done = async () =>
        (await pointsOf(byOrder.id)) > 0 &&
        (await pointsOf(byStatus.id)) > 0 &&
        (await shopReferral(byApproval.id))?.windowStartsAt instanceof Date;
      while (!(await done()) && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(ORDER_COMPLETED_EVENT).toBe('order.completed');
      expect(await pointsOf(byOrder.id)).toBe(50);
      expect(await pointsOf(byStatus.id)).toBe(50);
      expect((await shopReferral(byApproval.id))?.windowStartsAt).toBeInstanceOf(Date);
    } finally {
      await moduleRef.close();
    }
  });
});
