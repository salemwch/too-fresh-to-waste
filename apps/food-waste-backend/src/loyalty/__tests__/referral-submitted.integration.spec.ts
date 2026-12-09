/**
 * A referral code named after registration (`user.referral-submitted`, sent
 * when a Google merchant sign-up takes over an existing pending account),
 * against a real MongoDB replica set.
 *
 * The listener runs the same referral processing as `user.registered`: the
 * referrer's code is looked up, the referred identity recorded, the business
 * referral added. Every read and write here is real; only the logger is
 * silenced.
 *
 * Requires the local stack:
 *   docker compose up -d mongodb mongo-init
 *   pnpm --filter @foodwaste/backend test:db:local <this file>
 */

import { EventEmitterModule } from '@nestjs/event-emitter';
import { Test } from '@nestjs/testing';
import mongoose, { Connection, Model, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { USER_REFERRAL_SUBMITTED_EVENT, UserReferralSubmittedEvent } from '../../common/events';
import { EventBusService } from '../../common/services/event-bus/event-bus.service';
import { UserEventsListener } from '../listeners/user-events.listener';
import {
  BusinessReferralStatus,
  LoyaltyAccountSchema,
  type LoyaltyAccountDocument,
} from '../schemas/loyalty-account.schema';
import {
  ReferredIdentitySchema,
  type ReferredIdentityDocument,
} from '../schemas/referred-identity.schema';
import { GamificationService } from '../services/gamification.service';
import { ReferralSettlementService } from '../services/referral-settlement.service';

const MONGO_URI = requireMongoTestUri();

describe('user.referral-submitted - against a real MongoDB replica set', () => {
  let connection: Connection;
  let accounts: Model<LoyaltyAccountDocument>;
  let identities: Model<ReferredIdentityDocument>;
  let listener: UserEventsListener;
  let gamification: GamificationService;
  const settlement = {
    settleFriendReferral: jest.fn().mockResolvedValue(false),
    settleBusinessReferral: jest.fn().mockResolvedValue(false),
  } as unknown as ReferralSettlementService;

  const referrerWithCode = async (referralCode: string): Promise<Types.ObjectId> => {
    const userId = new Types.ObjectId();
    await accounts.collection.insertOne({
      userId,
      referralCode,
      points: 0,
      referralCount: 0,
      friendReferrals: [],
      businessReferrals: [],
    } as never);
    return userId;
  };

  const accountOf = async (userId: Types.ObjectId) => {
    const doc = await accounts.findOne({ userId }).lean();
    return doc;
  };

  const submitted = (merchantId: Types.ObjectId, code: string, email = 'amel@example.com') =>
    new UserReferralSubmittedEvent(merchantId.toHexString(), email, 'merchant', code);

  beforeAll(async () => {
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `referral_submitted_${Date.now()}`,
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
    await identities.syncIndexes();
  }, 60_000);

  beforeEach(async () => {
    await accounts.deleteMany({});
    await identities.deleteMany({});
    gamification = Object.create(GamificationService.prototype) as GamificationService;
    Object.assign(gamification, {
      loyaltyModel: accounts,
      referredIdentityModel: identities,
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    });
    // Paying is not under test here (referral-signup-payout.integration.spec.ts).
    listener = new UserEventsListener(gamification, settlement);
  });

  afterAll(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  it('adds one pending business referral to the referrer and records the identity', async () => {
    const referrer = await referrerWithCode('AMEL-2026');
    const merchant = new Types.ObjectId();

    await listener.handleReferralSubmitted(submitted(merchant, 'amel-2026'));

    const account = await accountOf(referrer);
    expect(account?.referralCount).toBe(1);
    expect(account?.businessReferrals).toHaveLength(1);
    expect(account?.businessReferrals[0]).toMatchObject({
      businessUserId: merchant,
      status: BusinessReferralStatus.PENDING,
      pointsAwarded: 0,
    });
    expect(await identities.countDocuments({ email: 'amel@example.com' })).toBe(1);
  });

  it('delivered twice: the referrer is counted once', async () => {
    const referrer = await referrerWithCode('AMEL-2026');
    const merchant = new Types.ObjectId();

    await listener.handleReferralSubmitted(submitted(merchant, 'AMEL-2026'));
    await listener.handleReferralSubmitted(submitted(merchant, 'AMEL-2026'));

    const account = await accountOf(referrer);
    expect(account?.referralCount).toBe(1);
    expect(account?.businessReferrals).toHaveLength(1);
    expect(await identities.countDocuments({})).toBe(1);
  });

  it('an identity another referrer already counted: nothing is added', async () => {
    const first = await referrerWithCode('FIRST-1');
    const second = await referrerWithCode('SECOND-2');
    const merchant = new Types.ObjectId();

    await listener.handleReferralSubmitted(submitted(merchant, 'FIRST-1'));
    await listener.handleReferralSubmitted(submitted(merchant, 'SECOND-2'));

    expect((await accountOf(first))?.businessReferrals).toHaveLength(1);
    const other = await accountOf(second);
    expect(other?.referralCount).toBe(0);
    expect(other?.businessReferrals).toHaveLength(0);
  });

  it('an unknown code: nothing is written', async () => {
    const referrer = await referrerWithCode('AMEL-2026');

    await listener.handleReferralSubmitted(submitted(new Types.ObjectId(), 'NOBODY-1'));

    expect((await accountOf(referrer))?.businessReferrals).toHaveLength(0);
    expect(await identities.countDocuments({})).toBe(0);
  });

  it('the referrer naming their own code: nothing is written', async () => {
    const referrer = await referrerWithCode('AMEL-2026');

    await listener.handleReferralSubmitted(submitted(referrer, 'AMEL-2026'));

    expect((await accountOf(referrer))?.businessReferrals).toHaveLength(0);
    expect(await identities.countDocuments({})).toBe(0);
  });

  it('sent through the event bus under its shared name, the registered listener pays the referral', async () => {
    // The real emitter and the real @OnEvent wiring: a name that differs
    // between the emit and the listener, or a lost decorator, pays nobody.
    const moduleRef = await Test.createTestingModule({
      imports: [EventEmitterModule.forRoot()],
      providers: [
        EventBusService,
        UserEventsListener,
        { provide: GamificationService, useValue: gamification },
        { provide: ReferralSettlementService, useValue: settlement },
      ],
    }).compile();
    await moduleRef.init();
    const referrer = await referrerWithCode('AMEL-2026');
    const merchant = new Types.ObjectId();

    try {
      await moduleRef
        .get(EventBusService)
        .emit(USER_REFERRAL_SUBMITTED_EVENT, submitted(merchant, 'AMEL-2026'));

      // The listener runs asynchronously: wait for its write, at most five seconds.
      const deadline = Date.now() + 5000;
      let referrals = 0;
      while (referrals === 0 && Date.now() < deadline) {
        await new Promise(resolve => setTimeout(resolve, 25));
        referrals = (await accountOf(referrer))?.businessReferrals.length ?? 0;
      }
      expect(referrals).toBe(1);
      expect(USER_REFERRAL_SUBMITTED_EVENT).toBe('user.referral-submitted');
    } finally {
      await moduleRef.close();
    }
  });
});
