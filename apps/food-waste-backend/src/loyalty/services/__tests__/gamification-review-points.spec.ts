/**
 * `GamificationService.awardReviewPoints`: review points are currency (they
 * buy discounts), so "paid once, with the review" is a money property.
 *
 * Since 2026-10-25 the award runs inside the review's own transaction
 * (`ReviewsService.create`), so the review and its points commit together or
 * not at all. These tests pin the shape of the database calls that makes that
 * true: every write joins the caller's session, the once-per-order guard sits
 * in the filters (MongoDB evaluates it under the document write lock), and
 * nothing outside MongoDB runs before the commit. The behaviour itself, over
 * a real replica set, is in reviews/__tests__/review-create-structured and
 * review-moderators, and loyalty/__tests__/order-once.
 */

import { getModelToken } from '@nestjs/mongoose';
import { Test } from '@nestjs/testing';
import { Types } from 'mongoose';

import { LOYALTY_REVIEWED_ORDER_IDS_MAX } from '../../../common/constants/document-limits.constant';
import { CronLockService } from '../../../common/services/cron-lock.service';
import { User } from '../../../users/schemas/user.schema';
import { VotingCycle } from '../../../voting/schemas/voting-cycle.schema';
import { LoyaltyService } from '../../loyalty.service';
import { LoyaltyAccount } from '../../schemas/loyalty-account.schema';
import { ReferredIdentity } from '../../schemas/referred-identity.schema';
import { GAMIFICATION_CONSTANTS, GamificationService } from '../gamification.service';

import type { TestingModule } from '@nestjs/testing';
import type { ClientSession } from 'mongoose';

