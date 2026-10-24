/**
 * The loyalty listener is the only caller that tells the referral and season
 * code when an order completed. Over RabbitMQ the event arrives as JSON and
 * `plainToClass` has no @Type for `completedAt`, so it is still an ISO string
 * here. If the listener dropped the time, every call would silently judge the
 * order by when the message was processed; if it passed the raw string, the
 * date guards would throw and the rest of the handler would be skipped.
 */
import { OrderCompletedEvent } from '../../../common/events';
import type { MonthlyBagGoalService } from '../../../community-goal/community-goal.service';
import type { LeaderboardCacheService } from '../../../leaderboard/leaderboard-cache.service';
import type { VotingService } from '../../../voting/voting.service';
import type { LoyaltyService } from '../../loyalty.service';
import type { GamificationService } from '../../services/gamification.service';
import { OrderEventsListener } from '../order-events.listener';

describe('OrderEventsListener - order completion time', () => {
  const completedAt = new Date('2026-10-12T09:30:00.000Z');

  let gamification: {
    updateFriendBagCount: jest.Mock;
    updatePurchaseStreak: jest.Mock;
    updateBusinessOrderCount: jest.Mock;
    createLoyaltyAccountForNewUser: jest.Mock;
  };
  let voting: { incrementSeasonBagProgress: jest.Mock };
  let listener: OrderEventsListener;

  beforeEach(() => {
    gamification = {
      updateFriendBagCount: jest.fn().mockResolvedValue(undefined),
      updatePurchaseStreak: jest.fn().mockResolvedValue({ completed: false, pointsAwarded: 0 }),
      updateBusinessOrderCount: jest.fn().mockResolvedValue(undefined),
      createLoyaltyAccountForNewUser: jest.fn().mockResolvedValue(undefined),
    };
    voting = { incrementSeasonBagProgress: jest.fn().mockResolvedValue(undefined) };
    listener = new OrderEventsListener(
      { addPoints: jest.fn().mockResolvedValue({}) } as unknown as LoyaltyService,
      gamification as unknown as GamificationService,
      {
        incrementBagCount: jest.fn().mockResolvedValue(undefined),
      } as unknown as MonthlyBagGoalService,
      {
        incrementMerchantScore: jest.fn().mockResolvedValue(undefined),
      } as unknown as LeaderboardCacheService,
      voting as unknown as VotingService,
    );
  });

  const event = () =>
    new OrderCompletedEvent('order-1', 'user-1', 'merchant-1', 'offer-1', 10, completedAt, {
      itemCount: 2,
    });

  /** Every time the four window checks were given. */
  const timesPassed = (): unknown[] => [
    gamification.updateFriendBagCount.mock.calls[0]?.[2],
    gamification.updatePurchaseStreak.mock.calls[0]?.[2],
    gamification.updateBusinessOrderCount.mock.calls[0]?.[2],
    voting.incrementSeasonBagProgress.mock.calls[0]?.[1],
  ];

  it.each([
    [
      'a RabbitMQ message, where completedAt is an ISO string',
      async () => {
        // Exactly what the broker delivers: the event after a JSON round trip.
        const result = await listener.handleOrderCompletedRabbitMQ(
          JSON.parse(JSON.stringify(event())) as object,
        );
        return result;
      },
    ],
    [
      'an in-process event, where completedAt is a Date',
      async () => {
        await listener.handleOrderCompletedLegacy(event());
      },
    ],
  ])('passes the order completion time, as a Date, from %s', async (_label, deliver) => {
    await deliver();

    const times = timesPassed();
    for (const time of times) {
      expect(time).toBeInstanceOf(Date);
      expect((time as Date).toISOString()).toBe(completedAt.toISOString());
    }
    expect(gamification.updateFriendBagCount).toHaveBeenCalledWith(
      'user-1',
      2,
      expect.any(Date),
      'order-1',
    );
    expect(gamification.updatePurchaseStreak).toHaveBeenCalledWith(
      'user-1',
      2,
      expect.any(Date),
      'order-1',
    );
    expect(gamification.updateBusinessOrderCount).toHaveBeenCalledWith(
      'merchant-1',
      2,
      expect.any(Date),
      'order-1',
    );
    // The season count takes the order's claim, so it counts once per order.
    expect(voting.incrementSeasonBagProgress).toHaveBeenCalledWith(
      2,
      expect.any(Date),
      expect.any(Function),
    );
  });
});
