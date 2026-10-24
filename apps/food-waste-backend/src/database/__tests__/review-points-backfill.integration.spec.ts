/**
 * The review points backfill against a real MongoDB replica set.
 *
 * Review points were never paid before ab71a9fd (the order's own points row
 * carried the order id, so `addPoints` refused the review's row), and short
 * reviews were refused before that. The migration pays each reviewed order
 * once. Each case is a promise it makes: paid once, a rerun pays nothing, a
 * review the live path already paid is not paid again, closed accounts and
 * reviews without an order earn nothing, and an ended season's ranking does
 * not move.
 */
import { CycleStatus, PointReasonCode, UserStatus } from '@foodwaste/shared';
import mongoose, { Connection, Types } from 'mongoose';

import { requireMongoTestUri } from '../../../test/helpers/mongo-test-uri';
import { LOYALTY_REVIEWED_ORDER_IDS_MAX } from '../../common/constants/document-limits.constant';
import { LEGACY_REVIEW_REASON } from '../../loyalty/utils/order-points-row.util';
import { reviewPointsBackfill } from '../migrations/20261024-01-review-points-backfill';

const MONGO_URI = requireMongoTestUri();
const DAY = 24 * 60 * 60 * 1000;

interface HistoryRow {
  amount: number;
  type: string;
  reason: string;
  reasonCode?: string | null;
  orderId?: Types.ObjectId;
}

interface AccountDoc {
  userId: Types.ObjectId;
  totalPoints: number;
  availablePoints: number;
  lifetimePointsEarned: number;
  currentTier: string;
  pointsHistory: HistoryRow[];
  reviewTracking?: {
    reviewedOrderIds: Types.ObjectId[];
    totalReviewsCount: number;
    totalReviewPoints: number;
  };
}

