/**
 * Referrals pay when the person invited joins (owner, 2026-12-08;
 * `.claude/work/referral-points-on-signup.md`), against a real MongoDB replica
 * set: real loyalty accounts, users and shops, the real registration listener,
 * payout service and transaction. Only the leaderboard cache is absent (no
 * account here consents to the leaderboard).
 *
 * - A friend: once their account is confirmed and ACTIVE, the referrer and
 *   the friend each get 50 points. From the status event, from registration
 *   when already confirmed (Google), or from the daily sweep. Once.
 * - A shop: once an admin approves it (the owner has an ACTIVE shop), the
 *   referrer gets 50. Merchants get none.
 * - A referral stored before the change (no `qualifiesOn`) is never paid; the
 *   sweep expires it.
 *
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local src/loyalty/__tests__/referral-signup-payout
 */

import { PointReasonCode } from '@foodwaste/shared';
import { Logger } from '@nestjs/common';
import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { AdminEstablishmentApprovedEvent, UserRegisteredEvent } from '../../common/events';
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
import type { OrderDocument } from '../../orders/schemas/order.schema';
import { UserSchema, UserStatus, type UserDocument } from '../../users/schemas/user.schema';
import {
  VotingCycleSchema,
  type VotingCycleDocument,
} from '../../voting/schemas/voting-cycle.schema';
import { ReferralEventsListener } from '../listeners/referral-events.listener';
import { UserEventsListener } from '../listeners/user-events.listener';
import { REFERRAL_POINTS } from '../constants/referral-points';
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