describe('GamificationService.awardReviewPoints', () => {
  let service: GamificationService;

  const userId = new Types.ObjectId().toHexString();
  const orderId = new Types.ObjectId().toHexString();
  const session = { id: 'the-review-transaction' } as unknown as ClientSession;
  const creditedAccount = { _id: new Types.ObjectId(), totalPoints: 40 };

  const loyaltyModel = { updateOne: jest.fn() };
  const loyaltyService = {
    creditPointsInTransaction: jest.fn(),
    afterPointsCredited: jest.fn(),
  };

  /** The `updateOne` calls: [0] opens the account if missing, [1] is the ledger. */
  const openCall = () =>
    loyaltyModel.updateOne.mock.calls[0] as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];
  const ledgerCall = () =>
    loyaltyModel.updateOne.mock.calls[1] as [
      Record<string, unknown>,
      Record<string, unknown>,
      Record<string, unknown>,
    ];

  beforeEach(async () => {
    jest.clearAllMocks();
    loyaltyModel.updateOne.mockResolvedValue({ matchedCount: 1, modifiedCount: 1 });
    // Default: the points are credited (no review row for this order yet).
    loyaltyService.creditPointsInTransaction.mockResolvedValue(creditedAccount);
    loyaltyService.afterPointsCredited.mockResolvedValue(undefined);

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        GamificationService,
        { provide: getModelToken(LoyaltyAccount.name), useValue: loyaltyModel },
        { provide: getModelToken(ReferredIdentity.name), useValue: {} },
        { provide: getModelToken(User.name), useValue: {} },
        { provide: getModelToken(VotingCycle.name), useValue: {} },
        { provide: LoyaltyService, useValue: loyaltyService },
        { provide: CronLockService, useValue: { runExclusive: jest.fn() } },
      ],
    }).compile();

    service = module.get(GamificationService);
  });

  describe('every write joins the review transaction', () => {
    it('opens the account, credits the points and records the ledger in the caller session', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      expect(openCall()[2]).toMatchObject({ session });
      expect(loyaltyService.creditPointsInTransaction).toHaveBeenCalledWith(
        userId,
        {
          amount: GAMIFICATION_CONSTANTS.REVIEW_POINTS,
          reason: 'Review submitted for order',
          orderId,
          bypassMultiplier: true,
        },
        { code: 'REVIEW_SUBMITTED' },
        session,
      );
      expect(ledgerCall()[2]).toEqual({ session });
    });

    it('opens an account only when there is none: an upsert that sets fields on insert only', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      const [filter, update, options] = openCall();
      expect(filter).toEqual({ userId: expect.any(Types.ObjectId) });
      expect(Object.keys(update)).toEqual(['$setOnInsert']);
      expect(update['$setOnInsert']).toMatchObject({ totalPoints: 0, availablePoints: 0 });
      expect(options).toMatchObject({ upsert: true });
    });

    it('runs nothing outside MongoDB: the leaderboard waits for the commit', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      expect(loyaltyService.afterPointsCredited).not.toHaveBeenCalled();
    });

    it('afterReviewPointsCommitted hands the credited account to the after-commit step', async () => {
      const result = await service.awardReviewPoints(userId, orderId, session);
      expect(result.account).toBe(creditedAccount);

      await service.afterReviewPointsCommitted(userId, orderId, creditedAccount as never);

      expect(loyaltyService.afterPointsCredited).toHaveBeenCalledWith(userId, creditedAccount);
    });

    it('a failed credit is thrown, so the transaction (and the review) rolls back', async () => {
      loyaltyService.creditPointsInTransaction.mockRejectedValue(new Error('write refused'));

      await expect(service.awardReviewPoints(userId, orderId, session)).rejects.toThrow(
        'write refused',
      );
      expect(loyaltyModel.updateOne).toHaveBeenCalledTimes(1); // the open, not the ledger
    });
  });

  describe('paid once per order', () => {
    it('pays a reviewed order with no text at all: there is no word minimum', async () => {
      const result = await service.awardReviewPoints(userId, orderId, session);

      expect(result).toEqual({
        awarded: true,
        pointsAwarded: GAMIFICATION_CONSTANTS.REVIEW_POINTS,
        account: creditedAccount,
      });
    });

    it('a credit refused as already paid writes no ledger and reports nothing awarded', async () => {
      // `pointsHistory` already holds a review row for this order (a review
      // written again after a deletion): the credit's filter matched nothing.
      loyaltyService.creditPointsInTransaction.mockResolvedValue(null);

      const result = await service.awardReviewPoints(userId, orderId, session);

      expect(result).toEqual({ awarded: false, pointsAwarded: 0 });
      expect(loyaltyModel.updateOne).toHaveBeenCalledTimes(1); // the open, not the ledger
    });

    it('credits before the ledger: the uncapped history is the once-per-order guard', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      const [creditedAt] = loyaltyService.creditPointsInTransaction.mock.invocationCallOrder;
      const ledgerAt = loyaltyModel.updateOne.mock.invocationCallOrder[1];
      expect(creditedAt).toBeDefined();
      expect(ledgerAt).toBeDefined();
      expect(Number(creditedAt)).toBeLessThan(Number(ledgerAt));
    });
  });

  describe('the ledger update', () => {
    it('puts the duplicate check in the filter, not in application code', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      const [filter] = ledgerCall();
      expect(filter).toEqual({
        userId: expect.any(Types.ObjectId),
        'reviewTracking.reviewedOrderIds': { $ne: expect.any(Types.ObjectId) },
      });
      expect(
        (filter['reviewTracking.reviewedOrderIds'] as { $ne: Types.ObjectId }).$ne.toHexString(),
      ).toBe(orderId);
    });

    it('claims and increments in one update, with $inc rather than a computed total', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      const [, update] = ledgerCall();
      expect(update).not.toHaveProperty('$set');
      expect(update['$inc']).toEqual({
        'reviewTracking.totalReviewsCount': 1,
        'reviewTracking.totalReviewPoints': GAMIFICATION_CONSTANTS.REVIEW_POINTS,
      });
    });

    it('bounds the ledger with $slice and stores the order id as an ObjectId', async () => {
      await service.awardReviewPoints(userId, orderId, session);

      const [, update] = ledgerCall();
      const push = (update['$push'] as Record<string, { $each: unknown[]; $slice: number }>)[
        'reviewTracking.reviewedOrderIds'
      ];
      expect(push?.$slice).toBe(-LOYALTY_REVIEWED_ORDER_IDS_MAX);
      const [pushed] = push?.$each ?? [];
      expect(pushed).toBeInstanceOf(Types.ObjectId);
      expect((pushed as Types.ObjectId).toHexString()).toBe(orderId);
    });
  });
});
