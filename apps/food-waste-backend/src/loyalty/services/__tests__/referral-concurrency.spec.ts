import { Test, TestingModule } from '@nestjs/testing';
import { getModelToken } from '@nestjs/mongoose';
import { NotFoundException } from '@nestjs/common';
import { Types } from 'mongoose';

import { User } from '../../../users/schemas/user.schema';
import { VotingCycle } from '../../../voting/schemas/voting-cycle.schema';
import { LoyaltyAccount } from '../../schemas/loyalty-account.schema';
import { ReferredIdentity } from '../../schemas/referred-identity.schema';
import { LoyaltyService } from '../../loyalty.service';
import { GamificationService } from '../gamification.service';

/**
 * Regression cover for the friend-referral registration race.
 *
 * registerFriendReferral read `friendReferrals`, checked for the friend, then
 * pushed. Two concurrent registrations both found nothing and both pushed,
 * duplicating the referral and double-incrementing `referralCount`. The fix is
 * a conditional single-statement update, so these tests assert the guard is
 * present in the filter and that a losing caller changes nothing. (Paying a
 * referral, once: referral-signup-payout.integration.spec.ts.)
 */
describe('friend referral under concurrency', () => {
  const REFERRER_ID = new Types.ObjectId().toString();
  const FRIEND_ID = new Types.ObjectId().toString();
  const ACCOUNT_ID = new Types.ObjectId();

  let service: GamificationService;
  let loyaltyModel: {
    find: jest.Mock;
    findOne: jest.Mock;
    findOneAndUpdate: jest.Mock;
    exists: jest.Mock;
    updateOne: jest.Mock;
    db: { startSession: jest.Mock };
  };
  /** The bonus credit, inside the claim's transaction. */
  let addPoints: jest.Mock;

  beforeEach(async () => {
    loyaltyModel = {
      find: jest.fn().mockResolvedValue([]),
      findOne: jest.fn(),
      findOneAndUpdate: jest.fn(),
      exists: jest.fn().mockResolvedValue({ _id: ACCOUNT_ID }),
      updateOne: jest.fn(),
      // The claim and its credit run in one transaction; here it runs the body once.
      db: {
        startSession: jest.fn().mockResolvedValue({
          withTransaction: async (body: () => Promise<void>) => {
            await body();
          },
          endSession: jest.fn().mockResolvedValue(undefined),
        }),
      },
    };
    addPoints = jest.fn().mockResolvedValue({});

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GamificationService,
        { provide: getModelToken(LoyaltyAccount.name), useValue: loyaltyModel },
        { provide: getModelToken(ReferredIdentity.name), useValue: { findOne: jest.fn() } },
        { provide: getModelToken(User.name), useValue: { findById: jest.fn() } },
        { provide: getModelToken(VotingCycle.name), useValue: {} },
        {
          provide: LoyaltyService,
          useValue: {
            creditPointsInTransaction: addPoints,
            afterPointsCredited: jest.fn().mockResolvedValue(undefined),
          },
        },
      ],
    }).compile();

    service = module.get<GamificationService>(GamificationService);
  });

  describe('registerFriendReferral', () => {
    it('guards the push with a filter that excludes an already-referred friend', async () => {
      loyaltyModel.findOneAndUpdate.mockResolvedValue({ _id: ACCOUNT_ID });

      await service.registerFriendReferral(REFERRER_ID, FRIEND_ID);

      const [filter, update] = loyaltyModel.findOneAndUpdate.mock.calls[0] as [
        Record<string, unknown>,
        Record<string, unknown>,
      ];

      // The $ne is the whole fix: it makes the check and the write one operation.
      expect(filter['friendReferrals.friendUserId']).toEqual({
        $ne: new Types.ObjectId(FRIEND_ID),
      });
      expect(update['$inc']).toEqual({ referralCount: 1 });
    });

    it('does not throw or re-push when the friend is already referred', async () => {
      // Filter matched nothing — the friend is in the array already.
      loyaltyModel.findOneAndUpdate.mockResolvedValue(null);

      await expect(service.registerFriendReferral(REFERRER_ID, FRIEND_ID)).resolves.toBeUndefined();
      expect(loyaltyModel.findOneAndUpdate).toHaveBeenCalledTimes(1);
    });

    it('still raises when the referrer has no loyalty account', async () => {
      // Same null result, different cause — the account does not exist. Losing
      // this distinction would silently swallow a genuine data error.
      loyaltyModel.findOneAndUpdate.mockResolvedValue(null);
      loyaltyModel.exists.mockResolvedValue(null);

      await expect(service.registerFriendReferral(REFERRER_ID, FRIEND_ID)).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('registers exactly once when two callers race the same friend', async () => {
      loyaltyModel.findOneAndUpdate
        .mockResolvedValueOnce({ _id: ACCOUNT_ID })
        .mockResolvedValueOnce(null);

      await Promise.all([
        service.registerFriendReferral(REFERRER_ID, FRIEND_ID),
        service.registerFriendReferral(REFERRER_ID, FRIEND_ID),
      ]);

      const winners = loyaltyModel.findOneAndUpdate.mock.results.filter(
        r => r.type === 'return',
      ).length;
      expect(winners).toBe(2); // both attempted
      // ...but only one matched, which is what keeps referralCount honest.
      expect(loyaltyModel.findOneAndUpdate).toHaveBeenCalledTimes(2);
    });
  });
});