describe('referrals pay when the invited person joins (real MongoDB)', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let identities: Model<ReferredIdentityDocument>;
  let users: Model<UserDocument>;
  let shops: Model<EstablishmentDocument>;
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

  const confirm = async (userId: Types.ObjectId): Promise<void> => {
    await users.updateOne(
      { _id: userId },
      { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
    );
    await referralEvents.onStatusWritten(new UserStatusWrittenEvent(userId.toString()));
  };

  const aShop = async (ownerId: Types.ObjectId, status: EstablishmentStatus) => {
    const _id = new Types.ObjectId();
    await shops.collection.insertOne({
      _id,
      ownerId,
      name: `Shop ${seq}`,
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
    const seasons = connection.model(
      'VotingCycle',
      VotingCycleSchema,
    ) as unknown as Model<VotingCycleDocument>;
    for (const model of [accounts, identities, users, shops, seasons] as Model<unknown>[]) {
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
    settlement = new ReferralSettlementService(accounts, users, shops, loyalty, cronLock);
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

  describe('a friend', () => {
    it('signs up: nothing is paid yet, the referral waits for the confirmation', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();

      await registered(friend, referrer.code);

      const account = await accountOf(referrer.id);
      expect(account?.friendReferrals).toHaveLength(1);
      expect(account?.friendReferrals[0]).toMatchObject({
        friendUserId: friend,
        status: FriendReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.EMAIL_VERIFIED,
      });
      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
    });

    it('confirms the email: the referrer and the friend each get 50, no purchase', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);

      await confirm(friend);

      expect(REFERRAL_POINTS.friendReferrer).toBe(50);
      expect(REFERRAL_POINTS.friendJoiner).toBe(50);
      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.FRIEND_JOINED]);
      expect(await codesOf(friend)).toEqual([PointReasonCode.JOINED_WITH_INVITE]);
      const account = await accountOf(referrer.id);
      expect(account?.friendReferrals[0]?.status).toBe(FriendReferralStatus.COMPLETED);
      expect(account?.friendReferrals[0]?.pointsAwarded).toBe(50);
      expect(account?.friendReferralsCompleted).toBe(1);
    });

    it('signs up with Google (already confirmed): paid at sign-up', async () => {
      const referrer = await aReferrer();
      const friend = await aUser({
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
        authProvider: 'google',
      });

      await registered(friend, referrer.code);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('the status event again, the sweep, and five calls at once: paid once', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
      );

      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const paid = await settlement.settleFriendReferral(friend.toString());
          return paid;
        }),
      );
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
      expect((await accountOf(referrer.id))?.friendReferralsCompleted).toBe(1);
    });

    it.each([UserStatus.SUSPENDED, UserStatus.BLOCKED, UserStatus.DELETED])(
      'a confirmed but %s friend: nothing is paid, the referral keeps waiting',
      async status => {
        const referrer = await aReferrer();
        const friend = await aUser();
        await registered(friend, referrer.code);

        await users.updateOne({ _id: friend }, { $set: { isEmailVerified: true, status } });
        await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
        await settlement.runSettlement();

        expect(await pointsOf(referrer.id)).toBe(0);
        expect(await pointsOf(friend)).toBe(0);
        expect((await accountOf(referrer.id))?.friendReferrals[0]?.status).toBe(
          FriendReferralStatus.PENDING,
        );
      },
    );

    it('a suspended friend made ACTIVE again is paid then', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.SUSPENDED } },
      );
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));

      await confirm(friend);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('a referrer who is suspended is not paid, nor the friend; both are paid once the referrer is ACTIVE', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await users.updateOne({ _id: referrer.id }, { $set: { status: UserStatus.SUSPENDED } });

      await confirm(friend);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);

      await users.updateOne({ _id: referrer.id }, { $set: { status: UserStatus.ACTIVE } });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('ACTIVE but not confirmed (a stored inconsistency): nothing is paid', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);

      await users.updateOne({ _id: friend }, { $set: { status: UserStatus.ACTIVE } });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a confirmation the event missed is paid by the daily sweep', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
      );

      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('the friend has no points account yet: nothing moves, and it pays once the account exists', async () => {
      const referrer = await aReferrer();
      const friend = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
      await accounts.updateOne(
        { userId: referrer.id },
        {
          $push: {
            friendReferrals: {
              friendUserId: friend,
              referredAt: new Date(),
              friendBagCount: 0,
              status: FriendReferralStatus.PENDING,
              qualifiesOn: ReferralQualifier.EMAIL_VERIFIED,
              pointsAwarded: 0,
            },
          },
        },
      );

      expect(await settlement.settleFriendReferral(friend.toString())).toBe(false);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await accountOf(referrer.id))?.friendReferrals[0]?.status).toBe(
        FriendReferralStatus.PENDING,
      );

      await gamification.createLoyaltyAccountForNewUser(friend.toString());
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(friend)).toBe(50);
    });

    it('a referral stored under the old rule is never paid: the sweep expires it', async () => {
      const referrer = await aReferrer();
      const friend = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
      await gamification.createLoyaltyAccountForNewUser(friend.toString());
      await accounts.updateOne(
        { userId: referrer.id },
        {
          $push: {
            friendReferrals: {
              friendUserId: friend,
              referredAt: new Date(),
              expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
              friendBagCount: 1,
              status: FriendReferralStatus.PENDING,
              pointsAwarded: 0,
            },
          },
        },
      );

      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
      expect((await accountOf(referrer.id))?.friendReferrals[0]?.status).toBe(
        FriendReferralStatus.EXPIRED,
      );
    });
  });

  describe('every other path', () => {
    it('an anonymised friend, confirmed: nothing is paid', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);

      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.ANONYMIZED } },
      );
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent(friend.toString()));
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(0);
    });

    it.each([UserStatus.PENDING, UserStatus.BLOCKED, UserStatus.DELETED, UserStatus.ANONYMIZED])(
      'a %s referrer is not paid, nor the friend, by the event or the daily run',
      async status => {
        const referrer = await aReferrer();
        const friend = await aUser();
        await registered(friend, referrer.code);
        await users.updateOne({ _id: referrer.id }, { $set: { status } });

        await confirm(friend);
        await settlement.runSettlement();

        expect(await pointsOf(referrer.id)).toBe(0);
        expect(await pointsOf(friend)).toBe(0);
        expect((await accountOf(referrer.id))?.friendReferrals[0]?.status).toBe(
          FriendReferralStatus.PENDING,
        );
      },
    );

    it('a payment that fails part way pays nobody, keeps the referral waiting, and the next try pays once', async () => {
      const referrer = await aReferrer();
      const friend = await aUser();
      await registered(friend, referrer.code);
      await users.updateOne(
        { _id: friend },
        { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
      );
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
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.FRIEND_JOINED]);
    });

    it('a shop payment that fails pays nothing and keeps the referral waiting; the next try pays once', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');
      jest
        .spyOn(LoyaltyService.prototype, 'creditPointsInTransaction')
        .mockRejectedValueOnce(new Error('ledger unavailable'));

      // The approval event logs the failure instead of throwing at the admin.
      await approved(shop, merchant);
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await accountOf(referrer.id))?.businessReferrals[0]?.status).toBe(
        BusinessReferralStatus.PENDING,
      );

      await settlement.runSettlement();
      await approved(shop, merchant);

      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.SHOP_JOINED]);
    });

    it('a malformed id, or a user nobody invited: nothing is paid and nothing is written', async () => {
      const referrer = await aReferrer();
      const stranger = await aUser({ status: UserStatus.ACTIVE, isEmailVerified: true });
      const before = await accountOf(referrer.id);

      expect(await settlement.settleFriendReferral('not-an-id')).toBe(false);
      expect(await settlement.settleBusinessReferral('not-an-id')).toBe(false);
      expect(await settlement.settleFriendReferral(stranger.toString())).toBe(false);
      expect(await settlement.settleBusinessReferral(stranger.toString())).toBe(false);
      await referralEvents.onStatusWritten(new UserStatusWrittenEvent('not-an-id'));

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
      await settlement.runSettlement();

      expect(await pointsOf(first.id)).toBe(50);
      expect(await pointsOf(second.id)).toBe(0);
      expect(await pointsOf(friend)).toBe(50);
      expect((await accountOf(second.id))?.friendReferrals ?? []).toHaveLength(0);
    });

    it('an inactive shop pays nothing', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await aShop(merchant, EstablishmentStatus.INACTIVE);

      await registered(merchant, referrer.code, 'merchant');
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a second shop of the same merchant approved later pays nothing more; the paid shop is recorded', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const firstShop = await aShop(merchant, EstablishmentStatus.PENDING);
      const secondShop = await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');

      await approved(firstShop, merchant);
      await approved(secondShop, merchant);
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      const referral = (await accountOf(referrer.id))?.businessReferrals[0];
      expect(referral?.establishmentId).toEqual(firstShop);
      expect(referral?.pointsAwarded).toBe(50);
    });

    it('in the daily run, one referral that throws does not stop the others; the next run pays it', async () => {
      const referrer = await aReferrer();
      const failing = await aUser();
      const fine = await aUser();
      await registered(failing, referrer.code);
      await registered(fine, referrer.code);
      for (const friend of [failing, fine]) {
        await users.updateOne(
          { _id: friend },
          { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
        );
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

    it('the loyalty screen counts what will pay: pending under the new rule, completed, never an old-rule one', async () => {
      const referrer = await aReferrer();
      const waitingFriend = await aUser();
      const paidFriend = await aUser();
      const waitingMerchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await registered(waitingFriend, referrer.code);
      await registered(paidFriend, referrer.code);
      await registered(waitingMerchant, referrer.code, 'merchant');
      await confirm(paidFriend);
      await accounts.updateOne(
        { userId: referrer.id },
        {
          $push: {
            friendReferrals: {
              friendUserId: new Types.ObjectId(),
              referredAt: new Date(),
              expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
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
    /** `count` confirmed friends, with a points account or without one. */
    const confirmedFriends = async (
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
                referredAt: new Date(),
                friendBagCount: 0,
                status: FriendReferralStatus.PENDING,
                qualifiesOn: ReferralQualifier.EMAIL_VERIFIED,
                pointsAwarded: 0,
              })),
            },
          },
        },
      );
    };

    // A referral the payment refuses (its referrer suspended, its friend with
    // no points account) stays PENDING and is read again every night. A full
    // batch of those, read first, must not keep a payable referral waiting.
    it.each([
      ['their referrer is suspended', true, true],
      ['their friend has no points account', false, false],
    ] as const)(
      'a full batch of friend referrals that cannot pay because %s does not keep a payable one waiting',
      async (_reason, friendsHaveAccounts, suspendReferrer) => {
        const stuck = await aReferrer();
        if (suspendReferrer) {
          await users.updateOne({ _id: stuck.id }, { $set: { status: UserStatus.SUSPENDED } });
        }
        // Each kind alone fills the batch.
        await referFriends(stuck.id, await confirmedFriends(SETTLEMENT_BATCH, friendsHaveAccounts));
        const payable = await aReferrer();
        const [friend] = await confirmedFriends(1, true);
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
      60_000,
    );

    it('a full batch of shop referrals whose referrer is suspended does not keep a payable one waiting', async () => {
      const suspended = await aReferrer();
      await users.updateOne({ _id: suspended.id }, { $set: { status: UserStatus.SUSPENDED } });
      const owners = Array.from({ length: SETTLEMENT_BATCH }, () => new Types.ObjectId());
      await shops.collection.insertMany(
        owners.map(ownerId => ({
          ownerId,
          name: 'Shop',
          status: EstablishmentStatus.ACTIVE,
          isDeleted: false,
        })),
      );
      await accounts.updateOne(
        { userId: suspended.id },
        {
          $push: {
            businessReferrals: {
              $each: owners.map(businessUserId => ({
                businessUserId,
                referredAt: new Date(),
                businessOrderCount: 0,
                status: BusinessReferralStatus.PENDING,
                qualifiesOn: ReferralQualifier.SHOP_APPROVED,
                pointsAwarded: 0,
              })),
            },
          },
        },
      );
      const payable = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await registered(merchant, payable.code, 'merchant');
      await aShop(merchant, EstablishmentStatus.ACTIVE);

      await settlement.runSettlement();

      expect(await pointsOf(payable.id)).toBe(50);
      expect(await pointsOf(suspended.id)).toBe(0);
    }, 60_000);
  });

  describe('a shop', () => {
    it('signs up: nothing yet; approved by an admin: the referrer gets 50, the merchant none', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({
        role: 'merchant',
        status: UserStatus.ACTIVE,
        isEmailVerified: true,
      });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);

      await registered(merchant, referrer.code, 'merchant');
      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await accountOf(referrer.id))?.businessReferrals[0]).toMatchObject({
        businessUserId: merchant,
        status: BusinessReferralStatus.PENDING,
        qualifiesOn: ReferralQualifier.SHOP_APPROVED,
      });

      await approved(shop, merchant);

      expect(REFERRAL_POINTS.shopReferrer).toBe(50);
      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await codesOf(referrer.id)).toEqual([PointReasonCode.SHOP_JOINED]);
      expect(await accountOf(merchant)).toBeNull();
      const account = await accountOf(referrer.id);
      expect(account?.businessReferrals[0]?.status).toBe(BusinessReferralStatus.COMPLETED);
      expect(account?.businessReferralsCompleted).toBe(1);
    });

    it.each([
      EstablishmentStatus.PENDING,
      EstablishmentStatus.REJECTED,
      EstablishmentStatus.SUSPENDED,
    ])('a %s shop pays nothing, even on the approval event', async status => {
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

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a deleted shop that is still marked ACTIVE pays nothing', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.ACTIVE);
      await shops.updateOne({ _id: shop }, { $set: { isDeleted: true } });

      await registered(merchant, referrer.code, 'merchant');
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
    });

    it('a shop already approved when the code arrives: paid at once', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await aShop(merchant, EstablishmentStatus.ACTIVE);

      await registered(merchant, referrer.code, 'merchant');

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('two approvals, the sweep and parallel calls: paid once', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');

      await approved(shop, merchant);
      await approved(shop, merchant);
      await Promise.all(
        Array.from({ length: 5 }, async () => {
          const paid = await settlement.settleBusinessReferral(merchant.toString());
          return paid;
        }),
      );
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
      expect((await accountOf(referrer.id))?.businessReferralsCompleted).toBe(1);
    });

    it('an approval the event missed is paid by the daily sweep', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      const shop = await aShop(merchant, EstablishmentStatus.PENDING);
      await registered(merchant, referrer.code, 'merchant');

      await shops.updateOne({ _id: shop }, { $set: { status: EstablishmentStatus.ACTIVE } });
      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(50);
    });

    it('a shop referral stored under the old rule is never paid: the sweep expires it', async () => {
      const referrer = await aReferrer();
      const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
      await aShop(merchant, EstablishmentStatus.ACTIVE);
      await accounts.updateOne(
        { userId: referrer.id },
        {
          $push: {
            businessReferrals: {
              businessUserId: merchant,
              referredAt: new Date(),
              expiresAt: new Date(Date.now() + 20 * 24 * 60 * 60 * 1000),
              businessOrderCount: 3,
              status: BusinessReferralStatus.PENDING,
              pointsAwarded: 0,
            },
          },
        },
      );

      await settlement.runSettlement();

      expect(await pointsOf(referrer.id)).toBe(0);
      expect((await accountOf(referrer.id))?.businessReferrals[0]?.status).toBe(
        BusinessReferralStatus.EXPIRED,
      );
    });
  });

  it('the status and approval events reach the payout under their shared names', async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        EventBusService,
        ReferralEventsListener,
        { provide: ReferralSettlementService, useValue: settlement },
      ],
    }).compile();
    await moduleRef.init();
    const referrer = await aReferrer();
    const friend = await aUser();
    await registered(friend, referrer.code);
    const otherReferrer = await aReferrer();
    const merchant = await aUser({ role: 'merchant', status: UserStatus.ACTIVE });
    const shop = await aShop(merchant, EstablishmentStatus.PENDING);
    await registered(merchant, otherReferrer.code, 'merchant');
    await users.updateOne(
      { _id: friend },
      { $set: { isEmailVerified: true, status: UserStatus.ACTIVE } },
    );
    await shops.updateOne({ _id: shop }, { $set: { status: EstablishmentStatus.ACTIVE } });

    try {
      const bus = moduleRef.get(EventBusService);
      await bus.emit(USER_STATUS_WRITTEN_EVENT, new UserStatusWrittenEvent(friend.toString()));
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
      while (
        ((await pointsOf(referrer.id)) === 0 || (await pointsOf(otherReferrer.id)) === 0) &&
        Date.now() < deadline
      ) {
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      expect(await pointsOf(referrer.id)).toBe(50);
      expect(await pointsOf(otherReferrer.id)).toBe(50);
    } finally {
      await moduleRef.close();
    }
  });
});