describe('Migration 20261024-01 review points backfill (real MongoDB replica set)', () => {
  let connection: Connection;
  const logs: string[] = [];

  beforeEach(async () => {
    logs.length = 0;
    connection = mongoose.createConnection(MONGO_URI, {
      dbName: `tftw_review_points_${process.pid}_${Date.now()}`,
      autoIndex: false,
    });
    await connection.asPromise();
  });

  afterEach(async () => {
    await connection.dropDatabase();
    await connection.close();
  });

  const db = () => {
    if (!connection.db) {
      throw new Error('no db');
    }
    return connection.db;
  };

  const run = async (): Promise<void> => {
    await reviewPointsBackfill.up({ db: db(), connection, log: m => logs.push(m) });
  };

  const addUser = async (status: string = UserStatus.ACTIVE): Promise<Types.ObjectId> => {
    const _id = new Types.ObjectId();
    await db()
      .collection('users')
      .insertOne({ _id, status, email: `${_id.toHexString()}@t.tn` });
    return _id;
  };

  const addAccount = async (
    userId: Types.ObjectId,
    over: Partial<AccountDoc> = {},
  ): Promise<void> => {
    await db()
      .collection('loyaltyaccounts')
      .insertOne({
        userId,
        totalPoints: 0,
        availablePoints: 0,
        lifetimePointsEarned: 0,
        currentTier: 'Bronze',
        pointsHistory: [],
        reviewTracking: { reviewedOrderIds: [], totalReviewsCount: 0, totalReviewPoints: 0 },
        ...over,
      });
  };

  const addReview = async (
    reviewerId: Types.ObjectId,
    orderId: Types.ObjectId | undefined,
    over: Record<string, unknown> = {},
  ): Promise<void> => {
    await db()
      .collection('reviews')
      .insertOne({
        reviewerId,
        ...(orderId ? { orderId } : {}),
        rating: 5,
        status: 'approved',
        createdAt: new Date(Date.now() - DAY),
        ...over,
      });
  };

  const addSeason = async (status: string, startedDaysAgo: number): Promise<void> => {
    await db()
      .collection('votingcycles')
      .insertOne({ status, cycleStartDate: new Date(Date.now() - startedDaysAgo * DAY) });
  };

  const account = async (userId: Types.ObjectId): Promise<AccountDoc> => {
    const doc = await db().collection<AccountDoc>('loyaltyaccounts').findOne({ userId });
    if (!doc) {
      throw new Error('no account');
    }
    return doc;
  };

  const reviewRows = (doc: AccountDoc, orderId: Types.ObjectId): HistoryRow[] =>
    doc.pointsHistory.filter(
      r => r.orderId?.equals(orderId) && r.reasonCode === PointReasonCode.REVIEW_SUBMITTED,
    );

  it('credits an unpaid review once: balance, lifetime points, one review row, the order recorded', async () => {
    const user = await addUser();
    const order = new Types.ObjectId();
    await addAccount(user, { availablePoints: 30, lifetimePointsEarned: 30, totalPoints: 30 });
    await addReview(user, order);

    await run();

    const doc = await account(user);
    expect(doc.availablePoints).toBe(40);
    expect(doc.lifetimePointsEarned).toBe(40);
    expect(reviewRows(doc, order)).toEqual([
      expect.objectContaining({ amount: 10, type: 'earned', reason: LEGACY_REVIEW_REASON }),
    ]);
    expect(doc.reviewTracking?.reviewedOrderIds.map(String)).toEqual([order.toHexString()]);
    expect(doc.reviewTracking?.totalReviewsCount).toBe(1);
    expect(doc.reviewTracking?.totalReviewPoints).toBe(10);
  });

  it('a rerun changes nothing', async () => {
    const user = await addUser();
    await addAccount(user);
    await addReview(user, new Types.ObjectId());
    await addReview(user, new Types.ObjectId());

    await run();
    const afterFirst = await account(user);
    await run();
    const afterSecond = await account(user);

    expect(afterFirst.availablePoints).toBe(20);
    expect(afterSecond).toEqual(afterFirst);
  });

  it('a review the live path already paid is not paid again (coded row and pre-code row alike)', async () => {
    const user = await addUser();
    const coded = new Types.ObjectId();
    const legacy = new Types.ObjectId();
    const paidRows: HistoryRow[] = [
      {
        amount: 10,
        type: 'earned',
        reason: 'Review submitted for order',
        reasonCode: PointReasonCode.REVIEW_SUBMITTED,
        orderId: coded,
      },
      { amount: 10, type: 'earned', reason: LEGACY_REVIEW_REASON, orderId: legacy },
    ];
    await addAccount(user, {
      availablePoints: 20,
      lifetimePointsEarned: 20,
      totalPoints: 20,
      pointsHistory: paidRows,
    });
    await addReview(user, coded);
    await addReview(user, legacy);
    const before = await account(user);

    await run();

    expect(await account(user)).toEqual(before);
  });

  it("the order's own points row does not count as the review being paid (the bug this repairs)", async () => {
    const user = await addUser();
    const order = new Types.ObjectId();
    await addAccount(user, {
      availablePoints: 50,
      lifetimePointsEarned: 50,
      totalPoints: 50,
      pointsHistory: [
        {
          amount: 50,
          type: 'earned',
          reason: 'Order picked up',
          reasonCode: PointReasonCode.ORDER_PICKUP,
          orderId: order,
        },
      ],
    });
    await addReview(user, order);

    await run();

    const doc = await account(user);
    expect(doc.availablePoints).toBe(60);
    expect(reviewRows(doc, order)).toHaveLength(1);
  });

  it('an order the live claim recorded but never paid is paid, without counting the review twice', async () => {
    const user = await addUser();
    const order = new Types.ObjectId();
    await addAccount(user, {
      reviewTracking: { reviewedOrderIds: [order], totalReviewsCount: 1, totalReviewPoints: 10 },
    });
    await addReview(user, order);

    await run();

    const doc = await account(user);
    expect(doc.availablePoints).toBe(10);
    expect(doc.reviewTracking).toEqual({
      reviewedOrderIds: [order],
      totalReviewsCount: 1,
      totalReviewPoints: 10,
    });
  });

  it.each([UserStatus.DELETED, UserStatus.ANONYMIZED])(
    'a %s account is not credited',
    async status => {
      const user = await addUser(status);
      await addAccount(user);
      await addReview(user, new Types.ObjectId());
      const before = await account(user);

      await run();

      expect(await account(user)).toEqual(before);
    },
  );

  it('a reviewer whose user row is gone is not credited', async () => {
    const user = new Types.ObjectId();
    await addAccount(user);
    await addReview(user, new Types.ObjectId());
    const before = await account(user);

    await run();

    expect(await account(user)).toEqual(before);
  });

  it('a review without an order, or soft-deleted, earns nothing', async () => {
    const user = await addUser();
    await addAccount(user);
    await addReview(user, undefined);
    await addReview(user, new Types.ObjectId(), { isDeleted: true });
    const before = await account(user);

    await run();

    expect(await account(user)).toEqual(before);
  });

  it.each(['rejected', 'spam', 'hidden'])('a review moderation %s earns nothing', async status => {
    const user = await addUser();
    await addAccount(user);
    await addReview(user, new Types.ObjectId(), { status });
    const before = await account(user);

    await run();

    expect(await account(user)).toEqual(before);
  });

  it.each(['approved', 'pending', 'flagged'])(
    'a %s review, which a moderator may still approve, is paid',
    async status => {
      const user = await addUser();
      await addAccount(user);
      await addReview(user, new Types.ObjectId(), { status });

      await run();

      expect((await account(user)).availablePoints).toBe(10);
    },
  );

  it('past the reviewed-orders cap, an order the live claim counted and the cap dropped is not counted twice', async () => {
    const user = await addUser();
    // 500 later orders, each claimed and paid by the live path, fill the cap;
    // the first order was claimed before them (counted, then sliced out), and
    // its points row was dropped by the bug.
    const sliced = new Types.ObjectId();
    const later = Array.from(
      { length: LOYALTY_REVIEWED_ORDER_IDS_MAX },
      () => new Types.ObjectId(),
    );
    const paid: HistoryRow[] = later.map(orderId => ({
      amount: 10,
      type: 'earned',
      reason: LEGACY_REVIEW_REASON,
      reasonCode: PointReasonCode.REVIEW_SUBMITTED,
      orderId,
    }));
    const counted = LOYALTY_REVIEWED_ORDER_IDS_MAX + 1;
    await addAccount(user, {
      availablePoints: 10 * LOYALTY_REVIEWED_ORDER_IDS_MAX,
      lifetimePointsEarned: 10 * LOYALTY_REVIEWED_ORDER_IDS_MAX,
      pointsHistory: paid,
      reviewTracking: {
        reviewedOrderIds: later,
        totalReviewsCount: counted,
        totalReviewPoints: 10 * counted,
      },
    });
    await addReview(user, sliced);

    await run();

    const doc = await account(user);
    expect(reviewRows(doc, sliced)).toHaveLength(1);
    expect(doc.availablePoints).toBe(10 * counted);
    expect(doc.reviewTracking?.totalReviewsCount).toBe(counted);
    expect(doc.reviewTracking?.totalReviewPoints).toBe(10 * counted);
    expect(doc.reviewTracking?.reviewedOrderIds).toHaveLength(LOYALTY_REVIEWED_ORDER_IDS_MAX);
  });

  it('the counters count every review row, a pre-code one included, and not the order rows', async () => {
    const user = await addUser();
    const paidLegacy = new Types.ObjectId();
    const unpaid = new Types.ObjectId();
    await addAccount(user, {
      pointsHistory: [
        { amount: 10, type: 'earned', reason: LEGACY_REVIEW_REASON, orderId: paidLegacy },
        {
          amount: 50,
          type: 'earned',
          reason: 'Order picked up',
          reasonCode: PointReasonCode.ORDER_PICKUP,
          orderId: unpaid,
        },
      ],
      reviewTracking: {
        reviewedOrderIds: [paidLegacy],
        totalReviewsCount: 1,
        totalReviewPoints: 10,
      },
    });
    await addReview(user, unpaid);

    await run();

    const doc = await account(user);
    expect(doc.reviewTracking?.totalReviewsCount).toBe(2);
    expect(doc.reviewTracking?.totalReviewPoints).toBe(20);
  });

  it('the same order reviewed twice is paid once; two orders are paid twice', async () => {
    const user = await addUser();
    const order = new Types.ObjectId();
    await addAccount(user);
    await addReview(user, order);
    await addReview(user, order);
    await addReview(user, new Types.ObjectId());

    await run();

    const doc = await account(user);
    expect(doc.availablePoints).toBe(20);
    expect(reviewRows(doc, order)).toHaveLength(1);
  });

  it('a reviewer with no loyalty account gets none created', async () => {
    const user = await addUser();
    await addReview(user, new Types.ObjectId());

    await run();

    expect(await db().collection('loyaltyaccounts').countDocuments({ userId: user })).toBe(0);
    expect(logs.join('\n')).toContain('1 without a loyalty account');
  });

  /**
   * The migration reads reviews in batches of 200 (`BATCH_SIZE`) and flushes
   * a batch inside the loop as it fills; only the remainder is flushed after
   * it. Every case above stays under one batch, so only this one runs the
   * in-loop flush and the reset after it.
   */
  describe('more reviews than one batch', () => {
    const ACTIVE_ACCOUNTS = 5;
    const PER_ACTIVE = 90;
    const PER_CLOSED = 30;
    // 5 x 90 + 30 = 480 reviews: batches of 200, 200 and 80.
    const PAID = ACTIVE_ACCOUNTS * PER_ACTIVE;

    it('pays every review once, each account exactly, and a rerun pays nothing', async () => {
      const active: Types.ObjectId[] = [];
      for (let i = 0; i < ACTIVE_ACCOUNTS; i += 1) {
        const user = await addUser();
        await addAccount(user);
        active.push(user);
      }
      const closed = await addUser(UserStatus.DELETED);
      await addAccount(closed);
      // Round robin, in _id order (the order the migration reads): every
      // batch holds reviews of every account, so each batch's user lookup
      // and each account's running total cross the batch boundaries.
      const rows: Record<string, unknown>[] = [];
      for (let n = 0; n < PER_ACTIVE; n += 1) {
        for (const user of active) {
          rows.push({ _id: new Types.ObjectId(), reviewerId: user, orderId: new Types.ObjectId() });
        }
        if (n < PER_CLOSED) {
          rows.push({
            _id: new Types.ObjectId(),
            reviewerId: closed,
            orderId: new Types.ObjectId(),
          });
        }
      }
      expect(rows).toHaveLength(480);
      const createdAt = new Date(Date.now() - DAY);
      await db()
        .collection('reviews')
        .insertMany(rows.map(r => ({ ...r, rating: 5, status: 'approved', createdAt })));
      const closedBefore = await account(closed);

      await run();

      for (const user of active) {
        const doc = await account(user);
        expect({
          availablePoints: doc.availablePoints,
          lifetimePointsEarned: doc.lifetimePointsEarned,
          totalPoints: doc.totalPoints,
          rows: doc.pointsHistory.filter(r => r.reasonCode === PointReasonCode.REVIEW_SUBMITTED)
            .length,
          orders: new Set(doc.pointsHistory.map(r => String(r.orderId))).size,
          reviewedOrderIds: doc.reviewTracking?.reviewedOrderIds.length,
          totalReviewsCount: doc.reviewTracking?.totalReviewsCount,
          totalReviewPoints: doc.reviewTracking?.totalReviewPoints,
        }).toEqual({
          availablePoints: 10 * PER_ACTIVE,
          lifetimePointsEarned: 10 * PER_ACTIVE,
          // No season in play: the leaderboard score does not move.
          totalPoints: 0,
          rows: PER_ACTIVE,
          orders: PER_ACTIVE,
          reviewedOrderIds: PER_ACTIVE,
          totalReviewsCount: PER_ACTIVE,
          totalReviewPoints: 10 * PER_ACTIVE,
        });
      }
      expect(await account(closed)).toEqual(closedBefore);
      // Each review handled once: a batch processed twice would report the
      // second pass as "already paid".
      expect(logs).toHaveLength(1);
      expect(logs[0]).toContain(
        `${PAID} order(s) credited, 0 already paid, ${PER_CLOSED} skipped (closed or missing account), 0 without a loyalty account`,
      );

      const afterFirst = await Promise.all(active.map(account));
      logs.length = 0;
      await run();

      expect(await Promise.all(active.map(account))).toEqual(afterFirst);
      expect(logs[0]).toContain(
        `0 order(s) credited, ${PAID} already paid, ${PER_CLOSED} skipped (closed or missing account)`,
      );
    }, 120_000);
  });

  describe('the leaderboard score (totalPoints) and the tier', () => {
    it('moves for a review written in the season in play, and the tier follows it', async () => {
      await addSeason(CycleStatus.ACTIVE, 10);
      const user = await addUser();
      await addAccount(user, { totalPoints: 395, availablePoints: 395, lifetimePointsEarned: 395 });
      await addReview(user, new Types.ObjectId(), { createdAt: new Date(Date.now() - 2 * DAY) });

      await run();

      const doc = await account(user);
      expect(doc.totalPoints).toBe(405);
      expect(doc.currentTier).toBe('Silver');
    });

    it('does not move for a review written before the season in play began', async () => {
      await addSeason(CycleStatus.ACTIVE, 10);
      const user = await addUser();
      await addAccount(user, { totalPoints: 395, availablePoints: 395, lifetimePointsEarned: 395 });
      await addReview(user, new Types.ObjectId(), { createdAt: new Date(Date.now() - 30 * DAY) });

      await run();

      const doc = await account(user);
      expect(doc.totalPoints).toBe(395);
      expect(doc.availablePoints).toBe(405);
      expect(doc.currentTier).toBe('Bronze');
    });

    it.each([CycleStatus.COMPLETED, CycleStatus.ARCHIVED])(
      'does not move when the latest season is %s',
      async status => {
        await addSeason(status, 10);
        const user = await addUser();
        await addAccount(user, { totalPoints: 100 });
        await addReview(user, new Types.ObjectId(), { createdAt: new Date(Date.now() - DAY) });

        await run();

        const doc = await account(user);
        expect(doc.totalPoints).toBe(100);
        expect(doc.availablePoints).toBe(10);
      },
    );

    it('does not move with no season at all, and a draft season does not count', async () => {
      await addSeason(CycleStatus.DRAFT, 5);
      const user = await addUser();
      await addAccount(user, { totalPoints: 100 });
      await addReview(user, new Types.ObjectId());

      await run();

      expect((await account(user)).totalPoints).toBe(100);
    });
  });
});
